// gchat_login: opens the Google login page and waits for the user to finish it.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { waitUpTo } from "../loopback-browser-session.js";
import { activeLogin, startBrowserLogin } from "../oauth-browser-login.js";
import { hasUsableLogin } from "../oauth-token-store.js";
import { runTool } from "../tool-results.js";

const LoginOutput = z.object({
  status: z.enum(["already_logged_in", "logged_in", "pending"]),
  auth_url: z.string().optional()
});

export function registerLoginTool(server: McpServer): void {
  server.registerTool(
    "gchat_login",
    {
      title: "Log in to Google Chat",
      description:
        "Log the user in to Google (OAuth) for gchat_list_spaces, gchat_list_messages and sending to space/user_email. " +
        "Opens the Google consent page in the user's browser and waits up to wait_seconds for them to finish. " +
        "Returns already_logged_in, logged_in, or pending (with auth_url to show the user; call again to keep waiting). " +
        "Use force=true to log in again, e.g. after a 401 or missing-scope error. Webhooks need no login.",
      inputSchema: z
        .object({
          force: z.boolean().default(false).describe("Start a new login even if a saved login exists"),
          wait_seconds: z.number().int().min(0).max(240).default(120).describe("How long to wait for the user")
        })
        .strict(),
      outputSchema: LoginOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    ({ force, wait_seconds }) =>
      runTool(async (): Promise<z.infer<typeof LoginOutput>> => {
        // A login already in progress (e.g. started after a revoked token) is always awaited.
        const inProgress = activeLogin();
        if (!force && !inProgress && hasUsableLogin()) return { status: "already_logged_in" };
        const login = await (inProgress ?? startBrowserLogin());
        const finished = await waitUpTo(login.done.then(() => true), wait_seconds * 1000);
        return finished ? { status: "logged_in" } : { status: "pending", auth_url: login.authUrl };
      })
  );
}
