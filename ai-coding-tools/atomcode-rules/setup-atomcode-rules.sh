#!/usr/bin/env bash
# ==============================================================
# AtomCode 全局规则 + pre_tool_use 钩子 · 一键初始化脚本
# 跨平台：macOS / Linux / Windows (Git Bash)
# 从脚本所在目录复制（不再内联 heredoc，避免规则副本漂移）
# ==============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATOMCODE_DIR="${HOME}/.atomcode"
HOOKS_DIR="${ATOMCODE_DIR}/hooks"

echo "[1/4] 创建目录 ..."
mkdir -p "${HOOKS_DIR}"

# ─── 文件 1: ATOMCODE.md + rules/（复制，不内联） ───────────────
echo "[2/4] 复制 ATOMCODE.md + rules/ ..."
if [ ! -f "${SCRIPT_DIR}/ATOMCODE.md" ]; then
    echo "ERROR: 未找到 ${SCRIPT_DIR}/ATOMCODE.md —— 请从 atomcode-rules 仓库目录运行本脚本" >&2
    exit 1
fi
cp "${SCRIPT_DIR}/ATOMCODE.md" "${ATOMCODE_DIR}/ATOMCODE.md"
if [ -d "${SCRIPT_DIR}/rules" ]; then
    cp -R "${SCRIPT_DIR}/rules" "${ATOMCODE_DIR}/"
else
    echo "WARN: 未找到 rules/ 目录，主题文档未部署（入口路由表将失效）" >&2
fi

# ─── 文件 2: hooks.json ─────────────────────────────────────────
echo "[3/4] 写入 hooks.json ..."
cat > "${ATOMCODE_DIR}/hooks.json" << HOOKS_EOF
{
  "hooks": {
    "knowledge-flag-search": {
      "event": "pre_tool_use",
      "matcher": "mcp__dao-distill-mcp__search_vault|mcp__dao-distill-mcp__read_note|mcp__dao-distill-mcp__vault_structure",
      "command": "bash \"\${HOME}/.atomcode/hooks/flag-searcher.sh\"",
      "timeout_ms": 1000
    },
    "knowledge-check-before-write": {
      "event": "pre_tool_use",
      "matcher": "edit_file|write_file",
      "command": "bash \"\${HOME}/.atomcode/hooks/knowledge-enforcer.sh\"",
      "timeout_ms": 5000
    },
    "dangerous-command-guard": {
      "event": "pre_tool_use",
      "matcher": "bash",
      "command": "bash \"\${HOME}/.atomcode/hooks/danger-guard.sh\"",
      "timeout_ms": 3000
    }
  }
}
HOOKS_EOF

# ─── 文件 3: flag-searcher.sh ─────────────────────────────────
echo "[4/4] 写入 hooks/ 脚本 ..."
cat > "${HOOKS_DIR}/flag-searcher.sh" << 'SCRIPT_EOF'
#!/usr/bin/env bash
FLAG_FILE="${TMPDIR:-/tmp}/atomcode_kb_$(whoami).flag"
touch "$FLAG_FILE"
echo '{"action":"allow"}'
exit 0
SCRIPT_EOF

# ─── 文件 4: knowledge-enforcer.sh ───────────────────────────
cat > "${HOOKS_DIR}/knowledge-enforcer.sh" << 'SCRIPT_EOF'
#!/usr/bin/env bash
FLAG_FILE="${TMPDIR:-/tmp}/atomcode_kb_$(whoami).flag"
if [ -f "$FLAG_FILE" ]; then
    echo '{"action":"allow"}'
    exit 0
fi
TOOL_NAME="${ATOMCODE_TOOL_NAME:-unknown}"
cat <<EOF
{"action":"block","reason":"⚠️ 检测到您正在修改代码（${TOOL_NAME}），但当前会话尚未查询过知识库。请先通过 dao-distill-mcp 的 search_vault 搜索相关经验，然后再执行修改。"}
EOF
exit 0
SCRIPT_EOF

# ─── 文件 5: danger-guard.sh ─────────────────────────────────
cat > "${HOOKS_DIR}/danger-guard.sh" << 'SCRIPT_EOF'
#!/usr/bin/env bash
CONTEXT="${ATOMCODE_HOOK_CONTEXT:-}"
DANGER_PATTERNS=(
    'rm -rf'
    'rm -r -f'
    'rm --recursive'
    'git reset --hard'
    'git checkout .'
    'git checkout -- '
    'git clean -f'
    'git clean -fd'
    'git restore .'
    'del /F /S'
    'rd /s /q'
    'rmdir /s /q'
    'dd if='
)
for pattern in "${DANGER_PATTERNS[@]}"; do
    if echo "$CONTEXT" | grep -qiF "$pattern"; then
        cat <<EOF
{"action":"block","reason":"⛔ 危险操作被拦截：${pattern} 可能造成数据丢失，请用户确认后再执行。"}
EOF
        exit 0
    fi
done
echo '{"action":"allow"}'
exit 0
SCRIPT_EOF

# ─── 设置可执行权限（macOS/Linux） ────────────────────────────
chmod +x "${HOOKS_DIR}/flag-searcher.sh" \
         "${HOOKS_DIR}/knowledge-enforcer.sh" \
         "${HOOKS_DIR}/danger-guard.sh" 2>/dev/null || true

# ─── 完成 ──────────────────────────────────────────────────────
echo ""
echo "✅ AtomCode 全局规则 + 钩子部署完成！"
echo "   目录: ${ATOMCODE_DIR}"
echo "   ├── ATOMCODE.md（地图入口）"
echo "   ├── rules/（主题文档）"
echo "   ├── hooks.json"
echo "   └── hooks/"
echo "        ├── flag-searcher.sh"
echo "        ├── knowledge-enforcer.sh"
echo "        └── danger-guard.sh"
echo ""
echo "接下来："
echo "  1. 在 AtomCode 中执行 memory 记住偏好："
echo "     \"Bug 处理按 rules/bug-workflow.md 的信号分级执行：有错误指纹必须检索知识库，冷启动不检索\""
echo "  2. 确保 dao-distill-mcp 已配置在 mcp.json 中"
echo "  3. 重启 AtomCode 后生效"
echo ""
echo "从另一台机器同步：将 ${ATOMCODE_DIR} 目录整体复制即可。"
