# Installs or updates google-chat-mcp on Windows and registers it with Claude Code (user scope).
# One-liner:  irm https://raw.githubusercontent.com/chiendev3/google-chat-mcp/main/install.ps1 | iex
# Re-running updates to the latest main.
# Overrides: $env:GCHAT_MCP_DIR (install dir), $env:GCHAT_MCP_REPO (clone URL). No param() block, so `| iex` works.
# Everything runs inside & { } so $ErrorActionPreference does not leak into the caller's session.
& {
  $ErrorActionPreference = "Stop"
  $InstallDir = if ($env:GCHAT_MCP_DIR) { $env:GCHAT_MCP_DIR } else { Join-Path $HOME "mcp-servers\google-chat-mcp" }
  $RepoUrl = if ($env:GCHAT_MCP_REPO) { $env:GCHAT_MCP_REPO } else { "https://github.com/chiendev3/google-chat-mcp.git" }

  # Resolve real executables (.exe/.cmd), never .ps1 shims: those are blocked under the default
  # "Restricted" ExecutionPolicy even when this script itself runs through `irm | iex`.
  function Find-App([string]$Name) {
    (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  }

  function Invoke-Step([string]$Label, [scriptblock]$Action) {
    Write-Host "==> $Label"
    & $Action
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "Step failed: $Label (exit $LASTEXITCODE)" }
  }

  $git = Find-App "git"
  $node = Find-App "node"
  $npm = Find-App "npm"
  foreach ($pair in @(@("git", $git), @("node", $node), @("npm", $npm))) {
    if (-not $pair[1]) { throw "$($pair[0]) is required but not found on PATH." }
  }
  $nodeMajor = [int](& $node -p "process.versions.node.split('.')[0]")
  if ($nodeMajor -lt 20) { throw "Node.js >= 20 is required (found $nodeMajor)." }

  if (Test-Path (Join-Path $InstallDir ".git")) {
    Invoke-Step "Updating $InstallDir" { & $git -C $InstallDir pull --ff-only }
  } else {
    Invoke-Step "Cloning into $InstallDir" { & $git clone $RepoUrl $InstallDir }
  }

  Push-Location $InstallDir
  try {
    Invoke-Step "Installing dependencies" { & $npm ci --no-fund --no-audit }
    Invoke-Step "Compiling" { & $npm run compile }
    Write-Host "==> Linking gchat-login / gchat-add-webhook / gchat-connect-official commands"
    & $npm link --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "npm link failed; the gchat-* commands are still runnable as: node `"$InstallDir\lib\<name>.js`""
    }
  } finally {
    Pop-Location
  }

  New-Item -ItemType Directory -Force (Join-Path $HOME ".google-chat-mcp") | Out-Null

  $entry = Join-Path $InstallDir "lib\index.js"
  $claude = Find-App "claude"
  if ($claude) {
    # cmd /c keeps "not found" on stderr away from PowerShell 5.1, where a redirected native stderr
    # line becomes a terminating error under ErrorActionPreference=Stop (first install has nothing to remove).
    cmd /c "`"$claude`" mcp remove google-chat -s user >nul 2>&1"
    Invoke-Step "Registering MCP server 'google-chat' (user scope)" { & $claude mcp add --scope user google-chat -- node $entry }
  } else {
    Write-Host "Claude Code CLI not found. Register manually: claude mcp add --scope user google-chat -- node `"$entry`""
  }

  Write-Host ""
  Write-Host "Done. Next steps:"
  Write-Host "  - Add a webhook:    gchat-add-webhook   (if PowerShell blocks it: gchat-add-webhook.cmd)"
  Write-Host "  - OAuth (optional): follow docs/google-setup-and-troubleshooting.md to get the Desktop client JSON,"
  Write-Host "                      save it to $HOME\.google-chat-mcp\oauth-client.json, then run gchat-login"
  Write-Host "  - Google's official Chat MCP (optional): run gchat-connect-official in a terminal"
  Write-Host "  - Restart Claude Code to load the server."
}
