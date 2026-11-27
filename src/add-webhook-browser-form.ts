// Local browser form for adding a webhook, so the secret URL never passes through the chat or
// a terminal history. Served on 127.0.0.1 under a random path token (other sites cannot post to it);
// closes after one successful save or a timeout.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ConfigError, WEBHOOKS_FILE, saveWebhook } from "./config-paths-and-webhooks.js";
import { openBrowser } from "./oauth-browser-login.js";

const FORM_TIMEOUT_MS = 10 * 60_000;
const MAX_BODY_BYTES = 16_384;

export interface PendingWebhookForm {
  formUrl: string;
  /** Resolves with the saved webhook name; rejects on timeout. */
  done: Promise<string>;
}

let pending: PendingWebhookForm | undefined;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(body: string): string {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Thêm Google Chat webhook</title><style>
body{font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px;color:#1f1f1f;background:#fff}
label{display:block;margin:16px 0 6px;font-weight:600}input{width:100%;box-sizing:border-box;padding:10px;font-size:15px;border:1px solid #bbb;border-radius:8px}
button{margin-top:20px;padding:10px 20px;font-size:15px;border:0;border-radius:8px;background:#0b57d0;color:#fff;cursor:pointer}
.err{color:#b3261e}.ok{color:#146c2e}small{color:#555}</style></head><body>${body}</body></html>`;
}

function formHtml(error = "", name = ""): string {
  return page(`<h2>Thêm Google Chat webhook</h2>
<p><small>Trong space Google Chat: Apps &amp; integrations → Webhooks → Add webhook, rồi copy URL.</small></p>
${error ? `<p class="err">${escapeHtml(error)}</p>` : ""}
<form method="post">
<label for="name">Tên gợi nhớ (vd: team-dev)</label><input id="name" name="name" required maxlength="100" value="${escapeHtml(name)}" autofocus>
<label for="url">Webhook URL</label><input id="url" name="url" type="password" required placeholder="https://chat.googleapis.com/v1/spaces/...">
<button type="submit">Lưu webhook</button></form>`);
}

/** Opens (or reuses) the add-webhook form in the browser. */
export async function startAddWebhookForm(options: { openBrowser?: boolean } = {}): Promise<PendingWebhookForm> {
  if (pending) return pending;
  const secretPath = `/${randomBytes(16).toString("hex")}`;
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const formUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${secretPath}`;

  const done = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Add-webhook form timed out after 10 minutes.")), FORM_TIMEOUT_MS);
    server.on("request", (req, res) => {
      const send = (status: number, html: string) =>
        res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(html);
      if (new URL(req.url ?? "/", formUrl).pathname !== secretPath) return void res.writeHead(404).end();
      if (req.method === "GET") return void send(200, formHtml());
      if (req.method !== "POST") return void res.writeHead(405).end();

      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
        if (body.length > MAX_BODY_BYTES) req.destroy();
      });
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const name = (form.get("name") ?? "").trim();
        try {
          const replaced = saveWebhook(name, (form.get("url") ?? "").trim());
          send(200, page(`<h2 class="ok">Đã ${replaced ? "cập nhật" : "thêm"} webhook "${escapeHtml(name)}"</h2>
<p>Lưu tại <code>${escapeHtml(WEBHOOKS_FILE)}</code>. Có thể đóng tab này.</p>`));
          clearTimeout(timer);
          resolve(name);
        } catch (error) {
          send(400, formHtml(error instanceof ConfigError ? error.message : "Không lưu được webhook.", name));
        }
      });
    });
  }).finally(() => {
    server.close();
    pending = undefined;
  });
  done.catch((error: unknown) => console.error(error)); // avoid unhandled rejection when nobody awaits

  pending = { formUrl, done };
  if (options.openBrowser !== false) openBrowser(formUrl);
  return pending;
}
