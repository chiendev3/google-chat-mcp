// Reading, search, login flow, and the add-webhook browser form. Google is stubbed.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { ALL_SCOPES, connectClient, disconnectClient, home, json, realFetch, stub, text, writeToken } from "./test-harness.js";

beforeEach(() => {
  writeToken();
  stub.calls = [];
  stub.respond = () => json({});
});

let client: Client;
before(async () => { client = await connectClient(); });
after(() => disconnectClient(client));

test("list_messages sends filters, newest first, maps fields", async () => {
  stub.respond = () =>
    json({
      messages: [
        { name: "spaces/AAAAS1xyz9/messages/a", createTime: "2026-11-27T09:00:00Z", text: "hi", sender: { name: "users/1", type: "HUMAN" }, thread: { name: "spaces/AAAAS1xyz9/threads/t" } }
      ]
    });
  const r = await client.callTool({
    name: "gchat_list_messages",
    arguments: { space: "spaces/AAAAS1xyz9", limit: 5, after: "2026-11-27T00:00:00+07:00", thread_name: "spaces/AAAAS1xyz9/threads/t" }
  });
  const url = new URL(stub.calls[0].url);
  assert.equal(url.pathname, "/v1/spaces/AAAAS1xyz9/messages");
  assert.equal(url.searchParams.get("orderBy"), "createTime desc");
  assert.equal(url.searchParams.get("pageSize"), "5");
  assert.equal(url.searchParams.get("filter"), 'createTime > "2026-11-27T00:00:00+07:00" AND thread.name = spaces/AAAAS1xyz9/threads/t');
  assert.deepEqual(r.structuredContent, {
    space: "spaces/AAAAS1xyz9",
    messages: [{ name: "spaces/AAAAS1xyz9/messages/a", space: "spaces/AAAAS1xyz9", create_time: "2026-11-27T09:00:00Z", sender: { name: "users/1", type: "HUMAN" }, text: "hi", thread_name: "spaces/AAAAS1xyz9/threads/t" }],
    has_more: false
  });
});

test("list_messages bounds output and returns next_before cursor", async () => {
  const big = "x".repeat(3000);
  stub.respond = () =>
    json({
      messages: Array.from({ length: 40 }, (_, i) => ({ name: `spaces/AAAAS1xyz9/messages/${i}`, createTime: `2026-11-27T09:${String(59 - i).padStart(2, "0")}:00Z`, text: big }))
    });
  const r = await client.callTool({ name: "gchat_list_messages", arguments: { space: "spaces/AAAAS1xyz9", limit: 40 } });
  const out = r.structuredContent as { messages: { text: string; text_truncated?: boolean; create_time: string }[]; has_more: boolean; next_before?: string };
  assert.ok(text(r).length < 30_000);
  assert.equal(out.messages[0].text.length, 2000);
  assert.equal(out.messages[0].text_truncated, true);
  assert.equal(out.has_more, true);
  assert.equal(out.next_before, out.messages.at(-1)!.create_time);
});

test("sender display_name and email are passed through when Google provides them", async () => {
  stub.respond = () =>
    json({ messages: [{ name: "spaces/AAAAS1xyz9/messages/b", createTime: "t", text: "x", sender: { name: "users/9", displayName: "An Nguyen", email: "an@example.com", type: "HUMAN" } }] });
  const r = await client.callTool({ name: "gchat_list_messages", arguments: { space: "spaces/AAAAS1xyz9" } });
  const [msg] = (r.structuredContent as { messages: { sender: unknown }[] }).messages;
  assert.deepEqual(msg.sender, { name: "users/9", display_name: "An Nguyen", email: "an@example.com", type: "HUMAN" });
});

test("search builds an AND filter across all spaces and maps results", async () => {
  stub.respond = () =>
    json({
      results: [{ message: { name: "spaces/AAAAS7xyz9/messages/m1", createTime: "2026-11-20T01:00:00Z", text: "y".repeat(1200), sender: { name: "users/2", type: "HUMAN" } } }],
      nextPageToken: "n2"
    });
  const r = await client.callTool({
    name: "gchat_search_messages",
    arguments: { query: '"release notes"', space: "spaces/AAAAS7xyz9", sender: "b@example.com", after: "2026-11-01T00:00:00+07:00", has_attachment: true, limit: 10 }
  });
  assert.equal(stub.calls[0].url, "https://chat.googleapis.com/v1/spaces/-/messages:search");
  assert.equal(stub.calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(stub.calls[0].init.body)), {
    filter: '("release notes") AND space.name = "spaces/AAAAS7xyz9" AND sender.name = "users/b@example.com" AND createTime >= "2026-11-01T00:00:00+07:00" AND attachment:*',
    pageSize: 10
  });
  const out = r.structuredContent as { messages: { space: string; text: string; text_truncated?: boolean }[]; next_page_token?: string };
  assert.equal(out.messages[0].space, "spaces/AAAAS7xyz9");
  assert.equal(out.messages[0].text.length, 900);
  assert.equal(out.messages[0].text_truncated, true);
  assert.equal(out.next_page_token, "n2");
});

