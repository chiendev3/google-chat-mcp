# Installs or updates google-chat-mcp on Windows and registers it with Claude Code (user scope).
# One-liner:  irm https://raw.githubusercontent.com/chiendev3/google-chat-mcp/main/install.ps1 | iex
# Re-running updates to the latest main.
# Overrides: $env:GCHAT_MCP_DIR (install dir), $env:GCHAT_MCP_REPO (clone URL). No param() block, so `| iex` works.
$ErrorActionPreference = "Stop"
$InstallDir = if ($env:GCHAT_MCP_DIR) { $env:GCHAT_MCP_DIR } else { Join-Path $HOME "mcp-servers\google-chat-mcp" }
$RepoUrl = if ($env:GCHAT_MCP_REPO) { $env:GCHAT_MCP_REPO } else { "https://github.com/chiendev3/google-chat-mcp.git" }

function Invoke-Step([string]$Label, [scriptblock]$Action) {
  Write-Host "==> $Label"
  & $Action
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "Step failed: $Label (exit $LASTEXITCODE)" }
}

foreach ($tool in "git", "node", "npm") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required but not found on PATH." }
}
$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]"))
if ($nodeMajor -lt 20) { throw "Node.js >= 20 is required (found $nodeMajor)." }

if (Test-Path (Join-Path $InstallDir ".git")) {
  Invoke-Step "Updating $InstallDir" { git -C $InstallDir pull --ff-only }
} else {
  Invoke-Step "Cloning into $InstallDir" { git clone $RepoUrl $InstallDir }
}

Push-Location $InstallDir
try {
  Invoke-Step "Installing dependencies" { npm ci --no-fund --no-audit }
  Invoke-Step "Compiling" { npm run compile }
  Invoke-Step "Linking gchat-login / gchat-add-webhook / gchat-connect-official commands" { npm link --no-fund --no-audit }
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force (Join-Path $HOME ".google-chat-mcp") | Out-Null

$entry = Join-Path $InstallDir "lib\index.js"
if (Get-Command claude -ErrorAction SilentlyContinue) {
  claude mcp remove google-chat -s user 2>$null | Out-Null
  Invoke-Step "Registering MCP server 'google-chat' (user scope)" { claude mcp add --scope user google-chat -- node $entry }
} else {
  Write-Host "Claude Code CLI not found. Register manually: claude mcp add --scope user google-chat -- node `"$entry`""
}

Write-Host ""
Write-Host "Done. Next steps:"
Write-Host "  - Add a webhook:   gchat-add-webhook"
Write-Host "  - OAuth (optional): save Desktop client JSON to $HOME\.google-chat-mcp\oauth-client.json, then run gchat-login"
Write-Host "  - Google's official Chat MCP (optional): run gchat-connect-official in a terminal"
Write-Host "  - Restart Claude Code to load the server."
