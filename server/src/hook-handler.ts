import type { FastifyInstance } from "fastify";
import type { Debug } from "./debug.js";
import { parseHookPayload } from "./transcript-adapter.js";
import type { Scanner } from "./scanner.js";
import type { Store } from "./store.js";

export const HOOK_BODY_LIMIT = 1024 * 1024;
export const OVERSIZE = Symbol("oversize");

type ParserDone = (err: Error | null, value?: unknown) => void;

export function drainParser(limit: number): (req: unknown, payload: NodeJS.ReadableStream, done: ParserDone) => void {
  return (_req, payload, done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let oversize = false;
    payload.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        oversize = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    payload.on("end", () => {
      done(null, oversize ? OVERSIZE : Buffer.concat(chunks).toString("utf8"));
    });
    payload.on("error", () => {
      done(null, OVERSIZE);
    });
  };
}

export function registerHook(app: FastifyInstance, store: Store, scanner: Scanner, debug: Debug): void {
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", drainParser(HOOK_BODY_LIMIT));

    scope.post("/hook", async (request, reply) => {
      try {
        const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
        if (!contentType.startsWith("application/json")) {
          debug.hookReject("content-type");
          return reply.code(200).send();
        }
        if (request.body === OVERSIZE) {
          debug.hookReject("size");
          return reply.code(200).send();
        }
        const raw = typeof request.body === "string" ? request.body : "";
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          debug.hookReject("json");
          return reply.code(200).send();
        }
        const payload = parseHookPayload(parsed);
        if (!payload) {
          debug.hookReject("shape");
          return reply.code(200).send();
        }
        debug.hook(payload.event);
        store.applyHook(payload);
        scanner.scanNow(payload.sessionKey).catch(() => {
          debug.error("scan");
        });
      } catch {
        debug.error("hook");
      }
      return reply.code(200).send();
    });
  });
}