test("search requires a query or filter and passes page_token", async () => {
  const empty = await client.callTool({ name: "gchat_search_messages", arguments: {} });
  assert.equal(empty.isError, true);
  assert.equal(stub.calls.length, 0);
  stub.respond = () => json({});
  await client.callTool({ name: "gchat_search_messages", arguments: { mentions_me: true, page_token: "p9" } });
  assert.deepEqual(JSON.parse(String(stub.calls[0].init.body)), { filter: "annotations.user_mentions.user.name:users/me", pageSize: 10, pageToken: "p9" });
});

test("send with format=markdown sets markupSyntax; default chat format does not", async () => {
  stub.respond = () => json({ name: "spaces/AAAAS1xyz9/messages/md" });
  await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "# Title\n| a | b |", format: "markdown" } });
  await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "*bold*" } });
  assert.deepEqual(JSON.parse(String(stub.calls[0].init.body)), { text: "# Title\n| a | b |", markupSyntax: "MARKUP_SYNTAX_MARKDOWN" });
  assert.deepEqual(JSON.parse(String(stub.calls[1].init.body)), { text: "*bold*" });
});

test("list_messages via user_email resolves the DM", async () => {
  stub.respond = (url) => (url.includes("findDirectMessage") ? json({ name: "spaces/DM9" }) : json({ messages: [] }));
  const r = await client.callTool({ name: "gchat_list_messages", arguments: { user_email: "b@example.com" } });
  assert.match(stub.calls[1].url, /\/v1\/spaces\/DM9\/messages\?/);
  assert.equal((r.structuredContent as { space: string }).space, "spaces/DM9");
});

test("login missing a scope starts browser login and the error carries the auth URL", async () => {
  writeToken({ scope: "https://www.googleapis.com/auth/chat.messages.create" });
  const r = await client.callTool({ name: "gchat_list_messages", arguments: { space: "spaces/AAAAS1xyz9" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /lacks chat.spaces.readonly, chat.messages.readonly/);
  const authUrl = new URL(/https:\/\/accounts\.google\.com\S+/.exec(text(r))![0].replace(/\)\.?$/, ""));
  assert.match(authUrl.searchParams.get("scope")!, /chat\.messages\.readonly/);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(stub.calls.length, 0, "Chat API must not be called without a usable login");

  // gchat_login reuses the same pending login; complete it through the loopback redirect.
  stub.respond = () => json({ access_token: "new", refresh_token: "rt2", expires_in: 3600, scope: ALL_SCOPES });
  const loginCall = client.callTool({ name: "gchat_login", arguments: { wait_seconds: 10 } });
  const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
  redirect.search = new URLSearchParams({ code: "c1", state: authUrl.searchParams.get("state")! }).toString();
  const page = await realFetch(redirect);
  assert.equal(page.status, 200);
  assert.deepEqual((await loginCall).structuredContent, { status: "logged_in" });
  assert.match(String(stub.calls[0].init.body), /grant_type=authorization_code&code=c1&code_verifier=/);
  const saved = JSON.parse(readFileSync(join(home, "token.json"), "utf8"));
  assert.equal(saved.refresh_token, "rt2");
  assert.equal(saved.scope, ALL_SCOPES);
});

test("gchat_login reports already_logged_in without opening anything", async () => {
  const r = await client.callTool({ name: "gchat_login", arguments: {} });
  assert.deepEqual(r.structuredContent, { status: "already_logged_in" });
});

test("add_webhook form rejects bad input, then saves a valid webhook", async () => {
  const pending = await client.callTool({ name: "gchat_add_webhook", arguments: { wait_seconds: 0 } });
  const { form_url } = pending.structuredContent as { status: string; form_url: string };
  assert.equal((pending.structuredContent as { status: string }).status, "pending");
  assert.equal((await realFetch(new URL(form_url).origin + "/wrong")).status, 404);
  assert.match(await (await realFetch(form_url)).text(), /Webhook URL/);

  const post = (name: string, url: string) =>
    realFetch(form_url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ name, url }) });
  assert.equal((await post("bad", "https://evil.example/hook")).status, 400);

  const waiting = client.callTool({ name: "gchat_add_webhook", arguments: { wait_seconds: 10 } });
  const ok = await post("dev-team", "https://chat.googleapis.com/v1/spaces/AAAdev/messages?key=K&token=T");
  assert.equal(ok.status, 200);
  assert.deepEqual((await waiting).structuredContent, { status: "saved", name: "dev-team" });
  const hooks = JSON.parse(readFileSync(join(home, "webhooks.json"), "utf8"));
  assert.equal(hooks["dev-team"], "https://chat.googleapis.com/v1/spaces/AAAdev/messages?key=K&token=T");
  const listed = await client.callTool({ name: "gchat_list_saved", arguments: {} });
  assert.ok(!text(listed).includes("token=T"));
});
