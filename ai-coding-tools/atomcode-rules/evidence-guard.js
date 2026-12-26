#!/usr/bin/env node
/**
 * evidence-guard — 用户消息提交后注入「先取证再断言」铁律
 * 事件: user_prompt_submit
 * 协议: stdout 纯文本 → 作为 additionalContext 追加到用户消息后（atomcode hook 协议）
 * 设计: 无条件每轮注入，防模型凭推断断言用户环境能力（渲染效果/软件行为/文件状态）
 *
 * 信号索引扩展（docs/signal-index-design.md §5）：
 * 读 <vault>/_tags/signals.json，对用户消息分词做双通道命中：
 *   a. 强指纹通道：命中 ≥1 个 fingerprints 列表中的词（单发即中）；
 *   b. 累加通道：Σ weight(命中词) ≥ 1.5（中文 bigram 乘 0.6 折扣）。
 * 命中 top-1 领域 → 追加注入 MoC 路径 + top-3 concepts 标题（≤500 字符）。
 * fail-open：signals.json 缺失/过期/损坏 → 跳过注入，不阻塞。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const CJK_DISCOUNT = 0.6;
const SUM_THRESHOLD = 1.5;

/** 从 ~/.dao-distill/config.yaml 解析 vault_path（跟随 MCP 配置，避免硬编码）。
 *  候选顺序：① DAO_DISTILL_CONFIG 环境变量显式覆盖；② 用户主目录默认位置
 *  （os.homedir() 在 Windows/Linux/mac 下均返回当前用户目录，跨设备可移植）。 */
function resolveVaultPath() {
  const candidates = [
    process.env.DAO_DISTILL_CONFIG,
    path.join(os.homedir(), '.dao-distill', 'config.yaml'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      const raw = fs.readFileSync(p, 'utf8');
      const m = raw.match(/^vault_path:\s*"?([^"\n]+)"?\s*$/m);
      if (m) return m[1].trim();
    } catch (e) { /* 下一个候选 */ }
  }
  return null; // fail-open：找不到配置则跳过信号注入
}

/** signals.json 路径 = <vault_path>/_tags/signals.json（每次调用时解析）。 */
function signalsPath() {
  const vault = resolveVaultPath();
  if (!vault) return null;
  return path.join(vault, '_tags', 'signals.json');
}
const SIGNALS_MAX_AGE_HOURS = 24 * 14; // 超过 14 天视为过期

const TIME = () => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  return `【当前时间】${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 周${wd} ${p(d.getHours())}:${p(d.getMinutes())} —— 涉及「今天/明天/剩余天数」的表述一律以此为准，禁止沿用上一轮的日期假设；日期表述与此前对话冲突时，以本条时间为准。`;
};

const GUI = '【取证铁律】对用户环境/外部事实的断言必须有证据，禁止类推：\n' +
  '1) 「用户 Obsidian/webUI 能否渲染某语法」→ 先 grep 库里既有 md 找同款先例，有先例才允许用；无先例时明说「未验证」。\n' +
  '2) 「文件里有什么、代码怎么写的」→ 必须 read_file/grep 读过再说，禁止凭记忆或模式推测 API/签名/路径。\n' +
  '3) 任何「应该是/大概是/按理说」式判断都视为未验证——要么去查，要么明确标注不确定。\n' +
  '4) 被用户指出「你确认过吗/你猜的吧」时，如实承认未验证，立即去取证，不辩解。\n' +
  '5) 目标定位以用户原话为准：用户提到的模块/文件/主题名词是唯一定位依据；搜索结果只是线索，与原话冲突时以原话为准。对涉及用户口语指代文件/笔记的修改，动手前先复述目标（「你指的是 XX 文件吗」）确认。';

const GUI_COMPACT = '【取证铁律·精简】断言用户环境/外部事实必须有证据：读过的再说、查过的再讲；'
  + '「应该是/大概是」一律视为未验证——去查或标注不确定；目标定位以用户原话为准。\n';

function currentMode() {
  const m = String(process.env.ATOMCODE_EVIDENCE_MODE || 'full').toLowerCase();
  return ['full', 'compact', 'off'].includes(m) ? m : 'full';
}

// --- 信号索引匹配（§5 双通道） ---

const isCjk = c => c >= '\u4E00' && c <= '\u9FFF';

