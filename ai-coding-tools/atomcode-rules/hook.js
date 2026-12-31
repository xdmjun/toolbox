#!/usr/bin/env node
'use strict';
/*
 * Agent 生命周期 hook —— 分层驾驭的确定性兜底层
 *
 * 设计原则（道 × Harness）：
 *   - 只拦截"零合法用途"的操作（硬红线，战略层刚性约束）
 *   - git 级破坏操作（reset --hard / clean -f / checkout --）交给审批层，不在此拦截
 *   - 失败即放行（fail-open）：hook 自身崩溃绝不阻塞用户会话（审批层仍在）
 *
 * 事件分支（ATOMCODE_HOOK_EVENT 或 stdin JSON 的 hook_event_name 决定，Pascal/snake 均识别）：
 *   pre_tool_use  bash        -> 危险命令拦截（单行 JSON + 退出码 2 + stderr 原因）
 *   pre_tool_use  edit_file   -> 编辑前必须已 read_file 读过（防拿陌生/陈旧上下文动手）
 *   pre_tool_use  write_file  -> 覆盖已存在文件前必须读过（新建放行）
 *   post_tool_use read_file / read_symbol / list_symbols / write_file -> 记录"本会话已知文件"
 *   session_start -> 注入守护说明（纯文本 stdout = additionalContext）
 *   session_end   -> 会话摘要落盘 JSONL（反者道之动：留存数据供复盘）
 *
 * 契约：
 *   - stdin: JSON {session_id, hook_event_name, cwd, tool_name, tool_input}（可能为空，退化为环境变量）
 *   - stdout: 放行 = 静默退出 0；拦截 = 单行 JSON {"action":"block","decision":"block","reason":...}，原因同时写 stderr
 *   - 状态: ~/.atomcode/datalog/hook-state/files-<cwdhash>.json（会话->文件->时间戳）
 *
 * 兼容性：事件名 PascalCase/snake_case 均识别（部分宿主的 PreToolUse / Stop 等）；
 *         工具名通过 TOOL_ALIASES 归一（部分宿主的 RunCommand/Edit/Write/Read 等），
 *         可挂在不同宿主的 hooks 体系下。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// 状态落盘位置优先用 ATOMCODE_HOME（本机在 E 盘），避免写满 C 盘
const AC_HOME = process.env.ATOMCODE_HOME || path.join(os.homedir(), '.atomcode');
const STATE_DIR = path.join(AC_HOME, 'datalog', 'hook-state');
const SESSION_LOG = path.join(AC_HOME, 'datalog', 'hook-sessions.log');
const FRESH_MS = 4 * 3600 * 1000;          // "已读"新鲜度：4 小时，超时视为陈旧上下文
const MAX_FILES = 500;                      // 每会话最多记录文件数
const MAX_SESSION_AGE_MS = 7 * 24 * 3600 * 1000;
const PROTECTED_BRANCHES = new Set(['main', 'master', 'develop', 'release', 'prod', 'production']);
// rm 递归删除的根级目标：/ /* ~ ~/* $HOME /dev /home /Users C:\ 等
const ROOTISH_TARGET = /^(\/*|~\/?|\$HOME\/?|\/dev(\/\S*)?|\/home(\/\S*)?|\/Users(\/\S*)?|[Cc]:\\?)(\s*)$/i;

function pass() { process.exit(0); }

function block(reason) {
  const line = JSON.stringify({ action: 'block', decision: 'block', reason: reason });
  try { process.stdout.write(line + '\n'); } catch (e) {}
  try { process.stderr.write(reason + '\n'); } catch (e) {}
  process.exit(2);
}

/* ---------------- stdin 读取（带超时，防挂起） ---------------- */

