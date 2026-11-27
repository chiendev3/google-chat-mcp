// Shared test setup: a temp config home, a stubbed fetch, and an MCP client connected in-process.
// Importing this module sets GCHAT_MCP_HOME before any server module loads (they are imported
// dynamically in connectClient), so it must not statically import project modules.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

export const home = mkdtempSync(join(tmpdir(), "gchat-mcp-test-"));
process.env.GCHAT_MCP_HOME = home;
process.env.GCHAT_NO_BROWSER = "1";

export const ALL_SCOPES = ["chat.messages.create", "chat.spaces.readonly", "chat.messages.readonly"]
  .map((s) => `https://www.googleapis.com/auth/${s}`)
  .join(" ");

export const writeToken = (extra: Record<string, unknown> = {}) =>
  writeFileSync(
    join(home, "token.json"),
    JSON.stringify({ refresh_token: "rt", access_token: "at", expiry_date: Date.now() + 3_600_000, scope: ALL_SCOPES, ...extra })
  );
writeFileSync(join(home, "oauth-client.json"), JSON.stringify({ installed: { client_id: "cid", client_secret: "cs" } }));
writeToken();

export interface Call { url: string; init: RequestInit }
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
export const text = (r: ToolResult) => (r.content as { text: string }[])[0].text;

/** Recorded Google calls and the stubbed responder; tests reset both in beforeEach. */
export const stub = { calls: [] as Call[], respond: (_url: string): Response => json({}) };

export const realFetch = globalThis.fetch;

/** Stubs fetch (local 127.0.0.1 traffic stays real, for the login/form servers) and connects a client. */
export async function connectClient(): Promise<Client> {
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
    stub.calls.push({ url, init });
    return stub.respond(url);
  }) as typeof fetch;
  const { buildGoogleChatServer } = await import("../build-google-chat-server.js");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await buildGoogleChatServer().connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

export async function disconnectClient(client: Client): Promise<void> {
  globalThis.fetch = realFetch;
  await client.close();
}
