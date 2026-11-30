// Core tools driven through an MCP client. fetch is stubbed so no message reaches Google.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { ALL_SCOPES, connectClient, disconnectClient, home, json, realFetch, stub, text, writeToken } from "./test-harness.js";

const WEBHOOK_URL = "https://chat.googleapis.com/v1/spaces/AAAAteam/messages?key=SECRETKEY&token=SECRETTOKEN";

beforeEach(() => {
  writeToken();
  writeFileSync(join(home, "webhooks.json"), JSON.stringify({ team: WEBHOOK_URL }));
  stub.calls = [];
  stub.respond = () => json({});
});

let client: Client;
before(async () => { client = await connectClient(); });
after(() => disconnectClient(client));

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
  stub.respond = () => json({ name: "spaces/AAAAteam/messages/m1", thread: { name: "spaces/AAAAteam/threads/t1" }, space: { name: "spaces/AAAAteam" } });
  const r = await client.callTool({ name: "gchat_send_message", arguments: { webhook: "team", text: "hello", thread_key: "deploy" } });
  assert.equal(r.isError, undefined);
  assert.equal(stub.calls.length, 1);
  const url = new URL(stub.calls[0].url);
  assert.equal(url.searchParams.get("token"), "SECRETTOKEN");
  assert.equal(url.searchParams.get("messageReplyOption"), "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
  assert.deepEqual(JSON.parse(String(stub.calls[0].init.body)), { text: "hello", thread: { threadKey: "deploy" } });
  assert.deepEqual(r.structuredContent, {
    message_name: "spaces/AAAAteam/messages/m1", space: "spaces/AAAAteam", thread_name: "spaces/AAAAteam/threads/t1", via: "webhook"
  });
});

test("send to space uses OAuth bearer token", async () => {
  stub.respond = () => json({ name: "spaces/AAAAS1xyz9/messages/m2", createTime: "2026-11-27T09:00:00Z" });
  const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "hi" } });
  assert.equal(stub.calls[0].url, "https://chat.googleapis.com/v1/spaces/AAAAS1xyz9/messages");
  assert.equal((stub.calls[0].init.headers as Record<string, string>).Authorization, "Bearer at");
  assert.equal((r.structuredContent as { via: string }).via, "oauth");
});

test("send from a .md file keeps line breaks and blank lines exactly", async () => {
  const file = join(home, "message.md");
  writeFileSync(file, "﻿Chị ơi, review giúp em:\r\n\r\n- PR: https://x/pull/34\r\n- Test đã pass\r\n\r\nEm cảm ơn chị.\r\n");
  const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", file } });
  assert.equal(r.isError, undefined);
  const body = JSON.parse(String(stub.calls[0].init.body)) as { text: string };
  assert.equal(body.text, "Chị ơi, review giúp em:\n\n- PR: https://x/pull/34\n- Test đã pass\n\nEm cảm ơn chị.");
});

test("message file is refused when missing, not plain text, relative, or combined with text", async () => {
  const md = join(home, "ok.md");
  writeFileSync(md, "hi");
  const cases = [
    { file: join(home, "missing.md") },
    { file: join(home, "token.json") },
    { file: "message.md" },
    { file: md, text: "hi" },
    {}
  ];
  for (const extra of cases) {
    const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", ...extra } });
    assert.equal(r.isError, true, JSON.stringify(extra));
  }
  assert.equal(stub.calls.length, 0);
});

test("send to user_email resolves the DM first", async () => {
  stub.respond = (url) => (url.includes("findDirectMessage") ? json({ name: "spaces/DM1" }) : json({ name: "spaces/DM1/messages/m3" }));
  const r = await client.callTool({ name: "gchat_send_message", arguments: { user_email: "a@example.com", text: "yo" } });
  assert.match(stub.calls[0].url, /spaces:findDirectMessage\?name=users%2Fa%40example\.com$/);
  assert.equal(stub.calls[1].url, "https://chat.googleapis.com/v1/spaces/DM1/messages");
  assert.equal((r.structuredContent as { space: string }).space, "spaces/DM1");
});

test("rejects zero or multiple targets without calling Google", async () => {
  const none = await client.callTool({ name: "gchat_send_message", arguments: { text: "x" } });
  const two = await client.callTool({ name: "gchat_send_message", arguments: { text: "x", webhook: "team", space: "spaces/AAAAS1xyz9" } });
  assert.equal(none.isError, true);
  assert.equal(two.isError, true);
  assert.equal(stub.calls.length, 0);
});

test("unknown webhook and invalid input are actionable errors", async () => {
  const unknown = await client.callTool({ name: "gchat_send_message", arguments: { webhook: "nope", text: "x" } });
  assert.match(text(unknown), /gchat_list_saved/);
  const tooLong = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "x".repeat(4097) } });
  assert.equal(tooLong.isError, true);
});

test("upstream 403 maps to a permission hint", async () => {
  stub.respond = () => json({ error: { message: "The caller does not have permission" } }, 403);
  const r = await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "x" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /Permission denied/);
});

test("expired access token is refreshed and persisted before the API call", async () => {
  writeToken({ access_token: "old", expiry_date: 0 });
  stub.respond = (url) => (url.startsWith("https://oauth2.googleapis.com") ? json({ access_token: "fresh", expires_in: 3600 }) : json({ name: "spaces/AAAAS1xyz9/messages/m9" }));
  await client.callTool({ name: "gchat_send_message", arguments: { space: "spaces/AAAAS1xyz9", text: "x" } });
  assert.match(String(stub.calls[0].init.body), /grant_type=refresh_token&refresh_token=rt/);
  assert.equal((stub.calls[1].init.headers as Record<string, string>).Authorization, "Bearer fresh");
  const saved = JSON.parse(readFileSync(join(home, "token.json"), "utf8"));
  assert.equal(saved.access_token, "fresh");
  assert.equal(saved.refresh_token, "rt");
});

test("list_spaces passes filter and page token, returns next_page_token", async () => {
  stub.respond = () => json({ spaces: [{ name: "spaces/AAAAS1xyz9", displayName: "Team", spaceType: "SPACE" }], nextPageToken: "p2" });
  const r = await client.callTool({ name: "gchat_list_spaces", arguments: { space_type: "SPACE", page_size: 10, page_token: "p1" } });
  const url = new URL(stub.calls[0].url);
  assert.equal(url.searchParams.get("filter"), 'spaceType = "SPACE"');
  assert.equal(url.searchParams.get("pageToken"), "p1");
  assert.deepEqual(r.structuredContent, { spaces: [{ name: "spaces/AAAAS1xyz9", display_name: "Team", space_type: "SPACE" }], next_page_token: "p2" });
});