/** 对用户消息分词：英文标识符小写化 + 中文 bigram（与生成侧同规则）。 */
function tokenizeMessage(text) {
  const tokens = new Set();
  let ascii = '', cjk = '';
  const flush = () => {
    if (ascii.length >= 2) tokens.add(ascii.toLowerCase());
    ascii = '';
  };
  for (const c of text) {
    if (/[a-zA-Z0-9]/.test(c)) {
      ascii += c;
    } else if (isCjk(c)) {
      flush();
      cjk += c;
      if (cjk.length === 2) {
        tokens.add(cjk);
        cjk = cjk[1];
      }
    } else {
      flush();
      cjk = '';
    }
  }
  flush();
  return tokens;
}

/** 读取并校验 signals.json；缺失/过期/损坏返回 null（fail-open）。 */
function loadSignals() {
  try {
    const sigPath = signalsPath();
    if (!sigPath) return null; // vault_path 解析失败 → 跳过注入
    const raw = fs.readFileSync(sigPath, 'utf8');
    const data = JSON.parse(raw);
    if (!data.domains) return null;
    const stat = fs.statSync(sigPath);
    const ageHours = (Date.now() - stat.mtimeMs) / 3600000;
    if (ageHours > SIGNALS_MAX_AGE_HOURS) return null;
    return data;
  } catch (e) {
    return null;
  }
}

/** 对每个领域做双通道命中判定，返回 {domain, signal, topTerms} 或 null。 */
function matchDomain(tokens, signals) {
  let best = null;
  for (const [domain, sig] of Object.entries(signals.domains)) {
    const hitTerms = [];
    let fingerprintHit = null;
    let sum = 0;
    for (const t of tokens) {
      const w = sig.terms[t];
      if (w === undefined) continue;
      const isCjkToken = [...t].some(isCjk);
      const eff = isCjkToken ? w * CJK_DISCOUNT : w;
      sum += eff;
      if ((sig.fingerprints || []).includes(t)) fingerprintHit = t;
      hitTerms.push({ term: t, eff });
    }
    const hit = fingerprintHit !== null || sum >= SUM_THRESHOLD;
    if (hit && (!best || sum > best.sum)) {
      best = { domain, signal: sig, sum, hitTerms, fingerprintHit };
    }
  }
  return best;
}

/** 按 inverted 倒排表取 top-3 concepts 路径（命中数多者靠前）。 */
function topConcepts(match) {
  const counts = {};
  for (const { term } of match.hitTerms) {
    for (const p of (match.signal.inverted[term] || [])) {
      counts[p] = (counts[p] || 0) + 1;
    }
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([p]) => p);
}

/** 生成注入文本（≤500 字符），无命中返回空串。 */
function signalContext(userText) {
  let signals;
  try {
    signals = loadSignals();
  } catch (e) { signals = null; }
  if (!signals) return ''; // fail-open：缺失/过期/损坏 → 不注入
  const tokens = tokenizeMessage(userText);
  if (tokens.size === 0) return '';
  const match = matchDomain(tokens, signals);
  if (!match) return '';
  const concepts = topConcepts(match);
  let text = `\n【知识库信号】该消息命中知识库领域：${match.domain}`
    + (match.fingerprintHit ? `（强指纹：${match.fingerprintHit}）` : '')
    + `\n相关经验条目：${concepts.join('、')}`
    + `\n动手前可先检索该领域 MoC 获取既有经验。`;
  return text.length > 500 ? text.slice(0, 497) + '...' : text;
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => (buf += d));
process.stdin.on('end', () => {
  const mode = currentMode();
  let out = TIME() + '\n';
  if (mode === 'full') out += GUI;
  else if (mode === 'compact') out += GUI_COMPACT;
  // off：不注入铁律，仅保留时间行（全局日期重置规则）
  if (mode !== 'off') {
    try {
      out += signalContext(buf);
    } catch (e) { /* 信号注入失败不影响铁律注入 */ }
  }
  process.stdout.write(out + '\n');
  process.exit(0);
});
// stdin 异常也照样注入，fail-open
setTimeout(() => {
  const mode = currentMode();
  let out = TIME() + '\n';
  if (mode === 'full') out += GUI;
  else if (mode === 'compact') out += GUI_COMPACT;
  process.stdout.write(out + '\n');
  process.exit(0);
}, 500).unref();
