#!/usr/bin/env node
// `gchat-connect-official`: registers Google's official Chat MCP server (chatmcp.googleapis.com)
// in Claude Code at user scope, using a pre-registered Google OAuth client.
// The client secret is read with hidden input (or MCP_CLIENT_SECRET) and passed to `claude` via env,
// so it never appears in shell history, process arguments, or the chat.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { runCli } from "./cli-runner.js";

const SERVER_NAME = "google-chat-official";
const SERVER_URL = "https://chatmcp.googleapis.com/mcp/v1";
const CALLBACK_PORT = Number(process.env.GCHAT_OFFICIAL_CALLBACK_PORT || 8765);
const CLAUDE_AI_REDIRECT = "https://claude.ai/api/mcp/auth_callback";

/** Reads one line; with `hidden`, readline echoes into a discarding stream so the secret is not shown. */
function ask(question: string, hidden = false): Promise<string> {
  process.stdout.write(question);
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  // readline swallows Ctrl+C in terminal mode; exit like a normal interrupted command.
  rl.on("SIGINT", () => {
    process.stdout.write("\n");
    process.exit(130);
  });
  return new Promise((resolve) =>
    rl.question("", (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    })
  );
}

/**
 * Runs the claude CLI. A shell is needed on Windows to resolve claude.cmd/.exe, so the command is
 * one string; every arg is a fixed token or validated (client ID matches CLIENT_ID_PATTERN).
 * The secret is never an argument, only the MCP_CLIENT_SECRET env var.
 */
function runClaude(args: string[], env: NodeJS.ProcessEnv = process.env, quiet = false): number {
  const result = spawnSync(["claude", ...args].join(" "), { stdio: quiet ? "ignore" : "inherit", env, shell: true });
  return result.status ?? 1;
}

const CLIENT_ID_PATTERN = /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/;

runCli(async () => {
  if (!Number.isInteger(CALLBACK_PORT) || CALLBACK_PORT < 1024 || CALLBACK_PORT > 65535) {
    throw new Error("GCHAT_OFFICIAL_CALLBACK_PORT must be a port number between 1024 and 65535.");
  }
  console.log(`Registers Google's Chat MCP server (${SERVER_URL}) in Claude Code as "${SERVER_NAME}".\n`);
  console.log("Before continuing, in Google Cloud Console (same project):");
  console.log("  1. Enable APIs: Google Chat API (chat.googleapis.com) and Google Chat MCP API (chatmcp.googleapis.com).");
  console.log("  2. Google Auth Platform > Clients > Create client > Web application, tick");
  console.log('     "Use this client for an AI-powered agent", and add Authorized redirect URIs:');
  console.log(`       http://localhost:${CALLBACK_PORT}/callback   (Claude Code)`);
  console.log(`       ${CLAUDE_AI_REDIRECT}   (claude.ai custom connector, optional)`);
  console.log("  3. Data Access: add the chat.spaces.readonly, chat.memberships.readonly, chat.messages.readonly,");
  console.log("     chat.messages.create, chat.users.readstate, chat.users.spacesettings scopes.");
  console.log("  4. Sending messages also needs the Chat app configured (Google Chat API > Configuration).\n");

  let clientId = process.env.GCHAT_OFFICIAL_CLIENT_ID ?? "";
  let clientSecret = process.env.MCP_CLIENT_SECRET ?? "";
  if ((!clientId || !clientSecret) && !process.stdin.isTTY) {
    throw new Error(
      "No terminal to prompt in. Run this command in your own terminal, or set GCHAT_OFFICIAL_CLIENT_ID and MCP_CLIENT_SECRET."
    );
  }
  if (!clientId) clientId = await ask("OAuth client ID: ");
  if (!clientSecret) clientSecret = await ask("OAuth client secret (hidden): ", true);
  if (!CLIENT_ID_PATTERN.test(clientId)) throw new Error("Client ID should look like 123-abc.apps.googleusercontent.com");
  if (!clientSecret) throw new Error("Client secret is required.");

  // `claude mcp add` refuses an existing name, so an old registration is removed first (only if present).
  const hadRegistration = runClaude(["mcp", "get", SERVER_NAME], process.env, true) === 0;
  if (hadRegistration) runClaude(["mcp", "remove", SERVER_NAME, "-s", "user"], process.env, true);
  const status = runClaude(
    [
      "mcp", "add", "--transport", "http", "--scope", "user",
      "--client-id", clientId, "--client-secret", "--callback-port", String(CALLBACK_PORT),
      SERVER_NAME, SERVER_URL
    ],
    { ...process.env, MCP_CLIENT_SECRET: clientSecret }
  );
  if (status !== 0) {
    const note = hadRegistration ? ` The previous "${SERVER_NAME}" registration was removed; run this command again.` : "";
    throw new Error(`claude mcp add failed (exit ${status}).${note}`);
  }
  console.log(`\nRegistered. In Claude Code run /mcp, select "${SERVER_NAME}" and choose Authenticate to sign in to Google.`);
});
