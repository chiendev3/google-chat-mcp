#!/usr/bin/env node
// `gchat-add-webhook`              → opens a browser form to paste name + URL (URL stays out of shell history)
// `gchat-add-webhook <name> <url>` → saves directly
import { ConfigError, WEBHOOKS_FILE, saveWebhook } from "./config-paths-and-webhooks.js";
import { startAddWebhookForm } from "./add-webhook-browser-form.js";

async function main(): Promise<void> {
  const [name, url] = process.argv.slice(2);
  if (name && url) {
    const replaced = saveWebhook(name, url);
    console.log(`${replaced ? "Updated" : "Added"} webhook "${name}" in ${WEBHOOKS_FILE}`);
    return;
  }
  const form = await startAddWebhookForm();
  console.log("Opened the add-webhook form in your browser. If it did not open, visit:");
  console.log(form.formUrl);
  const saved = await form.done;
  console.log(`Saved webhook "${saved}" in ${WEBHOOKS_FILE}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError || error instanceof Error ? error.message : error);
  process.exit(1);
});
