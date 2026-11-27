// Drives the real server through an MCP client. fetch is stubbed so no message reaches Google.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

const home = mkdtempSync(join(tmpdir(), "gchat-mcp-test-"));
process.env.GCHAT_MCP_HOME = home;
process.env.GCHAT_NO_BROWSER = "1";
const ALL_SCOPES = ["chat.messages.create", "chat.spaces.readonly", "chat.messages.readonly"]
  .map((s) => `https://www.googleapis.com/auth/${s}`)
  .join(" ");
const writeToken = (extra: Record<string, unknown> = {}) =>
  writeFileSync(
    join(home, "token.json"),
    JSON.stringify({ refresh_token: "rt", access_token: "at", expiry_date: Date.now() + 3_600_000, scope: ALL_SCOPES, ...extra })
  );
const WEBHOOK_URL = "https://chat.googleapis.com/v1/spaces/AAAAteam/messages?key=SECRETKEY&token=SECRETTOKEN";
writeFileSync(join(home, "webhooks.json"), JSON.stringify({ team: WEBHOOK_URL }));
writeFileSync(join(home, "oauth-client.json"), JSON.stringify({ installed: { client_id: "cid", client_secret: "csecret" } }));
writeToken();

interface Call { url: string; init: RequestInit }
let calls: Call[] = [];
let respond: (url: string) => Response = () => new Response("{}");
const realFetch = globalThis.fetch;
let client: Client;

before(async () => {
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(String(input));
  }) as typeof fetch;
  const { buildGoogleChatServer } = await import("../build-google-chat-server.js");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await buildGoogleChatServer().connect(serverTransport);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
});

after(async () => {
  globalThis.fetch = realFetch;
  await client.close();
});

beforeEach(() => {
  writeToken();
  calls = [];
  respond = () => new Response("{}");
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const text = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { text: string }[])[0].text;

test("lists all tools", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "gchat_add_webhook", "gchat_list_messages", "gchat_list_saved", "gchat_list_spaces", "gchat_login",
    "gchat_save", "gchat_search_messages", "gchat_send_message"
  ]);
});

test("list_saved hides webhook key and token", async () => {
  const r = await client.callTool({ name: "gchat_list_saved", arguments: {} });
  assert.deepEqual(r.structuredContent, {
    webhooks: [{ name: "team", space: "spaces/AAAAteam" }], spaces: [], people: [], oauth_logged_in: true
  });
  assert.ok(!text(r).includes("SECRET"));
});

test("send via webhook with thread_key posts to the webhook URL with reply option", async () => {
  respond = () => json({ name: "spaces/AAAAteam/messages/m1", thread: { name: "spaces/AAAAteam/threads/t1" }, space: { name: "spaces/AAAAteam" } });
  const r = await client.callTool({ name: "gchat_send_message", arguments: { webhook: "team", text: "hello", thread_key: "deploy" } });
  assert.equal(r.isError, undefined);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("token"), "SECRETTOKEN");
  assert.equal(url.searchParams.get("messageReplyOption"), "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { text: "hello", thread: { threadKey: "deploy" } });
  assert.deepEqual(r.structuredContent, {
    message_name: "spaces/AAAAteam/messages/m1", space: "spaces/AAAAteam", thread_name: "spaces/AAAAteam/threads/t1", via: "webhook"
  });
});

test("send to space uses OAuth bearer token", async () => {
  respond = () => json({ name: "spaces/AAAAS1x/messages/m2", createTime: "2026-11-27T09:00:00Z" });
  const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "AAAAS1x", text: "hi" } });
  assert.equal(calls[0].url, "https://chat.googleapis.com/v1/spaces/AAAAS1x/messages");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer at");
  assert.equal((r.structuredContent as { via: string }).via, "oauth");
});

test("send to user_email resolves the DM first", async () => {
  respond = (url) => (url.includes("findDirectMessage") ? json({ name: "spaces/DM1" }) : json({ name: "spaces/DM1/messages/m3" }));
  const r = await client.callTool({ name: "gchat_send_message", arguments: { user_email: "a@example.com", text: "yo" } });
  assert.match(calls[0].url, /spaces:findDirectMessage\?name=users%2Fa%40example\.com$/);
  assert.equal(calls[1].url, "https://chat.googleapis.com/v1/spaces/DM1/messages");
  assert.equal((r.structuredContent as { space: string }).space, "spaces/DM1");
});

test("rejects zero or multiple targets without calling Google", async () => {
  const none = await client.callTool({ name: "gchat_send_message", arguments: { text: "x" } });
  const two = await client.callTool({ name: "gchat_send_message", arguments: { text: "x", webhook: "team", space: "AAAAS1x" } });
  assert.equal(none.isError, true);
  assert.equal(two.isError, true);
  assert.equal(calls.length, 0);
});

test("unknown webhook and invalid input are actionable errors", async () => {
  const unknown = await client.callTool({ name: "gchat_send_message", arguments: { webhook: "nope", text: "x" } });
  assert.match(text(unknown), /gchat_list_saved/);
  const tooLong = await client.callTool({ name: "gchat_send_message", arguments: { space: "AAAAS1x", text: "x".repeat(4097) } });
  assert.equal(tooLong.isError, true);
});

test("upstream 403 maps to a permission hint", async () => {
  respond = () => json({ error: { message: "The caller does not have permission" } }, 403);
  const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1x", text: "x" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /Permission denied/);
});

test("expired access token is refreshed and persisted before the API call", async () => {
  writeToken({ access_token: "old", expiry_date: 0 });
  respond = (url) => (url.startsWith("https://oauth2.googleapis.com") ? json({ access_token: "fresh", expires_in: 3600 }) : json({ name: "spaces/AAAAS1x/messages/m9" }));
  await client.callTool({ name: "gchat_send_message", arguments: { space: "AAAAS1x", text: "x" } });
  assert.match(String(calls[0].init.body), /grant_type=refresh_token&refresh_token=rt/);
  assert.equal((calls[1].init.headers as Record<string, string>).Authorization, "Bearer fresh");
  const saved = JSON.parse(readFileSync(join(home, "token.json"), "utf8"));
  assert.equal(saved.access_token, "fresh");
  assert.equal(saved.refresh_token, "rt");
});

test("list_spaces passes filter and page token, returns next_page_token", async () => {
  respond = () => json({ spaces: [{ name: "spaces/AAAAS1x", displayName: "Team", spaceType: "SPACE" }], nextPageToken: "p2" });
  const r = await client.callTool({ name: "gchat_list_spaces", arguments: { space_type: "SPACE", page_size: 10, page_token: "p1" } });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("filter"), 'spaceType = "SPACE"');
  assert.equal(url.searchParams.get("pageToken"), "p1");
  assert.deepEqual(r.structuredContent, { spaces: [{ name: "spaces/AAAAS1x", display_name: "Team", space_type: "SPACE" }], next_page_token: "p2" });
});
