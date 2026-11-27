#!/usr/bin/env node
// stdio entry point. Logs go to stderr; stdout carries only MCP protocol messages.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { buildGoogleChatServer } from "./build-google-chat-server.js";
import { CONFIG_HOME } from "./config-paths-and-webhooks.js";
import { startBrowserLogin } from "./oauth-browser-login.js";
import { hasUsableLogin, isOAuthClientConfigured } from "./oauth-token-store.js";

const handle = serveStdio(buildGoogleChatServer);
console.error(`google-chat-mcp-server running on stdio (config: ${CONFIG_HOME})`);

// Exit when the client goes away. A pending login or webhook form keeps a local server and timer
// alive for minutes, which would otherwise leave an orphan process behind every closed session.
const shutdown = () => void handle.close().finally(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);

// Auto-login at startup: only when the user opted into OAuth (client file present) and the
// saved login is missing or lacks a scope. Set GCHAT_AUTO_LOGIN=0 to disable.
if (process.env.GCHAT_AUTO_LOGIN !== "0" && isOAuthClientConfigured() && !hasUsableLogin()) {
  startBrowserLogin().then(
    (login) => console.error(`Google login needed; opened browser. URL: ${login.authUrl}`),
    (error: unknown) => console.error("Auto-login could not start:", error)
  );
}
