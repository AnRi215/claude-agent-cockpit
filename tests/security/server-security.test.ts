import http from "node:http";
import net from "node:net";
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type BuiltApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";
import { makeTmp, masterPath, promptLine, writeLines } from "../integration/helpers.js";

process.env["COCKPIT_LOG"] = "silent";

let root: string;
let built: BuiltApp;
let port: number;
let devPort: number;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

interface Res {
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}

function request(method: string, path: string, headers: Record<string, string | undefined>, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) if (v !== undefined) h[k] = v;
    if (body !== undefined) h["content-length"] = String(Buffer.byteLength(body));
    const req = http.request({ host: "127.0.0.1", port, path, method, headers: h }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
      if (res.headers["content-type"]?.startsWith("text/event-stream")) {
        resolve({ status: res.statusCode ?? 0, body: "", headers: res.headers });
        req.destroy();
      }
    });
    req.on("error", (e) => {
      if (!req.destroyed) reject(e);
    });
    req.end(body);
  });
}

const goodHost = (): string => `127.0.0.1:${port}`;
const hookJson = JSON.stringify({ hook_event_name: "Stop", session_id: "S1", transcript_path: "/h/proj/S1.jsonl" });

beforeAll(async () => {
  root = await makeTmp();
  await writeLines(masterPath(root, "proj", "S1"), [promptLine("x")]);
  port = await freePort();
  devPort = await freePort();
  built = await buildApp(
    loadConfig({
      COCKPIT_DATA_DIR: root,
      COCKPIT_LISTEN_PORT: String(port),
      COCKPIT_PORT: String(port),
      COCKPIT_STATIC_DIR: root + "/none",
      COCKPIT_DEV_ORIGINS: `http://localhost:${devPort}`
    })
  );
  await built.app.listen({ host: "127.0.0.1", port });
});

afterAll(async () => {
  await built.close();
  await rm(root, { recursive: true, force: true });
});

describe("Host check", () => {
  it("accepts 127.0.0.1 and localhost with the right port", async () => {
    expect((await request("GET", "/api/health", { host: goodHost() })).status).toBe(200);
    expect((await request("GET", "/api/health", { host: `localhost:${port}` })).status).toBe(200);
  });

  it("rejects everything else with an empty 403", async () => {
    const hosts: Array<string | undefined> = [
      "evil.com:4790",
      "evil.com",
      "127.0.0.1",
      `127.0.0.1:${port + 1}`,
      `evil.com:${port}`,
      `127.0.0.1.evil.com:${port}`,
      `localhost.evil.com:${port}`,
      `[::1]:${port}`,
      "0.0.0.0:" + port
    ];
    for (const host of hosts) {
      const res = await request("GET", "/api/health", { host });
      expect(res.status, String(host)).toBe(403);
      expect(res.body, String(host)).toBe("");
    }
  });

  it("rejects on all routes including hook, stream and static", async () => {
    for (const [m, p] of [["GET", "/"], ["GET", "/api/sessions"], ["GET", "/api/debug"], ["GET", "/api/stream"], ["POST", "/hook"]] as const) {
      const res = await request(m, p, { host: "evil.com:4790" }, m === "POST" ? hookJson : undefined);
      expect(res.status, p).toBe(403);
    }
  });
});

describe("Origin check", () => {
  it("rejects foreign origins on stream and hook", async () => {
    for (const origin of ["http://evil.com", `http://evil.com:${port}`, "null", `https://127.0.0.1:${port}`, "http://127.0.0.1:1"]) {
      const s = await request("GET", "/api/stream", { host: goodHost(), origin });
      expect(s.status, origin).toBe(403);
      expect(s.body).toBe("");
      const h = await request("POST", "/hook", { host: goodHost(), origin, "content-type": "application/json" }, hookJson);
      expect(h.status, origin).toBe(403);
      expect(h.body).toBe("");
    }
  });

  it("cannot be bypassed with encoded or doubled paths", async () => {
    const origin = "http://evil.com";
    for (const path of ["/%68ook?src=cockpit", "/%68%6F%6F%6B", "/HOOK", "//hook", "/hook/"]) {
      const h = await request("POST", path, { host: goodHost(), origin, "content-type": "application/json" }, hookJson);
      expect(h.status === 403 || h.status === 404, path).toBe(true);
    }
    for (const path of ["/api/%73tream", "/api/%73%74%72%65%61%6d?session=x", "/API/STREAM", "/api//stream"]) {
      const s = await request("GET", path, { host: goodHost(), origin });
      expect(s.status === 403 || s.status === 404, path).toBe(true);
    }
  });

  it("ignores hook bodies that are not declared as JSON", async () => {
    const before = await request("GET", "/api/debug", { host: goodHost() });
    const h = await request("POST", "/hook", { host: goodHost(), "content-type": "text/plain" }, hookJson);
    expect(h.status).toBe(200);
    expect(h.body).toBe("");
    const after = await request("GET", "/api/debug", { host: goodHost() });
    const count = (b: string) => (JSON.parse(b) as { hookRejected: Record<string, number> }).hookRejected["content-type"] ?? 0;
    expect(count(after.body)).toBe(count(before.body) + 1);
  });

  it("accepts the own origins, dev origins and requests without origin", async () => {
    for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://localhost:${devPort}`]) {
      const s = await request("GET", "/api/stream", { host: goodHost(), origin });
      expect(s.status, origin).toBe(200);
      const h = await request("POST", "/hook", { host: goodHost(), origin, "content-type": "application/json" }, hookJson);
      expect(h.status, origin).toBe(200);
    }
    const s = await request("GET", "/api/stream", { host: goodHost() });
    expect(s.status).toBe(200);
    const h = await request("POST", "/hook", { host: goodHost(), "content-type": "application/json" }, hookJson);
    expect(h.status).toBe(200);
  });
});

