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

# ─── 文件 2~5: hooks.json + hooks/ 脚本（复制仓库真源，不内联） ──
Write-Host '[3/4] 复制 hooks.json + hooks/ 脚本 ...' -ForegroundColor Cyan
foreach ($f in @('hooks.json', 'hook.js', 'evidence-guard.js', 'danger-guard.ps1')) {
    $src = Join-Path $srcDir $f
    if (Test-Path $src) {
        if ($f -eq 'hooks.json') {
            Copy-Item -Path $src -Destination "$atomcodeDir\hooks.json" -Force
        } else {
            Copy-Item -Path $src -Destination "$hooksDir\$f" -Force
        }
    } else {
        Write-Warning "未找到 $src，已跳过"
    }
}

# ─── 旧三件套（flag-searcher / knowledge-enforcer）：仅当本目录存在时复制 ──
foreach ($f in @('flag-searcher.ps1', 'knowledge-enforcer.ps1')) {
    $src = Join-Path $srcDir $f
    if (Test-Path $src) { Copy-Item -Path $src -Destination "$hooksDir\$f" -Force }
}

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
