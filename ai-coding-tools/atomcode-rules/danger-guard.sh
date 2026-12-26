#!/usr/bin/env bash
# ─── 危险命令拦截钩子（单条 ERE，一次 grep） ─────────────────────
# 借鉴 ECC Hookify：减少每条 pattern 一次 fork 的开销；命中落日志供复盘。
# 跨平台：macOS / Linux / Windows (Git Bash)
# 退出码语义：当前 exit 0 + JSON（与既有宿主契约一致）；
# 若 Task 0 实测确认宿主支持 exit 2 拦截，再改为 exit 2（对齐 hook.js）。

CONTEXT="${ATOMCODE_HOOK_CONTEXT:-}"
AC_HOME="${ATOMCODE_HOME:-$HOME/.atomcode}"
LOG="${AC_HOME}/datalog/hook-hits.log"

# 合并模式（ERE，-iE 大小写不敏感；GNU grep 支持 \b 词界）
# 覆盖原 12 条 pattern：rm -rf / rm -r -f / rm --recursive / git reset --hard /
# git checkout . / git checkout -- / git clean -f / git clean -fd / git restore . /
# del /F /S / rd /s /q / rmdir /s /q / dd if= / format / > /dev/sd
# 词界修正：\b 防止 perm/terminal 等词内部 rm 误命中；git checkout -- 排除 -b/-B
DANGER_ERE='\brm\b[[:space:]-]+(-[a-zA-Z]*[rf][a-zA-Z]*|--recursive)|\brm\b[[:space:]-]+r[[:space:]-]+f|\bgit\b[[:space:]]+reset[[:space:]]+--hard|\bgit\b[[:space:]]+checkout[[:space:]]+([.]|(-{2}[^-]|-{2}$))|\bgit\b[[:space:]]+clean[[:space:]]+-[a-zA-Z]*f|\bgit\b[[:space:]]+restore[[:space:]]+[.]|\bdel\b[^|;&]*[[:space:]]+/[sS][^|;&]*[[:space:]]+/[qQ]|\brd\b[[:space:]]+/s[[:space:]]+/q|\brmdir\b[[:space:]]+/s[[:space:]]+/q|\bdd\b[[:space:]]+if=|\bformat\b[[:space:]]|>[[:space:]]*/dev/sd'

if [ -n "$CONTEXT" ] && printf '%s' "$CONTEXT" | grep -qiE "$DANGER_ERE"; then
    REASON='⛔ 危险操作被拦截：可能造成数据丢失，请用户确认后再执行。'
    mkdir -p "$(dirname "$LOG")" 2>/dev/null
    printf '%s\t%s\n' "$(date -Is)" "$REASON" >> "$LOG" 2>/dev/null
    printf '%s\n' "{\"action\":\"block\",\"reason\":\"$REASON\"}"
    exit 0   # 与既有契约一致；Task 0 实测后如需改为 exit 2 再改
fi

printf '%s\n' '{"action":"allow"}'
exit 0