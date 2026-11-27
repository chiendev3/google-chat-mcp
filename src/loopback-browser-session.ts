// A short-lived HTTP server on 127.0.0.1 that a browser page talks to (OAuth redirect, local form).
// The session settles once, then closes its server and timer. Never writes to stdout, because the
// MCP stdio server shares this module (stdout carries protocol messages only).
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ConfigError } from "./config-paths-and-webhooks.js";

export interface LoopbackSession<T> {
  /** http://127.0.0.1:<port> */
  origin: string;
  /** Resolves with the request handler's result; rejects on handler failure or timeout. */
  done: Promise<T>;
}

export interface Settle<T> {
  resolve(value: T): void;
  reject(error: unknown): void;
}

/** Opens a URL in the default browser. GCHAT_NO_BROWSER=1 disables it (headless use, tests). */
export function openBrowser(url: string): void {
  if (process.env.GCHAT_NO_BROWSER === "1") return;
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] :
    process.platform === "darwin" ? ["open", [url]] :
    ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

/**
 * Single-flight wrapper: concurrent callers share one session until it settles. The in-flight
 * promise is stored synchronously, so two parallel tool calls cannot open two browser tabs.
 */
export function singleSession<S extends { done: Promise<unknown> }>(create: () => Promise<S>) {
  let current: Promise<S> | undefined;
  return {
    start(): Promise<S> {
      if (current) return current;
      const started = create();
      current = started;
      const clear = () => { if (current === started) current = undefined; };
      started.then((session) => session.done.then(clear, clear), clear);
      return started;
    },
    /** The session in progress, if any. */
    active: (): Promise<S> | undefined => current
  };
}

export async function startLoopbackSession<T>(options: {
  timeoutMs: number;
  timeoutMessage: string;
  onRequest(req: IncomingMessage, res: ServerResponse, settle: Settle<T>): void;
}): Promise<LoopbackSession<T>> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const done = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ConfigError(options.timeoutMessage)), options.timeoutMs);
    const settle: Settle<T> = {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); }
    };
    server.on("request", (req, res) => options.onRequest(req, res, settle));
  }).finally(() => server.close());
  done.catch((error: unknown) => console.error(error)); // logged to stderr; avoids an unhandled rejection when nobody awaits

  return { origin, done };
}

/** Waits up to `ms` for a promise; returns undefined when it is still pending. */
export async function waitUpTo<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