function readStdinJson(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve(null);
    let buf = '';
    let done = false;
    const timer = setTimeout(finish, timeoutMs);
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let obj = null;
      if (buf.trim()) { try { obj = JSON.parse(buf); } catch (e) { obj = null; } }
      resolve(obj);
    }
    process.stdin.on('data', (d) => { buf += d.toString('utf8'); });
    process.stdin.on('end', finish);
    process.stdin.on('close', finish);
    process.stdin.on('error', finish);
  });
}

/* ---------------- 事件 / 工具名归一 ---------------- */

const EVENT_ALIASES = {
  pretooluse: 'pre_tool_use',
  posttooluse: 'post_tool_use',
  posttoolusefailure: 'post_tool_use',
  sessionstart: 'session_start',
  sessionend: 'session_end',
  stop: 'stop',                 // 独立 stop 事件：调试残留审计（Task 3）；无 session_end 的宿主由此兜底日志
  precompact: 'pre_compact',
  pre_compact: 'pre_compact',
  userpromptsubmit: 'user_prompt_submit',
  notification: 'notification',
  pre_tool_use: 'pre_tool_use',
  post_tool_use: 'post_tool_use',
  session_start: 'session_start',
  session_end: 'session_end',
  user_prompt_submit: 'user_prompt_submit',
};

function normEvent(e) {
  const key = String(e || '').toLowerCase().replace(/[_-]/g, '');
  return EVENT_ALIASES[key] || '';
}

/* 工具名归一：各宿主标准工具名 -> agent 内部名 */
const TOOL_ALIASES = {
  runcommand: 'bash',           // 部分宿主的终端命令工具
  edit: 'edit_file',
  multiedit: 'edit_file',
  notebookedit: 'edit_file',
  editfile: 'edit_file',        // 部分宿主以 PascalCase 上报工具名（如 EditFile）
  write: 'write_file',
  writefile: 'write_file',      // WriteFile
  read: 'read_file',
  readfile: 'read_file',        // 部分宿主以 PascalCase 上报此名
  readsymbol: 'read_symbol',
  listsymbols: 'list_symbols',
  searchreplace: 'search_replace',
};

function normTool(t) {
  const key = String(t || '').toLowerCase().replace(/[_\s-]/g, '');
  return TOOL_ALIASES[key] || String(t || '').toLowerCase();
}

/* ---------------- 状态（会话已知文件） ---------------- */

// cwd 归一后再哈希：同目录不同写法（正反斜杠/尾随分隔符/大小写）必须落到同一状态文件
function normCwd(cwd) {
  let c;
  try { c = path.resolve(String(cwd || process.cwd())); } catch (e) { return String(cwd || ''); }
  if (process.platform === 'win32') c = c.toLowerCase();
  return c.replace(/[\\/]+$/, '');
}

function stateFileFor(cwd) {
  const key = crypto.createHash('sha1').update(normCwd(cwd)).digest('hex').slice(0, 12);
  return path.join(STATE_DIR, 'files-' + key + '.json');
}

function loadState(cwd) {
  try { return JSON.parse(fs.readFileSync(stateFileFor(cwd), 'utf8')); }
  catch (e) { return { sessions: {} }; }
}

function saveState(cwd, state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const f = stateFileFor(cwd);
    const tmp = f + '.tmp.' + process.pid + '.' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, f);
  } catch (e) { /* 状态写失败不影响主流程 */ }
}

function prune(state, now) {
  for (const sid of Object.keys(state.sessions)) {
    const s = state.sessions[sid];
    if (now - (s.created || 0) > MAX_SESSION_AGE_MS) { delete state.sessions[sid]; continue; }
    const files = s.files || {};
    const keys = Object.keys(files);
    if (keys.length > MAX_FILES) {
      const ts = (v) => (typeof v === 'number' ? v : (v && v.t) || 0);
      keys.sort((a, b) => ts(files[a]) - ts(files[b]));
      for (const k of keys.slice(0, keys.length - MAX_FILES)) delete files[k];
    }
  }
}

