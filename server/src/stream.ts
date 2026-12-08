import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  BatchEvent,
  HelloEvent,
  ServerEventName,
  SessionsEvent,
  SnapshotEvent
} from "../../shared/protocol.js";
import { VERSION, type Config } from "./config.js";
import type { Debug } from "./debug.js";
import { QuotaStore } from "./quota.js";
import type { Scanner } from "./scanner.js";
import { SECURITY_HEADERS } from "./security.js";
import type { Store } from "./store.js";

const FLUSH_MS = 100;
const SESSIONS_MIN_MS = 1000;
const PING_MS = 15_000;
const TICK_MS = 1000;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const SESSION_PARAM = /^[A-Za-z0-9._-]{1,255}\/[A-Za-z0-9_-]{1,128}$/;

interface Client {
  raw: FastifyReply["raw"];
  nextId: number;
  explicit: boolean;
  sessionKey: string | null;
  snapshotSent: boolean;
  marks: Map<string, number>;
  sessionsDirty: boolean;
  sourceKey: string;
  lastSessionsAt: number;
  lastWriteAt: number;
  closed: boolean;
  quotaKey: string;
}

export class StreamHub {
  private readonly clients = new Set<Client>();
  private timer: NodeJS.Timeout | undefined;
  private lastTick = 0;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly scanner: Scanner,
    private readonly debug: Debug,
    private readonly clock: () => number = Date.now,
    private readonly quota: QuotaStore = new QuotaStore(clock)
  ) {}

  get clientCount(): number {
    return this.clients.size;
  }

  handle(request: FastifyRequest, reply: FastifyReply): void {
    const query = request.query as Record<string, unknown> | undefined;
    const param = typeof query?.["session"] === "string" ? (query["session"] as string) : undefined;
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...SECURITY_HEADERS
    });
    raw.socket?.setNoDelay(true);

    if (this.clients.size === 0) this.store.drain();

    const now = this.clock();
    const client: Client = {
      raw,
      nextId: 1,
      explicit: param !== undefined,
      sessionKey: null,
      snapshotSent: false,
      marks: new Map(),
      sessionsDirty: false,
      sourceKey: "",
      lastSessionsAt: now,
      lastWriteAt: now,
      closed: false,
      quotaKey: ""
    };
    if (param !== undefined) client.sessionKey = SESSION_PARAM.test(param) ? param : null;
    this.clients.add(client);
    this.debug.sseClients = this.clients.size;
    const onClose = (): void => this.remove(client);
    raw.on("close", onClose);
    raw.on("error", onClose);

    this.sendHello(client);
    this.sendSessions(client, now);
    this.trySnapshot(client);
    raw.write(": connected\n\n");
    this.ensureTimer();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const c of [...this.clients]) {
      c.closed = true;
      try {
        c.raw.end();
        c.raw.socket?.destroy();
      } catch {
        this.debug.error("sse-close");
      }
    }
    this.clients.clear();
    this.debug.sseClients = 0;
  }

  private remove(client: Client): void {
    if (client.closed && !this.clients.has(client)) return;
    client.closed = true;
    this.clients.delete(client);
    this.debug.sseClients = this.clients.size;
    if (this.clients.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  private write(client: Client, event: ServerEventName, data: unknown): void {
    if (client.closed) return;
    if (client.raw.writableLength > MAX_BUFFERED_BYTES) {
      this.debug.error("sse-slow-client");
      client.raw.destroy();
      this.remove(client);
      return;
    }
    const id = client.nextId++;
    client.raw.write(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    client.lastWriteAt = this.clock();
  }

  private sendHello(client: Client): void {
    const hello: HelloEvent = {
      serverTime: this.clock(),
      version: VERSION,
      maxLinesPerAgent: this.config.maxLinesAgent,
      thresholds: {
        runningMs: this.config.runningMs,
        waitingMs: this.config.pendingToolMs,
        unknownMs: this.config.unknownMs
      },
      quota: this.quota.current(this.clock())
    };
    client.quotaKey = JSON.stringify(hello.quota);
    this.write(client, "hello", hello);
  }

  private sendSessions(client: Client, now: number): void {
    const ev: SessionsEvent = {
      source: this.scanner.getSource(),
      sessions: this.store.listSessions()
    };
    const last = this.store.lastEventAt;
    if (last !== undefined) ev.lastEventAt = last;
    this.write(client, "sessions", ev);
    client.sessionsDirty = false;
    client.sourceKey = JSON.stringify(this.scanner.getSource());
    client.lastSessionsAt = now;
  }

  private trySnapshot(client: Client): boolean {
    let key = client.sessionKey;
    if (!client.explicit && key === null) key = this.store.pickDefaultSession();
    if (key === null || !this.store.hasSession(key)) {
      if (!client.snapshotSent && client.nextId <= 3) {
        const empty: SnapshotEvent = { sessionKey: client.explicit ? client.sessionKey : null, detail: null };
        this.write(client, "snapshot", empty);
        client.snapshotSent = false;
      }
      return false;
    }
    client.sessionKey = key;
    this.sendSnapshot(client, key);
    return true;
  }

  private sendSnapshot(client: Client, key: string): void {
    const detail = this.store.getDetail(key);
    client.marks = new Map();
    if (detail) {
      client.marks.set(detail.master.id, detail.master.lines.at(-1)?.seq ?? 0);
      for (const a of detail.agents) client.marks.set(a.id, a.lines.at(-1)?.seq ?? 0);
    }
    this.write(client, "snapshot", { sessionKey: key, detail } satisfies SnapshotEvent);
    client.snapshotSent = detail !== null;
  }

  private flush(): void {
    const now = this.clock();
    if (now - this.lastTick >= TICK_MS) {
      this.lastTick = now;
      this.store.tick(now);
    }
    const drained = this.store.drain();
    const byKey = new Map<string, BatchEvent>();
    for (const b of drained.batches) byKey.set(b.sessionKey, b);
    const resnap = new Set(drained.resnapshot);
    const sourceKey = JSON.stringify(this.scanner.getSource());
    const quota = this.quota.current(now);
    const quotaKey = JSON.stringify(quota);

    for (const client of [...this.clients]) {
      if (client.closed) continue;
      if (drained.sessionsChanged) client.sessionsDirty = true;
      if (client.sourceKey !== sourceKey) client.sessionsDirty = true;

      if (!client.snapshotSent) {
        if (client.sessionKey === null && !client.explicit) {
          const key = this.store.pickDefaultSession();
          if (key !== null) {
            client.sessionKey = key;
            this.sendSnapshot(client, key);
          }
        } else if (client.sessionKey !== null && this.store.hasSession(client.sessionKey)) {
          this.sendSnapshot(client, client.sessionKey);
        }
      } else if (client.sessionKey !== null) {
        const key = client.sessionKey;
        if (resnap.has(key)) {
          this.sendSnapshot(client, key);
        } else {
          const batch = byKey.get(key);
          if (batch) this.sendBatch(client, batch);
        }
      }

      if (client.sessionsDirty && now - client.lastSessionsAt >= SESSIONS_MIN_MS) this.sendSessions(client, now);
      if (client.quotaKey !== quotaKey) {
        client.quotaKey = quotaKey;
        this.write(client, "quota", quota);
      }
      if (!client.closed && now - client.lastWriteAt >= PING_MS) {
        client.raw.write(": ping\n\n");
        client.lastWriteAt = now;
      }
    }
  }

  private sendBatch(client: Client, batch: BatchEvent): void {
    if (batch.sessionRemoved) {
      this.write(client, "batch", batch);
      client.snapshotSent = false;
      client.marks = new Map();
      if (!client.explicit) client.sessionKey = null;
      return;
    }
    for (const id of batch.removedAgentIds) client.marks.delete(id);
    const lines = [];
    for (const l of batch.lines) {
      const mark = client.marks.get(l.agentId) ?? 0;
      const fresh = l.lines.filter((x) => x.seq > mark);
      const last = fresh.at(-1);
      if (last) {
        client.marks.set(l.agentId, last.seq);
        lines.push({ agentId: l.agentId, lines: fresh });
      }
    }
    const out: BatchEvent = { ...batch, lines };
    for (const a of batch.agents) if (!client.marks.has(a.id)) client.marks.set(a.id, 0);
    this.write(client, "batch", out);
  }
}
