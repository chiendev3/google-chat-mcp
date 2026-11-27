// Regression tests for review findings: wrong-recipient fuzzy picks, names parsed as space IDs,
// concurrent/hostile login traffic, revoked refresh tokens, and sparse webhook responses.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { ALL_SCOPES, connectClient, disconnectClient, home, json, realFetch, stub, text, writeToken } from "./test-harness.js";

let client: Client;
before(async () => { client = await connectClient(); });
after(() => disconnectClient(client));

const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
const authUrlIn = (message: string) => new URL(/https:\/\/accounts\.google\.com\S+/.exec(message)![0].replace(/\)\.?$/, ""));

/** Finishes a pending browser login through its loopback redirect, with a stubbed token endpoint. */
async function completeLogin(authUrl: URL): Promise<void> {
  stub.respond = () => json({ access_token: "fresh", refresh_token: "rt2", expires_in: 3600, scope: ALL_SCOPES });
  const redirect = new URL(authUrl.searchParams.get("redirect_uri")!);
  redirect.search = new URLSearchParams({ code: "c1", state: authUrl.searchParams.get("state")! }).toString();
  assert.equal((await realFetch(redirect)).status, 200);
}

beforeEach(() => {
  writeToken();
  for (const f of ["spaces.json", "people.json", "webhooks.json"]) rmSync(join(home, f), { force: true });
  stub.calls = [];
  stub.respond = () => json({});
});

test("a name that only appears inside another saved name is never auto-picked", async () => {
  writeFileSync(join(home, "people.json"), JSON.stringify({ tuan: "tuan@example.com" }));
  const r = await call("gchat_send_message", { to: "an", text: "hi" });
  assert.equal(r.isError, true);
  assert.match(text(r), /possible matches: person:tuan/);
  assert.equal(stub.calls.length, 0, "nothing may be sent to a guessed recipient");
});

test("plain names are not treated as space IDs", async () => {
  const send = await call("gchat_send_message", { to: "Hoang", text: "hi" });
  assert.match(text(send), /No saved target matches "Hoang".*gchat_save/);
  const save = await call("gchat_save", { target: "nguyen" });
  assert.match(text(save), /Not a Google Chat space link/);
  assert.equal(stub.calls.length, 0);
});

test("a webhook reply without a message body still reports success (no duplicate on retry)", async () => {
  writeFileSync(join(home, "webhooks.json"), JSON.stringify({ ops: "https://chat.googleapis.com/v1/spaces/AAAAopsxyz/messages?key=K&token=T" }));
  const r = await call("gchat_send_message", { to: "ops", text: "deployed" });
  assert.equal(r.isError, undefined, text(r));
  assert.deepEqual(r.structuredContent, { message_name: "", space: "spaces/AAAAopsxyz", via: "webhook" });
});

test("concurrent calls share one login; stray redirects do not cancel it", async () => {
  rmSync(join(home, "token.json"));
  const [a, b] = await Promise.all([call("gchat_list_spaces"), call("gchat_list_spaces")]);
  const urlA = authUrlIn(text(a));
  assert.equal(urlA.toString(), authUrlIn(text(b)).toString(), "both calls must point at the same login");

  const redirect = new URL(urlA.searchParams.get("redirect_uri")!);
  redirect.search = "state=wrong&error=access_denied";
  assert.equal((await realFetch(redirect)).status, 404);

  const waiting = call("gchat_login", { wait_seconds: 10 });
  await completeLogin(urlA);
  assert.deepEqual((await waiting).structuredContent, { status: "logged_in" });
});

test("a revoked refresh token clears the saved login and gchat_login waits for the new one", async () => {
  writeToken({ expiry_date: 0 });
  stub.respond = () => json({ error: "invalid_grant" }, 400);
  const r = await call("gchat_list_spaces");
  assert.match(text(r), /revoked or expired.*Opened the Google login page/);
  assert.equal(existsSync(join(home, "token.json")), false);
  const saved = await call("gchat_list_saved");
  assert.equal((saved.structuredContent as { oauth_logged_in: boolean }).oauth_logged_in, false);

  const pending = await call("gchat_login", { wait_seconds: 0 });
  assert.equal((pending.structuredContent as { status: string }).status, "pending");
  await completeLogin(authUrlIn(text(r)));
  assert.deepEqual((await call("gchat_login", { wait_seconds: 5 })).structuredContent, { status: "already_logged_in" });
});