function recordEvent(p, cwd, sid, op) {
  const now = Date.now();
  const state = loadState(cwd);
  if (!state.sessions[sid]) state.sessions[sid] = { created: now, files: {} };
  state.sessions[sid].files[p] = { t: now, op: op };
  prune(state, now);
  saveState(cwd, state);
}

// 返回 'fresh' | 'stale' | null(未读)；只认读操作的时间戳，写操作不干扰读判定
function readStatus(p, cwd, sid) {
  const state = loadState(cwd);
  const s = state.sessions[sid];
  const entry = s && s.files ? s.files[p] : null;
  if (!entry) return null;
  // 旧格式（纯时间戳数字）视作 read；新格式只认 op === 'read'
  const op = typeof entry === 'number' ? 'read' : entry.op;
  if (op !== 'read') return null; // 写操作不算"已读"，防止 read→edit→edit 绕过守卫
  const t = typeof entry === 'number' ? entry : entry.t;
  return Date.now() - t < FRESH_MS ? 'fresh' : 'stale';
}

// 本会话被写入/编辑过的文件路径（供 stop 审计用）
// 只认 post 阶段确认过的写操作，排除 pre 阶段的 pending 假阳性
function writtenFiles(cwd, sid) {
  const state = loadState(cwd);
  const s = state.sessions[sid];
  if (!s || !s.files) return [];
  const WRITES = { edit_file: 1, write_file: 1, search_replace: 1 };
  return Object.keys(s.files).filter((p) => {
    const e = s.files[p];
    const op = typeof e === 'number' ? 'read' : e.op;
    return WRITES[op];
  });
}

function knownFileCount(cwd, sid) {
  const state = loadState(cwd);
  const s = state.sessions[sid];
  return s && s.files ? Object.keys(s.files).length : 0;
}

/* ---------------- 路径归一 ---------------- */

function getFilePath(toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return '';
  return toolInput.file_path || toolInput.path || toolInput.file
    || toolInput.filepath || toolInput.target || '';
}

function normPath(p, cwd) {
  if (!p) return '';
  // 防御：路径被二次 JSON 解码后 \a→BEL \r→CR 等控制符损坏（实测发生过）。
  // 可逆修复常见字母转义；无法还原的返回空串 → fail-open 放行，绝不因坏数据误拦。
  if (/[\u0000-\u001f]/.test(p)) {
    const REV = { '\u0008': 'b', '\u000c': 'f', '\u000a': 'n', '\u000d': 'r', '\u0009': 't' };
    p = p.replace(/[\u0000-\u001f]/g, (ch) => {
      const l = REV[ch];
      if (l) return '\\' + l;
      if (ch >= 'a' && ch <= 'z') return '\\' + ch;   // \a \e 等：BEL→\a 可还原
      if (ch >= 'A' && ch <= 'Z') return '\\' + ch;
      return '\u0000'; // 不可还原标记
    });
    if (/[\u0000]/.test(p)) return '';
  }
  let abs;
  try { abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(cwd || process.cwd(), p); }
  catch (e) { return ''; }
  if (process.platform === 'win32') abs = abs.toLowerCase();
  return abs;
}

/* ---------------- 危险命令扫描（只拦零合法用途） ---------------- */

