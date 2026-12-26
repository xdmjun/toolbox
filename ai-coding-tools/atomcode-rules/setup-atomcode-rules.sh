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

# ─── 文件 2~5: hooks.json + hooks/ 脚本（复制仓库真源，不内联） ──
echo "[3/4] 复制 hooks.json + hooks/ 脚本 ..."
for f in hooks.json hook.js evidence-guard.js danger-guard.sh danger-guard.ps1; do
    if [ -f "${SCRIPT_DIR}/${f}" ]; then
        if [ "${f}" = "hooks.json" ]; then
            cp "${SCRIPT_DIR}/${f}" "${ATOMCODE_DIR}/hooks.json"
        else
            cp "${SCRIPT_DIR}/${f}" "${HOOKS_DIR}/${f}"
        fi
    else
        echo "WARN: 未找到 ${SCRIPT_DIR}/${f}，已跳过" >&2
    fi
done

# ─── 旧三件套（flag-searcher / knowledge-enforcer）：仅当本目录存在时复制 ──
for f in flag-searcher.sh knowledge-enforcer.sh; do
    [ -f "${SCRIPT_DIR}/${f}" ] && cp "${SCRIPT_DIR}/${f}" "${HOOKS_DIR}/${f}"
done

# ─── 设置可执行权限（macOS/Linux） ────────────────────────────
chmod +x "${HOOKS_DIR}"/*.sh 2>/dev/null || true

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
