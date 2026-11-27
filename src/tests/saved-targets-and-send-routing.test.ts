// Saved spaces/people, `to` resolution (saved first, fuzzy), and bot/me routing. Google is stubbed.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { ALL_SCOPES, connectClient, disconnectClient, home, json, realFetch, stub, text, writeToken } from "./test-harness.js";

const HOOK_URL = "https://chat.googleapis.com/v1/spaces/AAAAbotspace/messages?key=K&token=T";
const save = (target: string, name?: string) => client.callTool({ name: "gchat_save", arguments: { target, ...(name ? { name } : {}) } });
const send = (args: Record<string, unknown>) => client.callTool({ name: "gchat_send_message", arguments: { text: "hi", ...args } });

beforeEach(() => {
  writeToken();
  for (const f of ["spaces.json", "people.json", "webhooks.json"]) rmSync(join(home, f), { force: true });
  writeFileSync(join(home, "webhooks.json"), JSON.stringify({ "bot-alerts": HOOK_URL }));
  stub.calls = [];
  stub.respond = (url) => json({ name: `${new URL(url).pathname.replace("/v1/", "").replace(/\/messages.*/, "")}/messages/m1` });
});

let client: Client;
before(async () => { client = await connectClient(); });
after(() => disconnectClient(client));

test("save parses every Chat link format into spaces/<id>", async () => {
  const links = [
    "https://chat.google.com/room/AAAAlink1?cls=7",
    "https://mail.google.com/chat/u/0/#chat/space/AAAAlink2",
    "https://chat.google.com/u/0/app/chat/AAAAlink3",
    "https://chat.google.com/dm/xyzDM12345",
    "spaces/AAAAlink5",
    "AAAAlink6"
  ];
  for (const [i, link] of links.entries()) {
    const r = await save(link, `s${i}`);
    assert.equal(r.isError, undefined, text(r));
  }
  const saved = JSON.parse(readFileSync(join(home, "spaces.json"), "utf8"));
  assert.deepEqual(Object.values(saved), [
    "spaces/AAAAlink1", "spaces/AAAAlink2", "spaces/AAAAlink3", "spaces/xyzDM12345", "spaces/AAAAlink5", "spaces/AAAAlink6"
  ]);
});

test("space name defaults to its display name; people default to email local part", async () => {
  stub.respond = () => json({ name: "spaces/AAAAteamd", displayName: "Team Dev Việt Nam" });
  const space = await save("https://chat.google.com/room/AAAAteamd");
  assert.deepEqual(space.structuredContent, { kind: "space", name: "team-dev-viet-nam", value: "spaces/AAAAteamd" });
  const person = await save("An.Nguyen@Example.com");
  assert.deepEqual(person.structuredContent, { kind: "person", name: "an.nguyen", value: "an.nguyen@example.com" });
  const listed = await client.callTool({ name: "gchat_list_saved", arguments: {} });
  const out = listed.structuredContent as { spaces: unknown[]; people: unknown[] };
  assert.deepEqual(out.spaces, [{ name: "team-dev-viet-nam", space: "spaces/AAAAteamd" }]);
  assert.deepEqual(out.people, [{ name: "an.nguyen", email: "an.nguyen@example.com" }]);
});

test("save rejects webhook URLs and cross-kind name collisions", async () => {
  const hook = await save(HOOK_URL, "x");
  assert.match(text(hook), /gchat_add_webhook/);
  await save("spaces/AAAAcoll1", "shared");
  const clash = await save("b@example.com", "shared");
  assert.match(text(clash), /already saved as a space/);
});

test("`to` uses saved people first, with fuzzy accent-insensitive matching, then opens the DM", async () => {
  await save("an.nguyen@example.com", "Ân-Nguyễn");
  stub.respond = (url) => (url.includes("findDirectMessage") ? json({ name: "spaces/DMan12345" }) : json({ name: "spaces/DMan12345/messages/m1" }));
  const r = await send({ to: "an nguyen" });
  assert.equal(r.isError, undefined, text(r));
  assert.match(stub.calls[0].url, /findDirectMessage\?name=users%2Fan\.nguyen%40example\.com/);
  assert.equal(stub.calls[1].url, "https://chat.googleapis.com/v1/spaces/DMan12345/messages");
});

test("`to` prefers the saved name that matches fully after normalizing over partial matches", async () => {
  await save("spaces/AAAAdev01", "team-dev");
  await save("spaces/AAAAdev02", "team-devops");
  const r = await send({ to: "Team Dev" });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(stub.calls[0].url, "https://chat.googleapis.com/v1/spaces/AAAAdev01/messages");
});

test("ambiguous `to` lists candidates and sends nothing", async () => {
  await save("spaces/AAAAdev01", "dev-backend");
  await save("spaces/AAAAdev02", "dev-frontend");
  const r = await send({ to: "dev" });
  assert.equal(r.isError, true);
  assert.match(text(r), /space:dev-backend, space:dev-frontend/);
  assert.equal(stub.calls.length, 0);
});

test("`to` naming a saved webhook posts as the bot", async () => {
  const r = await send({ to: "alerts" });
  assert.equal((r.structuredContent as { via: string }).via, "webhook");
  assert.equal(new URL(stub.calls[0].url).searchParams.get("token"), "T");
});

test('as="bot" finds the webhook for a saved space; as="me" sends a webhook target via OAuth', async () => {
  await save("spaces/AAAAbotspace", "ops");
  const bot = await send({ to: "ops", as: "bot" });
  assert.equal((bot.structuredContent as { via: string }).via, "webhook");
  assert.match(stub.calls[0].url, /key=K&token=T/);

  stub.calls = [];
  const me = await send({ to: "bot-alerts", as: "me" });
  assert.equal((me.structuredContent as { via: string }).via, "oauth");
  assert.equal(stub.calls[0].url, "https://chat.googleapis.com/v1/spaces/AAAAbotspace/messages");
  assert.equal((stub.calls[0].init.headers as Record<string, string>).Authorization, "Bearer at");
});

test('as="bot" without a matching webhook, or to a person, fails without sending', async () => {
  await save("spaces/AAAAnohook", "nohook");
  const noHook = await send({ to: "nohook", as: "bot" });
  assert.match(text(noHook), /No saved webhook posts to spaces\/AAAAnohook/);
  const dm = await send({ user_email: "c@example.com", as: "bot" });
  assert.match(text(dm), /cannot send direct messages/);
  assert.equal(stub.calls.length, 0);
});

test("unknown `to` explains how to save it", async () => {
  const r = await send({ to: "zz" });
  assert.match(text(r), /gchat_save/);
  assert.equal(stub.calls.length, 0);
});

test("saved names also work for list_messages space and search sender", async () => {
  await save("spaces/AAAAread1", "reading");
  await save("d@example.com", "dung");
  stub.respond = () => json({ messages: [], results: [] });
  await client.callTool({ name: "gchat_list_messages", arguments: { space: "reading" } });
  await client.callTool({ name: "gchat_search_messages", arguments: { sender: "dung" } });
  assert.match(stub.calls[0].url, /\/v1\/spaces\/AAAAread1\/messages\?/);
  assert.equal(JSON.parse(String(stub.calls[1].init.body)).filter, 'sender.name = "users/d@example.com"');
});