function currentBranch(cwd) {
  try {
    const out = execFileSync('git', ['branch', '--show-current'], {
      cwd: cwd, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return String(out).trim() || null;
  } catch (e) { return null; }
}

function scanDangerousCommand(cmd, cwd) {
  if (!cmd || !cmd.trim()) return null;
  const c = cmd.replace(/\r/g, ' ');

  // 1) rm 递归删除根级目标
  const rm = c.match(/\brm\s+((?:-\w+\s+)*)(\S+)/);
  if (rm) {
    const flags = rm[1] || '';
    const target = rm[2];
    if (/\br\b|[rf]/.test(flags) && ROOTISH_TARGET.test(target)) {
      return '拦截：rm ' + flags.trim() + ' ' + target + ' 会递归销毁根级目录，无合法用途。请核对实际目标路径；删除特定子目录请使用明确完整路径，并在执行前向用户确认。';
    }
  }

  // 2) 磁盘级操作
  if (/\b(dd\s+if=|mkfs(\.\w+)?\b|diskpart\b|format\s+[a-z]:\b|fdisk\b|parted\b)/i.test(c)) {
    return '拦截：检测到磁盘级操作（dd/mkfs/diskpart/format/fdisk/parted），破坏性且不可逆，不允许自动执行。如确有需要，请由用户手动在终端执行。';
  }

  // 3) Windows 递归删除磁盘根（del /s /q C:\ 等）
  if (/\b(?:del|rd|rmdir)\b[^|;&]*\b[a-z]:\\?(\s|$)/i.test(c)) {
    return '拦截：检测到对磁盘根目录（如 C:\\）的递归删除，无合法用途。';
  }

  // 4) fork bomb
  if (/:\(\)\s*\{/.test(c)) {
    return '拦截：检测到 fork bomb 模式。';
  }

  // 5) 系统关机/重启
  if (/(^|[|;&]\s*)(shutdown|reboot|poweroff|halt)\b/.test(c)) {
    return '拦截：系统关机/重启命令不允许自动执行。';
  }

  // 6) DROP DATABASE
  if (/\bDROP\s+DATABASE\b/i.test(c)) {
    return '拦截：DROP DATABASE 会销毁整个数据库，必须由用户在数据库客户端手动执行。如只是清理测试数据，请改用表级操作并先向用户确认。';
  }

  // 7) force push 保护分支
  const isGitPush = /\bgit\s+push\b/.test(c);
  const isForce = isGitPush && (
    /--force(?!-with-lease)/.test(c) || /\s-f(\s|$)/.test(c)
  );
  if (isForce) {
    const branch = currentBranch(cwd);
    if (branch && PROTECTED_BRANCHES.has(branch.toLowerCase())) {
      return '拦截：向保护分支 ' + branch + ' 执行 force push 被全局 Git 规范禁止。如用户明确要求，请由用户手动执行；或先推到新的备份分支。';
    }
    if (!branch) {
      return '拦截：force push 但无法确认当前分支（git branch --show-current 失败）。请确认目标分支不是 main/master/develop 等保护分支后重试。';
    }
  }

  return null;
}

// 锁文件只应通过包管理器变更，不允许 AI 直接编辑
const LOCK_FILES = new Set([ // 全小写：win32 下 normPath 会转小写，匹配侧也 toLowerCase()
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lockb', 'bun.lock', 'cargo.lock', 'poetry.lock', 'pipfile.lock',
  'uv.lock', 'pdm.lock', 'composer.lock', 'gemfile.lock', 'go.sum', 'flake.lock',
]);

/* ---------------- 事件处理 ---------------- */

function handlePre(tool, toolInput, cwd, sid) {
  if (tool === 'bash') {
    const cmd = typeof toolInput.command === 'string' ? toolInput.command : '';
    const danger = scanDangerousCommand(cmd, cwd);
    if (danger) return block(danger);
    return pass();
  }

  // edit_file / write_file / search_replace: 锁文件保护
  if (tool === 'edit_file' || tool === 'write_file' || tool === 'search_replace') {
    const p = normPath(getFilePath(toolInput), cwd);
    if (p) {
      const base = path.basename(p).toLowerCase(); // normPath 在 win32 已转小写，统一用小写匹配
      if (LOCK_FILES.has(base)) {
        return block('锁文件（' + base + '）不允许直接编辑，只能通过包管理器变更（npm/pnpm install、cargo update 等）。请改用对应包管理器命令。');
      }
    }
  }

  // 读前预记录：本宿主 PostToolUse 不带 tool_input（实测 2026-12-10），
  // 读取记录改在 pre 阶段完成；post 的 track-reads 保留兼容带 tool_input 的宿主
  const PRE_READS = { read_file: 1, read_symbol: 1, list_symbols: 1 };
  if (PRE_READS[tool]) {
    const rp = normPath(getFilePath(toolInput), cwd);
    if (rp) recordEvent(rp, cwd, sid, 'read');
    return pass();
  }
  if (tool === 'edit_file') {
    const p = normPath(getFilePath(toolInput), cwd);
    if (!p) return pass();
    const st = readStatus(p, cwd, sid);
    if (st === 'fresh') { recordEvent(p, cwd, sid, 'edit_file'); return pass(); }
    if (st === 'stale') {
      return block('该文件上次读取已超过 4 小时（' + p + '），上下文可能陈旧：请重新 read_file 读取后再编辑。');
    }
    return block('未读取该文件，禁止直接编辑：请先用 read_file 读取 ' + p + '，再进行 edit_file。');
  }

  if (tool === 'write_file') {
    const p = normPath(getFilePath(toolInput), cwd);
    if (!p) return pass();
    if (fs.existsSync(p)) {
      const st = readStatus(p, cwd, sid);
      if (st === 'fresh') { recordEvent(p, cwd, sid, 'write_file'); return pass(); }
      if (st === 'stale') {
        return block('目标文件已存在且上次读取超过 4 小时（' + p + '）：请重新 read_file 读取后再覆盖。');
      }
      return block('目标文件已存在且本会话未读取（' + p + '）：如需覆盖请先 read_file 读取；如属新建文件，请检查路径是否拼错。');
    }
    recordEvent(p, cwd, sid, 'write_file');
    return pass(); // 新建文件放行
  }

  return pass(); // 其他工具不拦
}

function handlePost(tool, toolInput, cwd, sid) {
  const TRACK = { read_file: 1, read_symbol: 1, list_symbols: 1, write_file: 1, edit_file: 1, search_replace: 1 };
  if (!TRACK[tool]) return pass();
  const p = normPath(getFilePath(toolInput), cwd);
  if (!p) return pass();
  recordEvent(p, cwd, sid, tool);
  return pass();
}

function handleSessionStart() {
  const text = '【harness 守护层】① 危险命令拦截（rm -rf 根目录/磁盘、格式化、force push 保护分支、DROP DATABASE、fork bomb、shutdown）生效中。② 编辑前已读校验（guard-pre-tool）生效中：edit/write 前要求目标文件本会话已 read_file 读取（读取记录在工具调用前完成，4 小时新鲜期）。③ git 级破坏操作走审批流程。④ 主题规则文档（${ATOMCODE_HOME:-~/.atomcode}/rules/*.md）在会话工作区外，read_file 不可达：允许且仅允许用 bash cat 按需读取（路径见全局路由表）。';
  try { process.stdout.write(text + '\n'); } catch (e) {}
  process.exit(0);
}

function handleSessionEnd(cwd, sid) {
  try {
    fs.mkdirSync(path.dirname(SESSION_LOG), { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      event: 'session_end',
      cwd: cwd,
      session_id: sid,
      known_files: knownFileCount(cwd, sid),
    });
    fs.appendFileSync(SESSION_LOG, line + '\n');
  } catch (e) { /* 落盘失败不影响退出 */ }
  process.exit(0);
}

/* ---------------- stop 事件：调试残留审计（只 warn 不 block，防续写循环） ---------------- */

const AUDIT_EXTS = /\.(js|jsx|ts|tsx|mjs|cjs|py|rs|go)$/i;
const DEBUG_PATTERNS = [
  { re: /\bconsole\.log\s*\(/, ext: /\.(js|jsx|ts|tsx|mjs|cjs)$/i, label: 'console.log' },
  { re: /^\s*dbg!\s*[(!]/m, ext: /\.rs$/i, label: 'dbg!' },
  { re: /^\s*print\s*\(/m, ext: /\.py$/i, label: 'print()' },
  { re: /^\s*debugger\s*;?\s*$/m, ext: /\.(js|jsx|ts|tsx)$/i, label: 'debugger' },
];

// 定位该项目最近活跃的会话 ID（供手动触发的 stop 审计回退：agent/用户不知道真实 session_id）
function newestSessionSid(state) {
  let best = null;
  let bestT = -1;
  for (const [sid, s] of Object.entries(state.sessions || {})) {
    let t = s.created || 0;
    for (const v of Object.values(s.files || {})) {
      t = Math.max(t, typeof v === 'number' ? v : (v.t || 0));
    }
    if (t > bestT) { bestT = t; best = sid; }
  }
  return best;
}

function handleStop(cwd, sid) {
  let hits = [];
  if (process.env.ATOMCODE_STOP_AUDIT === '1') {
    let files = writtenFiles(cwd, sid);
    // 回退：传入的 sid 无写入记录（手动触发时不知道真实 session_id）→ 审计该项目最近活跃会话
    if (!files.length) {
      const state = loadState(cwd);
      const newest = newestSessionSid(state);
      if (newest && newest !== sid) files = writtenFiles(cwd, newest);
    }
    for (const f of files) {
      if (hits.length >= 20 || !AUDIT_EXTS.test(f)) continue;
      // 跳过 search_replace：差量替换只改一小段，全文审计必然误报（文件里本就存在的 console.log 等）
      const state = loadState(cwd);
      const s = state.sessions[sid];
      let entry = (s && s.files) ? s.files[f] : null;
      if (!entry) {
        // sid 是手动触发伪造的：条目在真实会话名下，全状态里找
        for (const sess of Object.values(state.sessions || {})) {
          const e2 = sess.files ? sess.files[f] : null;
          if (e2) { entry = e2; break; }
        }
      }
      const op = typeof entry === 'number' ? 'read' : (entry && entry.op);
      if (op === 'search_replace') continue;
      let content;
      try { content = fs.readFileSync(f, 'utf8'); } catch (e) { continue; } // 二进制/读失败跳过
      for (const pat of DEBUG_PATTERNS) {
        if (!pat.ext.test(f)) continue;
        if (pat.re.test(content)) { hits.push(pat.label + ' @ ' + f); break; } // 每文件最多报一次
      }
    }
    if (hits.length) {
      const msg = '[stop-audit] 本会话修改的文件中检测到调试残留（全局红线：禁止提交调试代码）：'
        + hits.join('；');
      try { process.stderr.write(msg + '\n'); } catch (e) {}
    }
  }
  // 会话活动落盘（无原生 session_end 的宿主由此兜底）
  try {
    fs.mkdirSync(path.dirname(SESSION_LOG), { recursive: true });
    fs.appendFileSync(SESSION_LOG, JSON.stringify({
      ts: new Date().toISOString(), event: 'stop', cwd: cwd,
      session_id: sid, known_files: knownFileCount(cwd, sid), audit_hits: hits.length,
    }) + '\n');
  } catch (e) { /* 落盘失败不影响退出 */ }
  process.exit(0);
}

/* ---------------- pre_compact：压缩前 checkpoint（借鉴 ECC PreCompact） ---------------- */

function handlePreCompact(cwd, sid) {
  try {
    const state = loadState(cwd);
    const s = state.sessions[sid];
    const files = (s && s.files) ? s.files : {};
    const out = { ts: new Date().toISOString(), cwd: cwd, session_id: sid, files: files };
    const dir = STATE_DIR;
    fs.mkdirSync(dir, { recursive: true });
    // 文件名含时间戳：同会话多次压缩不互相覆盖，字典序≈时间序
    const ts = Date.now();
    const f = path.join(dir, 'checkpoint-' + ts + '-' + String(sid).replace(/[^\w.-]/g, '_') + '.json');
    const tmp = f + '.tmp.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(out));
    fs.renameSync(tmp, f);
    // 只保留最近 10 份 checkpoint，按 mtime 排序（防无限膨胀）
    const all = fs.readdirSync(dir).filter((n) => n.startsWith('checkpoint-') && n.endsWith('.json'))
      .map((n) => ({ n, m: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.m - a.m).slice(10);
    for (const { n } of all) { try { fs.unlinkSync(path.join(dir, n)); } catch (e) {} }
  } catch (e) { /* checkpoint 失败不影响压缩 */ }
  process.exit(0);
}

/* ---------------- main ---------------- */

// 提升 event/tool 到 IIFE 外作用域，供 .catch fail-safe 复用（stdin-only 宿主下环境变量为空）
let curEvent = '';
let curTool = '';

(async () => {
  let stdinObj = null;
  try { stdinObj = await readStdinJson(300); } catch (e) { stdinObj = null; }

  curEvent = normEvent(
    process.env.ATOMCODE_HOOK_EVENT || (stdinObj && stdinObj.hook_event_name) || ''
  );
  curTool = normTool(
    process.env.ATOMCODE_TOOL_NAME || (stdinObj && stdinObj.tool_name) || ''
  );

  let toolInput = (stdinObj && stdinObj.tool_input) || {};
  if ((!toolInput || typeof toolInput !== 'object' || !Object.keys(toolInput).length)
      && process.env.ATOMCODE_HOOK_CONTEXT) {
    try {
      const ctx = JSON.parse(process.env.ATOMCODE_HOOK_CONTEXT);
      toolInput = (ctx && (ctx.tool_input || ctx)) || {};
    } catch (e) { toolInput = {}; }
  }

  const cwd = (stdinObj && stdinObj.cwd) || process.cwd();
  const sid = (stdinObj && stdinObj.session_id)
    || process.env.ATOMCODE_SESSION_ID || 'default';

  switch (curEvent) {
    case 'pre_tool_use': return handlePre(curTool, toolInput, cwd, sid);
    case 'post_tool_use': return handlePost(curTool, toolInput, cwd, sid);
    case 'session_start': return handleSessionStart();
    case 'session_end': return handleSessionEnd(cwd, sid);
    case 'stop': return handleStop(cwd, sid);
    case 'pre_compact': return handlePreCompact(cwd, sid);
    default: return pass();
  }
})().catch((e) => {
  // 红线事件 fail-safe：危险命令/锁文件护栏崩溃时宁可拦下（借鉴 Claude Code onFailure:"block"）；
  // 其余事件维持 fail-open，绝不阻塞会话。
  // 事件/工具名优先用主流程已解析值（stdin-only 宿主下环境变量为空），再回退环境变量。
  const ev = curEvent || normEvent(process.env.ATOMCODE_HOOK_EVENT || '');
  let tool2 = curTool;
  if (!tool2) {
    try {
      const raw = process.env.ATOMCODE_HOOK_CONTEXT || '';
      if (raw) tool2 = normTool(JSON.parse(raw).tool_name || '');
    } catch (e2) {}
  }
  const REDLINE = new Set(['pre_tool_use']);
  const isRedline = REDLINE.has(ev) &&
    (tool2 === 'bash' || tool2 === 'edit_file' || tool2 === 'write_file' || tool2 === 'search_replace');
  try { process.stderr.write('hook.js error: ' + (e && e.message) + '\n'); } catch (err) {}
  if (isRedline) {
    try {
      process.stdout.write(JSON.stringify({
        action: 'block', decision: 'block',
        reason: '安全护栏脚本自身异常（' + (e && e.message) + '），按 fail-safe 策略拦截本次操作。请重试或检查 ~/.atomcode/hooks/hook.js。',
      }) + '\n');
    } catch (err) {}
    process.exit(2);
  }
  process.exit(0); // 非红线：fail-open
});
