import Fastify, { type FastifyInstance } from "fastify";
import type { SessionsEvent } from "../../shared/protocol.js";
import type { Config } from "./config.js";
import { Debug } from "./debug.js";
import { registerHook } from "./hook-handler.js";
import { QuotaStore } from "./quota.js";
import { Scanner } from "./scanner.js";
import { registerSecurity } from "./security.js";
import { loadStatic, registerStatic } from "./static.js";
import { Store } from "./store.js";
import { registerStatusline } from "./statusline.js";
import { StreamHub } from "./stream.js";
import { exportFileName, exportSessionText } from "./export.js";

export interface AppDeps {
  clock?: () => number;
}

export interface BuiltApp {
  app: FastifyInstance;
  store: Store;
  scanner: Scanner;
  debug: Debug;
  hub: StreamHub;
  quota: QuotaStore;
  close(): Promise<void>;
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<BuiltApp> {
  const clock = deps.clock ?? Date.now;
  const debug = new Debug();
  const store = new Store(config, debug, clock);
  const scanner = new Scanner(config, store, debug);
  const quota = new QuotaStore(clock);
  const hub = new StreamHub(config, store, scanner, debug, clock, quota);
  const app = Fastify({ logger: false, bodyLimit: 1048576, trustProxy: false, routerOptions: { maxParamLength: 300 } });

  registerSecurity(app, config);

  app.setErrorHandler((error, request, reply) => {
    const path = request.url.split("?")[0];
    if (path === "/hook") {
      const status = (error as { statusCode?: number }).statusCode;
      debug.hookReject(status === 413 ? "size" : "error");
      return reply.code(200).send();
    }
    const status = (error as { statusCode?: number }).statusCode;
    debug.error("http");
    return reply.code(typeof status === "number" && status >= 400 && status < 600 ? status : 500).send({ error: "error" });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/sessions", async () => {
    const ev: SessionsEvent = { source: scanner.getSource(), sessions: store.listSessions() };
    const last = store.lastEventAt;
    if (last !== undefined) ev.lastEventAt = last;
    return ev;
  });

  app.get<{ Params: { projectDir: string; sessionId: string } }>(
    "/api/session/:projectDir/:sessionId",
    async (request, reply) => {
      const detail = store.getDetail(`${request.params.projectDir}/${request.params.sessionId}`);
      if (!detail) return reply.code(404).send({ error: "not found" });
      return detail;
    }
  );

  app.get<{ Params: { projectDir: string; sessionId: string } }>(
    "/api/export/:projectDir/:sessionId",
    async (request, reply) => {
      const detail = store.getDetail(`${request.params.projectDir}/${request.params.sessionId}`);
      if (!detail) return reply.code(404).send({ error: "not found" });
      return reply
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${exportFileName(detail)}"`)
        .header("Cache-Control", "no-store")
        .send(exportSessionText(detail));
    }
  );

  app.get("/api/stream", (request, reply) => {
    hub.handle(request, reply);
  });

  app.get("/api/debug", async () =>
    debug.snapshot({
      sessions: store.sessionCount,
      agentsByStatus: store.agentCounts(),
      backgroundTasks: store.taskCounts(),
      source: (() => {
        const s = scanner.getSource();
        return s.code ? { ok: s.ok, code: s.code } : { ok: s.ok };
      })()
    })
  );

  registerHook(app, store, scanner, debug);
  registerStatusline(app, quota, debug);
  registerStatic(app, await loadStatic(config.staticDir));

  return {
    app,
    store,
    scanner,
    debug,
    hub,
    quota,
    async close() {
      await scanner.stop();
      hub.close();
      await app.close();
    }
  };
}
