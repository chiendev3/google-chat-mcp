#!/usr/bin/env node
// `gchat-login`: terminal login. Same flow the MCP server starts automatically when a token is missing.
import { runCli } from "./cli-runner.js";
import { CONFIG_HOME, TOKEN_FILE } from "./config-paths-and-webhooks.js";
import { startBrowserLogin } from "./oauth-browser-login.js";

runCli(async () => {
  const login = await startBrowserLogin();
  console.log(`Config directory: ${CONFIG_HOME}`);
  console.log("Opened the Google login page. If the browser did not open, visit:\n");
  console.log(login.authUrl + "\n");
  await login.done;
  console.log(`Saved refresh token to ${TOKEN_FILE}`);
});
