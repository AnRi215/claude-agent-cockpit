import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { request } from "node:http";
import { buildApp, type BuiltApp } from "../../server/src/app.js";
import { loadConfig } from "../../server/src/config.js";
import { agentPath, makeTmp, masterPath, promptLine, textLine, toolUseLine, writeLines, writeMeta, metaPath } from "./helpers.js";

let root = "";
let port = 0;
let built: BuiltApp | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const p = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

function get(path: string, host = `127.0.0.1:${port}`): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeEach(async () => {
  root = await makeTmp();
  port = await freePort();
  const config = loadConfig({
    COCKPIT_DATA_DIR: root,
    COCKPIT_LISTEN_HOST: "127.0.0.1",
    COCKPIT_LISTEN_PORT: String(port),
    COCKPIT_PORT: String(port),
    COCKPIT_LOG: "silent",
    COCKPIT_STATIC_DIR: root + "/no-static"
  });
  built = await buildApp(config);
  await built.app.listen({ host: "127.0.0.1", port });
});

afterEach(async () => {
  await built?.close();
  await rm(root, { recursive: true, force: true });
});

describe("session export", () => {
  it("returns the session as a plain text attachment with master and agents", async () => {
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("Bitte prüfen <b>fett</b>"), textLine("Master denkt nach")]);
    await writeMeta(metaPath(root, "proj", "S1", "a1"), { agentType: "Explore", description: "Lager prüfen", spawnDepth: 1 });
    await writeLines(agentPath(root, "proj", "S1", "a1"), [toolUseLine("t1", "Read", { file_path: "/work/alpha/src/app.ts" }), textLine("Agent fertig")]);
    await built!.scanner.scanOnce();
    const res = await get("/api/export/proj/S1");
    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toMatch(/^text\/plain/);
    expect(String(res.headers["content-disposition"])).toMatch(/^attachment; filename="cockpit-[A-Za-z0-9._-]+\.txt"$/);
    expect(res.body).toContain("## Master");
    expect(res.body).toContain("Bitte prüfen <b>fett</b>");
    expect(res.body).toContain("## Agent: Lager prüfen");
    expect(res.body).toContain("[Read]");
    expect(res.body).toContain("Agent fertig");
  });

  it("exports and serves sessions whose encoded project directory is longer than 100 characters", async () => {
    const projectDir = "-Users-someone-Library-Mobile-Documents-com-apple-CloudDocs-Projects-clients-acme-corp-platform-services-backend";
    expect(projectDir.length).toBeGreaterThan(100);
    await writeLines(masterPath(root, projectDir, "S1"), [promptLine("hello")]);
    await built!.scanner.scanOnce();
    expect((await get(`/api/export/${projectDir}/S1`)).status).toBe(200);
    expect((await get(`/api/session/${projectDir}/S1`)).status).toBe(200);
  });

  it("does not fail on a line with an out-of-range numeric timestamp", async () => {
    await writeLines(masterPath(root, "proj", "S1"), [promptLine("hello"), JSON.stringify({ type: "assistant", timestamp: 1e20, message: { content: [{ type: "text", text: "odd" }] } })]);
    await built!.scanner.scanOnce();
    const res = await get("/api/export/proj/S1");
    expect(res.status).toBe(200);
    expect(res.body).toContain("odd");
  });

  it("404 for unknown sessions and 403 for foreign hosts", async () => {
    expect((await get("/api/export/proj/none")).status).toBe(404);
    expect((await get("/api/export/proj/S1", "evil.example")).status).toBe(403);
  });
});