describe("response headers", () => {
  const paths: Array<[string, string]> = [
    ["GET", "/api/health"],
    ["GET", "/api/sessions"],
    ["GET", "/api/debug"],
    ["GET", "/"],
    ["GET", "/nope.js"],
    ["GET", "/api/session/x/y"],
    ["POST", "/hook"],
    ["GET", "/api/stream"]
  ];

  it("sets security headers on every response and never CORS headers", async () => {
    for (const [m, p] of paths) {
      const res = await request(m, p, { host: goodHost(), origin: `http://127.0.0.1:${port}`, "content-type": "application/json" }, m === "POST" ? hookJson : undefined);
      const label = `${m} ${p}`;
      expect(res.headers["x-content-type-options"], label).toBe("nosniff");
      expect(res.headers["referrer-policy"], label).toBe("no-referrer");
      expect(res.headers["x-frame-options"], label).toBe("DENY");
      expect(res.headers["cross-origin-opener-policy"], label).toBe("same-origin");
      expect(res.headers["cross-origin-resource-policy"], label).toBe("same-origin");
      expect(res.headers["content-security-policy"], label).toBeTruthy();
      for (const k of Object.keys(res.headers)) expect(k.startsWith("access-control-"), `${label} ${k}`).toBe(false);
    }
  });

  it("has the exact CSP without unsafe-inline or unsafe-eval", async () => {
    const res = await request("GET", "/api/health", { host: goodHost() });
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; manifest-src 'self'"
    );
    const scriptSrc = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith("script-src"))!;
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toContain("unsafe-eval");
  });

  it("puts security headers on 403 responses too, without CORS", async () => {
    const res = await request("GET", "/api/health", { host: "evil.com:1", origin: "http://evil.com" });
    expect(res.status).toBe(403);
    expect(res.headers["content-security-policy"]).toBeTruthy();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers preflight requests without CORS approval", async () => {
    const res = await request("OPTIONS", "/hook", {
      host: goodHost(),
      origin: "http://evil.com",
      "access-control-request-method": "POST"
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-methods"]).toBeUndefined();
  });

  it("does not allow path traversal on static files", async () => {
    for (const p of ["/../package.json", "/%2e%2e/package.json", "/..%2f..%2fetc/passwd", "/a/..\\b"]) {
      const res = await request("GET", p, { host: goodHost() });
      expect([400, 404, 200], p).toContain(res.status);
      expect(res.body, p).not.toContain("\"name\": \"agent-cockpit\"");
      expect(res.body, p).not.toContain("root:");
    }
  });
});

describe("statusline endpoint", () => {
  const quotaJson = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 } } });
  const json = { "content-type": "application/json" };

  it("accepts a plain local request without Origin", async () => {
    const res = await request("POST", "/statusline?src=cockpit", { host: goodHost(), ...json }, quotaJson);
    expect(res.status).toBe(200);
    expect(res.body).toBe("Cockpit · 5h 12 %\n");
    expect(res.headers["content-security-policy"]).toBeTruthy();
    for (const k of Object.keys(res.headers)) expect(k.startsWith("access-control-"), k).toBe(false);
  });

  it("rejects foreign hosts", async () => {
    for (const host of ["evil.com:4790", `evil.com:${port}`, `127.0.0.1:${port + 1}`, `localhost.evil.com:${port}`]) {
      const res = await request("POST", "/statusline", { host, ...json }, quotaJson);
      expect(res.status, host).toBe(403);
      expect(res.body).toBe("");
    }
  });

  it("rejects every browser request, even from the own origin", async () => {
    for (const origin of ["http://evil.com", "null", `http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://localhost:${devPort}`]) {
      const res = await request("POST", "/statusline", { host: goodHost(), origin, ...json }, quotaJson);
      expect(res.status, origin).toBe(403);
      expect(res.body).toBe("");
    }
    for (const [k, v] of [["sec-fetch-mode", "no-cors"], ["sec-fetch-site", "same-origin"]] as const) {
      const res = await request("POST", "/statusline", { host: goodHost(), [k]: v, ...json }, quotaJson);
      expect(res.status, k).toBe(403);
    }
  });

  it("cannot be bypassed with encoded or doubled paths", async () => {
    for (const path of ["/%73tatusline?src=cockpit", "/STATUSLINE", "//statusline", "/statusline/"]) {
      const res = await request("POST", path, { host: goodHost(), origin: "http://evil.com", ...json }, quotaJson);
      expect(res.status === 403 || res.status === 404, path).toBe(true);
      expect(res.body, path).not.toContain("Cockpit");
    }
  });

  it("answers preflight requests without CORS approval", async () => {
    const res = await request("OPTIONS", "/statusline", { host: goodHost(), origin: "http://evil.com", "access-control-request-method": "POST" });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-methods"]).toBeUndefined();
  });

  it("refuses bodies that are not declared as JSON and oversized bodies", async () => {
    expect((await request("POST", "/statusline", { host: goodHost(), "content-type": "text/plain" }, quotaJson)).status).toBe(415);
    expect((await request("POST", "/statusline", { host: goodHost(), "content-type": "application/x-www-form-urlencoded" }, "a=1")).status).toBe(415);
    const big = JSON.stringify({ pad: "x".repeat(200 * 1024) });
    const res = await request("POST", "/statusline", { host: goodHost(), ...json }, big);
    expect(res.status).toBe(413);
    expect(res.body).toBe("");
  });
});
