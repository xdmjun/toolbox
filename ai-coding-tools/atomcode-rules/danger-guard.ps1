param()

# ─── 危险命令拦截钩子（PowerShell 版，单条正则 + 命中日志） ──────────
# 借鉴 ECC Hookify：减少逐条 pattern 匹配开销；命中落日志供复盘。
# 与 danger-guard.sh 逻辑对齐；退出码语义：当前 exit 0 + JSON（与既有宿主契约一致）。

$context = $env:ATOMCODE_HOOK_CONTEXT
$acHome = if ($env:ATOMCODE_HOME) { $env:ATOMCODE_HOME } else { Join-Path $env:USERPROFILE ".atomcode" }
$logDir = Join-Path $acHome "datalog"
$logFile = Join-Path $logDir "hook-hits.log"

# 合并模式（.NET regex，IgnoreCase）——与 danger-guard.sh 的 DANGER_ERE 逐分支对齐
# 覆盖原 15 条 pattern：rm -rf / rm -r -f / rm --recursive / git reset --hard /
# git checkout . / git checkout -- / git clean -f / git clean -fd / git restore . /
# del /F /S / rd /s /q / rmdir /s /q / format / dd if= / > /dev/sd
# 词界：\b 防止 perm/terminal 等词内部 rm 误命中；git checkout -- 排除 -b/-B
$dangerPattern = '\brm\b\s+(-[a-zA-Z]*[rf][a-zA-Z]*|--recursive)|\brm\b\s+-r\s+-f\b|\bgit\b\s+reset\s+--hard|\bgit\b\s+checkout\s+([.]|(-{2}[^-]|-{2}$))|\bgit\b\s+clean\s+-[a-zA-Z]*f|\bgit\b\s+restore\s+[.]|\bdel\b[^|;&]*\s+/[sS][^|;&]*\s+/[qQ]|\brd\b\s+/s\s+/q|\brmdir\b\s+/s\s+/q|\bdd\b\s+if=|\bformat\b\s|>\s*/dev/sd'

if ($context -and [regex]::IsMatch($context, $dangerPattern, 'IgnoreCase')) {
    $reason = '⛔ 危险操作被拦截：可能造成数据丢失，请用户确认后再执行。'
    try {
        if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
        Add-Content -Path $logFile -Value "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz')`t$reason" -Encoding UTF8
    } catch { }
    Write-Output ('{"action":"block","reason":"' + $reason + '"}')
    exit 0
}

Write-Output '{"action":"allow"}'
exit 0