#!/usr/bin/env bash
# Installs or updates google-chat-mcp on macOS/Linux and registers it with Claude Code (user scope).
# One-liner:  curl -fsSL https://raw.githubusercontent.com/chiendev3/google-chat-mcp/main/install.sh | bash
# Re-running updates to the latest main.
set -euo pipefail

INSTALL_DIR="${GCHAT_MCP_DIR:-$HOME/mcp-servers/google-chat-mcp}"
REPO_URL="${GCHAT_MCP_REPO:-https://github.com/chiendev3/google-chat-mcp.git}"

for tool in git node npm; do
  command -v "$tool" >/dev/null || { echo "$tool is required but not found on PATH." >&2; exit 1; }
done
node_major="$(node -p "process.versions.node.split('.')[0]")"
[ "$node_major" -ge 20 ] || { echo "Node.js >= 20 is required (found $node_major)." >&2; exit 1; }

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "==> Updating $INSTALL_DIR"; git -C "$INSTALL_DIR" pull --ff-only
else
  echo "==> Cloning into $INSTALL_DIR"; git clone "$REPO_URL" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
echo "==> Installing dependencies"; npm ci --no-fund --no-audit
echo "==> Compiling"; npm run compile
echo "==> Linking gchat-login / gchat-add-webhook / gchat-connect-official commands"
npm link --no-fund --no-audit || echo "npm link failed (may need a user-writable npm prefix); commands are still runnable via node $INSTALL_DIR/lib/*.js"

mkdir -p "$HOME/.google-chat-mcp" && chmod 700 "$HOME/.google-chat-mcp"

ENTRY="$INSTALL_DIR/lib/index.js"
if command -v claude >/dev/null; then
  claude mcp remove google-chat -s user >/dev/null 2>&1 || true
  echo "==> Registering MCP server 'google-chat' (user scope)"
  claude mcp add --scope user google-chat -- node "$ENTRY"
else
  echo "Claude Code CLI not found. Register manually: claude mcp add --scope user google-chat -- node \"$ENTRY\""
fi

cat <<EOF

Done. Next steps:
  - Add a webhook:    gchat-add-webhook
  - OAuth (optional): follow docs/google-setup-and-troubleshooting.md to get the Desktop client JSON,
                      save it to ~/.google-chat-mcp/oauth-client.json, then run gchat-login
  - Google's official Chat MCP (optional): run gchat-connect-official in a terminal
  - Restart Claude Code to load the server.
EOF
