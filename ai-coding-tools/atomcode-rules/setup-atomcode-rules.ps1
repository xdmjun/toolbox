<#
.SYNOPSIS
    AtomCode 全局规则 + pre_tool_use 钩子 一键初始化脚本
.DESCRIPTION
    从脚本所在目录复制（不再内联 heredoc，避免规则副本漂移）：
      1. ~/.atomcode/ATOMCODE.md          — 地图入口（全局硬约束 + 路由表）
      2. ~/.atomcode/rules/*.md            — 主题文档（按需读取）
      3. ~/.atomcode/hooks.json           — pre_tool_use 钩子配置
      4. ~/.atomcode/hooks/*.ps1          — 3 个钩子脚本
    PowerShell 5.1+ / PowerShell Core 均兼容。
.LINK
    SOP: ~/.atomcode/hooks/SOP.md
#>

$ErrorActionPreference = 'Stop'
$atomcodeDir = "$env:USERPROFILE\.atomcode"
$hooksDir    = "$atomcodeDir\hooks"
$srcDir      = $PSScriptRoot

# ─── 创建目录 ──────────────────────────────────────────────────
Write-Host '[1/4] 创建目录 ...' -ForegroundColor Cyan
$null = New-Item -ItemType Directory -Path $atomcodeDir -Force
$null = New-Item -ItemType Directory -Path $hooksDir  -Force

# ─── 文件 1: ATOMCODE.md + rules/（复制，不内联） ────────────────
Write-Host '[2/4] 复制 ATOMCODE.md + rules/ ...' -ForegroundColor Cyan
$entrySrc = Join-Path $srcDir 'ATOMCODE.md'
if (-not (Test-Path $entrySrc)) { throw "未找到 $entrySrc —— 请从 atomcode-rules 仓库目录运行本脚本" }
Copy-Item -Path $entrySrc -Destination "$atomcodeDir\ATOMCODE.md" -Force

$rulesSrc = Join-Path $srcDir 'rules'
if (Test-Path $rulesSrc) {
    Copy-Item -Path $rulesSrc -Destination "$atomcodeDir\rules" -Recurse -Force
} else {
    Write-Warning "未找到 rules/ 目录，主题文档未部署（入口路由表将失效）"
}

# ─── 文件 2: hooks.json ────────────────────────────────────────
Write-Host '[3/4] 写入 hooks.json ...' -ForegroundColor Cyan
@'
{
  "hooks": {
    "knowledge-flag-search": {
      "event": "pre_tool_use",
      "matcher": "mcp__dao-distill-mcp__search_vault|mcp__dao-distill-mcp__read_note|mcp__dao-distill-mcp__vault_structure",
      "command": "powershell -NoProfile -File \"$env:USERPROFILE\\.atomcode\\hooks\\flag-searcher.ps1\"",
      "timeout_ms": 1000
    },
    "knowledge-check-before-write": {
      "event": "pre_tool_use",
      "matcher": "edit_file|write_file",
      "command": "powershell -NoProfile -File \"$env:USERPROFILE\\.atomcode\\hooks\\knowledge-enforcer.ps1\"",
      "timeout_ms": 5000
    },
    "dangerous-command-guard": {
      "event": "pre_tool_use",
      "matcher": "bash",
      "command": "powershell -NoProfile -File \"$env:USERPROFILE\\.atomcode\\hooks\\danger-guard.ps1\"",
      "timeout_ms": 3000
    }
  }
}
'@ | Set-Content -Path "$atomcodeDir\hooks.json" -Encoding UTF8

# ─── 文件 3: flag-searcher.ps1 ─────────────────────────────────
Write-Host '[4/4] 写入 hooks/ 脚本 ...' -ForegroundColor Cyan
@'
param()

$flagFile = [System.IO.Path]::Combine($env:TEMP, "atomcode_kb_$pid.flag")
$null > $flagFile
Write-Output '{"action":"allow"}'
exit 0
'@ | Set-Content -Path "$hooksDir\flag-searcher.ps1" -Encoding UTF8

# ─── 文件 4: knowledge-enforcer.ps1 ───────────────────────────
@'
param()

$flagFile = [System.IO.Path]::Combine($env:TEMP, "atomcode_kb_$pid.flag")

if (Test-Path $flagFile) {
    Write-Output '{"action":"allow"}'
    exit 0
}

$toolName = $env:ATOMCODE_TOOL_NAME
Write-Output @"
{"action":"block","reason":"⚠️ 检测到您正在修改代码（$toolName），但当前会话尚未查询过知识库。请先通过 dao-distill-mcp 的 search_vault 搜索相关经验，然后再执行修改。"}
"@
exit 0
'@ | Set-Content -Path "$hooksDir\knowledge-enforcer.ps1" -Encoding UTF8

# ─── 文件 5: danger-guard.ps1 ─────────────────────────────────
@'
param()

$context = $env:ATOMCODE_HOOK_CONTEXT

$dangerPatterns = @(
    'rm -rf',
    'rm -r -f',
    'rm --recursive',
    'git reset --hard',
    'git checkout \.',
    'git checkout -- ',
    'git clean -f',
    'git clean -fd',
    'git restore \.',
    'del /F /S',
    'rd /s /q',
    'rmdir /s /q',
    'format ',
    'dd if=',
    '> /dev/sd'
)

foreach ($pattern in $dangerPatterns) {
    if ($context -match [regex]::Escape($pattern)) {
        Write-Output @"
{"action":"block","reason":"⛔ 危险操作被拦截：`"$pattern`" 可能造成数据丢失，请用户确认后再执行。"}
"@
        exit 0
    }
}

Write-Output '{"action":"allow"}'
exit 0
'@ | Set-Content -Path "$hooksDir\danger-guard.ps1" -Encoding UTF8

# ─── 完成 ──────────────────────────────────────────────────────
Write-Host ''
Write-Host '✅ AtomCode 全局规则 + 钩子部署完成！' -ForegroundColor Green
Write-Host "   目录: $atomcodeDir" -ForegroundColor Gray
Write-Host "   ├── ATOMCODE.md（地图入口）" -ForegroundColor Gray
Write-Host "   ├── rules/（主题文档）" -ForegroundColor Gray
Write-Host "   ├── hooks.json" -ForegroundColor Gray
Write-Host "   └── hooks/" -ForegroundColor Gray
Write-Host "        ├── flag-searcher.ps1" -ForegroundColor Gray
Write-Host "        ├── knowledge-enforcer.ps1" -ForegroundColor Gray
Write-Host "        └── danger-guard.ps1" -ForegroundColor Gray
Write-Host ''
Write-Host '接下来：' -ForegroundColor Yellow
Write-Host '  1. 运行 memory 记住偏好：' -ForegroundColor Yellow
Write-Host '     "Bug 处理按 rules/bug-workflow.md 的信号分级执行：有错误指纹必须检索知识库，冷启动不检索"' -ForegroundColor DarkYellow
Write-Host '  2. 确保 dao-distill-mcp MCP 服务已配置在 mcp.json 中' -ForegroundColor Yellow
Write-Host '  3. 重启 AtomCode 后生效' -ForegroundColor Yellow
