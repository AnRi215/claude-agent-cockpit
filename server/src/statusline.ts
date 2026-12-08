import type { FastifyInstance } from "fastify";
import { STATUSLINE_PATH } from "../../shared/protocol.js";
import type { Debug } from "./debug.js";
import { OVERSIZE, drainParser } from "./hook-handler.js";
import { parseStatusline, statuslineText, type QuotaStore } from "./quota.js";

export const STATUSLINE_BODY_LIMIT = 64 * 1024;

export function registerStatusline(app: FastifyInstance, quota: QuotaStore, debug: Debug): void {
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", drainParser(STATUSLINE_BODY_LIMIT));

    scope.post(STATUSLINE_PATH, async (request, reply) => {
      const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
      if (!contentType.startsWith("application/json")) {
        debug.statuslineReject("content-type");
        return reply.code(415).send();
      }
      if (request.body === OVERSIZE) {
        debug.statuslineReject("size");
        return reply.code(413).send();
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(typeof request.body === "string" ? request.body : "");
      } catch {
        debug.statuslineReject("json");
        return reply.code(400).send();
      }
      const input = parseStatusline(parsed);
      if (!input) {
        debug.statuslineReject("shape");
        return reply.code(400).send();
      }
      debug.statusline(input.hasRateLimits);
      quota.update(input);
      return reply
        .code(200)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .send(`${statuslineText(input)}\n`);
    });
  });
}
