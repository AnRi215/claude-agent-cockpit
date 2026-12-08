import fs from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import os from "node:os";
import path from "node:path";
import {
  CHAOS_TEXTS,
  PROJECTS,
  describeTask,
  encodeProjectDir,
  errorResult,
  hashSeed,
  hex,
  longBashCall,
  makeToolCall,
  mulberry32,
  narration,
  pick,
  promptText,
  randInt,
  randRange,
  summaryText,
  uuidV4
} from "./content.mjs";

export const SCENARIOS = ["single", "team", "workflow16", "workflow150", "chaos", "tasks"];

const clock = new AsyncLocalStorage();

function advanceTo(vt) {
  const st = clock.getStore();
  if (st && vt > st.vt) st.vt = vt;
}

const VERSION = "2.1.332";
const MODEL_MASTER = "claude-opus-5-5";
const MODEL_SONNET = "claude-sonnet-5-5";
const MODEL_HAIKU = "claude-haiku-5-5";
const PAUSE = [300, 4000];

function abortError() {
  return Object.assign(new Error("aborted"), { name: "AbortError" });
}

function sleepMs(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function isSafeCleanTarget(target, cwd = process.cwd()) {
  const resolved = path.resolve(cwd, target);
  const root = path.parse(resolved).root;
  const cwdResolved = path.resolve(cwd);
  const tmp = fs.realpathSync(os.tmpdir());
  if (resolved === root || resolved === cwdResolved || resolved === path.resolve(os.homedir())) return false;
  if (cwdResolved.startsWith(resolved + path.sep)) return false;
  if (resolved.startsWith(cwdResolved + path.sep)) return true;
  if (path.isAbsolute(target) && resolved.includes("sim-data")) return true;
  if (resolved.startsWith(os.tmpdir() + path.sep) || resolved.startsWith(tmp + path.sep)) return true;
  return false;
}

export function cleanTarget(target) {
  if (!isSafeCleanTarget(target)) throw new Error("refusing to clean target outside cwd, sim-data or tmpdir");
  fs.rmSync(path.resolve(target), { recursive: true, force: true });
}

function makeCtx(opts) {
  const seed = (opts.seed ?? Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const speed = opts.speed > 0 ? opts.speed : 1;
  const ctx = {
    target: path.resolve(opts.target),
    seed,
    speed,
    once: Boolean(opts.once),
    signal: opts.signal,
    log: opts.log ?? (() => {}),
    hook: {
      url: opts.hookUrl || null,
      drop: Math.min(1, Math.max(0, Number(opts.hookDrop) || 0)),
      delayMs: Math.max(0, Number(opts.hookDelayMs) || 0)
    },
    stats: { lines: 0, agentsStarted: 0, agentsFinished: 0, hooks: 0, hooksDropped: 0 },
    pending: new Set(),
    sessions: [],
    dirs: new Set(),
    tsFiles: new Set(),
    activeFiles: [],
    maxVt: 0
  };
  ctx.fork = (label) => mulberry32(hashSeed(`${seed}:${label}`));
  ctx.sleep = (ms) => {
    if (!ctx.once) return sleepMs(ms / speed, ctx.signal);
    const st = clock.getStore();
    if (st) st.vt += ms;
    return Promise.resolve();
  };
  ctx.sleepReal = (ms) => (ctx.once ? Promise.resolve() : sleepMs(ms, ctx.signal));
  return ctx;
}

async function ensureDir(ctx, dir) {
  if (ctx.dirs.has(dir)) return;
  await fs.promises.mkdir(dir, { recursive: true });
  ctx.dirs.add(dir);
}

async function writeText(ctx, file, text, rng, { terminate = true, whole = false } = {}) {
  await ensureDir(ctx, path.dirname(file));
  const buf = Buffer.from(text, "utf8");
  const newline = Buffer.from("\n");
  if (!terminate) {
    const cut = ctx.once ? Math.max(1, Math.floor(buf.length * 0.6)) : Math.max(1, Math.floor(buf.length * (0.3 + rng() * 0.5)));
    await fs.promises.appendFile(file, buf.subarray(0, cut));
    return;
  }
  if (ctx.once || whole || buf.length < 4) {
    await fs.promises.appendFile(file, Buffer.concat([buf, newline]));
    ctx.stats.lines++;
    return;
  }
  let cut = 1 + Math.floor(rng() * (buf.length - 1));
  if (rng() < 0.35) {
    const continuation = [];
    for (let i = 1; i < buf.length; i++) if ((buf[i] & 0xc0) === 0x80) continuation.push(i);
    if (continuation.length > 0) cut = continuation[Math.floor(rng() * continuation.length)];
  }
  await fs.promises.appendFile(file, buf.subarray(0, cut));
  await ctx.sleepReal(20 + rng() * 180);
  await fs.promises.appendFile(file, Buffer.concat([buf.subarray(cut), newline]));
  ctx.stats.lines++;
}

class Writer {
  constructor(ctx, file, { sessionId, cwd, agentId, rng }) {
    this.ctx = ctx;
    this.file = file;
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.agentId = agentId;
    this.rng = rng;
    this.parent = null;
    this.lastVt = 0;
    this.chain = Promise.resolve();
  }

  enqueue(fn) {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  base(type, extra) {
    const uuid = uuidV4(this.rng);
    const obj = {
      type,
      uuid,
      parentUuid: this.parent,
      sessionId: this.sessionId,
      timestamp: null,
      cwd: this.cwd,
      version: VERSION,
      isSidechain: this.agentId !== null
    };
    if (this.agentId !== null) obj.agentId = this.agentId;
    this.parent = uuid;
    return Object.assign(obj, extra);
  }

  push(obj, opts) {
    return this.enqueue(async () => {
      if (this.ctx.once) {
        const vt = Math.max(clock.getStore()?.vt ?? 0, this.lastVt);
        this.lastVt = vt;
        if (vt > this.ctx.maxVt) this.ctx.maxVt = vt;
        this.ctx.tsFiles.add(this.file);
        obj.timestamp = new Date(vt).toISOString();
      } else {
        obj.timestamp = new Date().toISOString();
      }
      await writeText(this.ctx, this.file, JSON.stringify(obj), this.rng, opts);
    });
  }

  user(content, extra) {
    const obj = this.base("user", extra);
    obj.message = { role: "user", content };
    return this.push(obj);
  }

  assistant(blocks, model, extra) {
    const obj = this.base("assistant", extra);
    const id = `msg_${hex(this.rng, 24)}`;
    obj.message = { id, role: "assistant", model, content: blocks, stop_reason: null, usage: syntheticUsage(id, blocks) };
    return this.push(obj);
  }

  toolResult(toolUseId, content, isError = false) {
    return this.user([{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }]);
  }

  raw(text, opts) {
    return this.enqueue(() => writeText(this.ctx, this.file, text, this.rng, opts));
  }
}

function sendHook(ctx, rng, payload) {
  const h = ctx.hook;
  if (!h.url) return;
  if (h.drop > 0 && rng() < h.drop) {
    ctx.stats.hooksDropped++;
    return;
  }
  const body = JSON.stringify(payload);
  const run = async () => {
    try {
      const res = await fetch(h.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(1500)
      });
      await res.arrayBuffer();
    } catch {
      return;
    } finally {
      ctx.stats.hooks++;
    }
  };
  const p = (h.delayMs > 0 ? sleepMs(h.delayMs, null).then(run) : run()).catch(() => {});
  ctx.pending.add(p);
  p.finally(() => ctx.pending.delete(p));
}

function createSession(ctx, projectKey, label) {
  const proj = PROJECTS[projectKey];
  const rng = ctx.fork(`session:${label}`);
  const sessionId = uuidV4(rng);
  const projectDir = encodeProjectDir(proj.cwd);
  const sessionDir = path.join(ctx.target, projectDir, sessionId);
  const agentIds = [];
  const sess = {
    ctx,
    proj,
    cwd: proj.cwd,
    projectDir,
    sessionId,
    sessionDir,
    rng,
    agentIds,
    hookRng: ctx.fork(`hook:${label}`),
    journals: new Map(),
    transcriptPath: `/sim/home/.claude/projects/${projectDir}/${sessionId}.jsonl`
  };
  sess.master = new Writer(ctx, path.join(ctx.target, projectDir, `${sessionId}.jsonl`), {
    sessionId,
    cwd: proj.cwd,
    agentId: null,
    rng: ctx.fork(`master:${label}`)
  });
  sess.hook = (event, extra = {}, agent = null) => {
    const payload = {
      session_id: sessionId,
      transcript_path: sess.transcriptPath,
      cwd: proj.cwd,
      hook_event_name: event
    };
    if (agent) {
      payload.agent_id = `agent-${agent.agentId}`;
      payload.agent_type = agent.agentType;
    }
    sendHook(ctx, sess.hookRng, Object.assign(payload, extra));
  };
  ctx.sessions.push({ projectDir, sessionId, agentIds });
  return sess;
}

function newAgentSpec(sess, rng, overrides) {
  const agentId = `a${hex(rng, 16)}`;
  sess.agentIds.push(agentId);
  const description = overrides.description ?? describeTask(rng, sess.proj, sess.agentIds.length - 1);
  const agentType = overrides.agentType ?? "general-purpose";
  return {
    agentId,
    agentType,
    description,
    model: agentType === "general-purpose" ? MODEL_SONNET : MODEL_HAIKU,
    prompt: promptText(rng, sess.proj, description),
    toolUseId: `toolu_${hex(rng, 24)}`,
    durationMs: 20000,
    pause: PAUSE,
    short: false,
    finish: true,
    failed: false,
    background: false,
    handback: rng() < 0.5,
    ...overrides
  };
}

function journalFor(sess, wfDir) {
  let w = sess.journals.get(wfDir);
  if (!w) {
    w = new Writer(sess.ctx, path.join(sess.sessionDir, "subagents", "workflows", wfDir, "journal.jsonl"), {
      sessionId: sess.sessionId,
      cwd: sess.cwd,
      agentId: null,
      rng: sess.ctx.fork(`journal:${wfDir}`)
    });
    sess.journals.set(wfDir, w);
  }
  return w;
}

function journalLine(sess, wfDir, obj) {
  return journalFor(sess, wfDir).raw(JSON.stringify(obj), { whole: true });
}

export function syntheticUsage(id, blocks = []) {
  const digits = id.replace(/[^0-9a-f]/g, "");
  const part = (from, len) => parseInt(digits.slice(from, from + len) || "0", 16);
  const textChars = blocks.reduce((n, b) => n + (typeof b?.text === "string" ? b.text.length : 0), 0);
  const tools = blocks.filter((b) => b?.type === "tool_use").length;
  return {
    input_tokens: 2 + (part(0, 2) % 40),
    cache_creation_input_tokens: part(2, 3) % 2400,
    cache_read_input_tokens: 9000 + (part(5, 4) % 26000),
    output_tokens: 40 + Math.ceil(textChars / 4) + tools * (60 + (part(9, 2) % 120)),
    service_tier: "standard"
  };
}

async function chaosInject(w, rng, proj, step, features) {
  if (features.has("broken")) {
    if (step === 1) await w.raw('{"type":"assistant","uuid":"x1","message":{"role":"assistant","content":[{"type":"te', {});
    if (step === 2) await w.raw("not json at all {{{ ]]", {});
  }
  if (features.has("unknown")) {
    if (step === 2) {
      const obj = w.base("assistant", { futureField: { nested: [1, 2, 3] }, flags: ["x"] });
      obj.message = {
        id: `msg_${hex(rng, 24)}`,
        role: "assistant",
        model: MODEL_SONNET,
        content: [
          { type: "hologram", payload: "unknown block" },
          { type: "text", text: "Text neben einem unbekannten Block." }
        ]
      };
      await w.push(obj);
    }
    if (step === 3) await w.raw(JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: new Date().toISOString() }));
    if (step === 4) await w.raw(JSON.stringify({ type: "summary", summary: "Synthetic summary line", leafUuid: uuidV4(rng) }));
    if (step === 5) await w.raw(JSON.stringify({ type: "system", subtype: "info", content: "synthetic system notice", cwd: proj.cwd }));
  }
  if (features.has("empty") && step === 3) await w.raw("");
  if (features.has("huge") && step === 2) {
    const words = ["Zeile", "line", "alpha", "Fehler", "trace", "ä", "ö", "ü"];
    let text = "";
    while (text.length < 200 * 1024) text += `${pick(rng, words)} `;
    await w.assistant([{ type: "text", text }], MODEL_SONNET);
  }
  if (features.has("html") && step % 2 === 0) {
    await w.assistant([{ type: "text", text: pick(rng, CHAOS_TEXTS) }], MODEL_SONNET);
  }
}

function runAgent(sess, a) {
  const parent = clock.getStore();
  return clock.run({ vt: parent?.vt ?? 0 }, async () => {
    const res = await runAgentInner(sess, a);
    const st = clock.getStore();
    if (sess.ctx.once && res.status === "active") {
      const dir = a.wfDir ? path.join(sess.sessionDir, "subagents", "workflows", a.wfDir) : path.join(sess.sessionDir, "subagents");
      sess.ctx.activeFiles.push({ file: path.join(dir, `agent-${a.agentId}.jsonl`), lastVt: st.vt });
    }
    return { ...res, endVt: st.vt };
  });
}

async function runAgentInner(sess, a) {
  const ctx = sess.ctx;
  const rng = ctx.fork(`agent:${a.agentId}`);
  const dir = a.wfDir ? path.join(sess.sessionDir, "subagents", "workflows", a.wfDir) : path.join(sess.sessionDir, "subagents");
  const base = path.join(dir, `agent-${a.agentId}`);
  const hookPath = `/sim/home/.claude/projects/${sess.projectDir}/${sess.sessionId}/subagents/${a.wfDir ? `workflows/${a.wfDir}/` : ""}agent-${a.agentId}.jsonl`;
  const agent = { agentId: a.agentId, agentType: a.agentType };
  const features = new Set(a.chaos ?? []);
  const meta = { agentType: a.agentType, description: a.description, model: a.model };
  if (!a.wfDir) meta.toolUseId = a.toolUseId;
  meta.spawnDepth = 1;
  meta.requestNonInteractive = true;
  meta.requestShape = "default";
  if (a.phase) meta.workflowPhase = a.phase;

  await ensureDir(ctx, dir);
  if (a.badMeta) await fs.promises.writeFile(`${base}.meta.json`, '{"agentType":"general-purpose","descri');
  else if (!a.noMeta) await fs.promises.writeFile(`${base}.meta.json`, JSON.stringify(meta));
  ctx.stats.agentsStarted++;
  sess.hook("SubagentStart", {}, agent);
  if (a.wfDir) await journalLine(sess, a.wfDir, { type: "agent_start", agentId: a.agentId, key: a.key, label: a.description, phase: a.phase });
  if (a.metaOnly) return { status: "queued" };

  const w = new Writer(ctx, `${base}.jsonl`, { sessionId: sess.sessionId, cwd: sess.cwd, agentId: a.agentId, rng: ctx.fork(`agentw:${a.agentId}`) });
  const finish = ctx.once ? Boolean(a.finishInOnce ?? a.finish) : a.finish;
  const [pMin, pMax] = a.pause;
  const totalMs = a.durationMs + (ctx.once ? 0 : a.holdMs ?? 0);
  const steps = Math.min(16, Math.max(a.minSteps ?? 3, Math.round(totalMs / (pMin + pMax))));
  const longIdx = a.longBash ? (ctx.once && !finish ? steps - 1 : Math.floor(steps * 0.4)) : -1;
  const quietIdx = a.quiet ? Math.floor(steps * 0.5) : -1;
  const errFrom = a.failed ? Math.floor(steps * 0.4) : steps + 1;

  await w.user(a.prompt);
  for (let i = 0; i < steps; i++) {
    await ctx.sleep(randRange(rng, pMin, pMax));
    if (i === quietIdx) await ctx.sleep(25000);
    if (features.size > 0) await chaosInject(w, rng, sess.proj, i, features);
    const blocks = [];
    if (rng() < 0.12) blocks.push({ type: "thinking", thinking: "Abwägen der nächsten Schritte, synthetic reasoning.", signature: hex(rng, 16) });
    blocks.push({ type: "text", text: narration(rng, sess.proj, a.short) });
    const withTool = i === longIdx || rng() < 0.82;
    const forceOpen = ctx.once && !finish && a.openTool && i === steps - 1;
    const call = i === longIdx ? longBashCall() : withTool || forceOpen ? makeToolCall(rng, sess.proj, a.agentType, { webBias: a.agentType === "general-purpose" ? 0.08 : 0 }) : null;
    const toolId = `toolu_${hex(rng, 24)}`;
    if (call) {
      blocks.push({ type: "tool_use", id: toolId, name: call.name, input: call.input });
      sess.hook("PreToolUse", { tool_name: call.name, tool_input: call.input, tool_use_id: toolId }, agent);
      await ctx.sleepReal(randRange(rng, 300, 800));
    }
    await w.assistant(blocks, a.model);
    if (!call) continue;
    if (forceOpen) return { status: "active" };
    if (i === longIdx) {
      if (ctx.once && !finish) return { status: "active" };
      await ctx.sleep(20000);
    } else {
      await ctx.sleep(randRange(rng, pMin, pMax));
    }
    const isError = i >= errFrom && rng() < 0.7;
    await w.toolResult(toolId, isError ? errorResult(rng, sess.proj) : call.result, isError);
    sess.hook("PostToolUse", { tool_name: call.name, tool_input: call.input, tool_use_id: toolId, tool_response: "ok" }, agent);
  }

  if (a.halfEnd) {
    const partial = JSON.stringify({ type: "assistant", uuid: uuidV4(rng), sessionId: sess.sessionId, message: { role: "assistant", content: [{ type: "text", text: "Dieser Satz wird nie fertig geschrieben, weil der Prozess hier abbricht." }] } });
    await w.raw(partial, { terminate: false });
    return { status: "active" };
  }
  if (!finish) return { status: "active" };

  await ctx.sleep(randRange(rng, pMin, pMax));
  const summary = summaryText(rng, sess.proj, a.failed);
  await w.assistant([{ type: "text", text: summary }], a.model);
  if (a.handback) await w.assistant([{ type: "tool_use", id: `toolu_${hex(rng, 24)}`, name: "SubagentHandback", input: { result: summary } }], a.model);
  sess.hook("SubagentStop", { agent_transcript_path: hookPath, last_assistant_message: summary }, agent);
  if (a.metaFinished) await fs.promises.writeFile(`${base}.meta.json`, JSON.stringify({ ...meta, finished: true }));
  if (a.wfDir) await journalLine(sess, a.wfDir, { type: "agent_result", agentId: a.agentId, key: a.key, result: { summary } });
  ctx.stats.agentsFinished++;
  return { status: a.failed ? "failed" : "done", summary };
}

async function masterToolUse(sess, name, input, toolUseId, withText = true) {
  const ctx = sess.ctx;
  const rng = sess.rng;
  const blocks = [];
  if (withText && rng() < 0.6) blocks.push({ type: "text", text: narration(rng, sess.proj) });
  blocks.push({ type: "tool_use", id: toolUseId, name, input });
  sess.hook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: toolUseId });
  await ctx.sleepReal(randRange(rng, 300, 800));
  await sess.master.assistant(blocks, MODEL_MASTER);
}

async function masterToolResult(sess, name, input, toolUseId, content, isError = false) {
  await sess.master.toolResult(toolUseId, content, isError);
  sess.hook("PostToolUse", { tool_name: name, tool_input: input, tool_use_id: toolUseId, tool_response: "ok" });
}

async function launchAgent(sess, a) {
  const input = { description: a.description, subagent_type: a.agentType, prompt: a.prompt };
  await masterToolUse(sess, "Agent", input, a.toolUseId);
  if (a.background) await masterToolResult(sess, "Agent", input, a.toolUseId, `Async agent launched successfully. agentId: ${a.agentId}`);
  const done = runAgent(sess, a).then((res) => clock.run({ vt: res.endVt + 500 }, async () => {
    if (res.status === "done" || res.status === "failed") {
      if (a.background) {
        const status = res.status === "failed" ? "failed" : "completed";
        await sess.master.user(
          `<task-notification>\n<task-id>${a.agentId}</task-id>\n<tool-use-id>${a.toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>Agent "${a.description}" finished</summary>\n</task-notification>`
        );
      } else {
        await masterToolResult(sess, "Agent", input, a.toolUseId, res.summary, res.status === "failed");
      }
    }
    return res;
  }));
  done.catch(() => {});
  return { done, spec: a };
}

async function launchBackgroundTask(sess, t) {
  const rng = sess.rng;
  const toolUseId = `toolu_${hex(rng, 24)}`;
  const taskId = `b${hex(rng, 8)}`;
  const input = { command: t.command, description: t.description, run_in_background: true };
  await masterToolUse(sess, "Bash", input, toolUseId, false);
  await masterToolResult(
    sess,
    "Bash",
    input,
    toolUseId,
    `Command running in background with ID: ${taskId}. Output is being written to: /tmp/sim-tasks/${taskId}.output`
  );
  if (t.status === "running") return taskId;
  const startVt = clock.getStore()?.vt ?? 0;
  clock.run({ vt: startVt + t.durationMs }, async () => {
    const failed = t.status === "failed";
    const summary = failed
      ? `Background command "${t.description}" failed with exit code ${t.exitCode ?? 1}`
      : `Background command "${t.description}" completed (exit code 0)`;
    await sess.master.user(
      `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${failed ? "failed" : "completed"}</status>\n<summary>${summary}</summary>\n</task-notification>`
    );
  }).catch(() => {});
  return taskId;
}

function helperStops(sess) {
  const rng = sess.rng;
  const count = randInt(rng, 1, 2);
  for (let i = 0; i < count; i++) {
    const id = `a${hex(rng, 16)}`;
    sess.hook("SubagentStop", {
      agent_id: `agent-${id}`,
      agent_type: "",
      agent_transcript_path: `/sim/home/.claude/projects/${sess.projectDir}/${sess.sessionId}/subagents/agent-${id}.jsonl`,
      last_assistant_message: "ok"
    });
  }
}

async function startMaster(sess, prompt) {
  await sess.master.user(prompt);
  await sess.ctx.sleep(randRange(sess.rng, 800, 2000));
  await masterTextOnly(sess, narration(sess.rng, sess.proj));
}

async function masterTextOnly(sess, text) {
  await sess.master.assistant([{ type: "text", text }], MODEL_MASTER);
}

async function finishMaster(sess, text) {
  await sess.ctx.sleep(randRange(sess.rng, 800, 2000));
  await masterTextOnly(sess, text);
  sess.hook("Stop", { stop_hook_active: false });
  helperStops(sess);
  sess.hook("SessionEnd", { reason: "other" });
}

function allSettled(results) {
  return results.every((r) => r.status === "done" || r.status === "failed");
}

async function scenarioSingle(ctx) {
  const sess = createSession(ctx, "alpha-shop", "single");
  const rng = sess.rng;
  await startMaster(sess, "Prüfe den Checkout-Ablauf in alpha-shop und fasse die Risiken zusammen.");
  const results = [];
  const specs = [
    newAgentSpec(sess, rng, { agentType: "general-purpose", durationMs: 24000, description: "Analyse Zahlungsfehlerbehandlung" }),
    newAgentSpec(sess, rng, { agentType: "Explore", durationMs: 14000, description: "Explore cart and stock modules" })
  ];
  await launchBackgroundTask(sess, { command: "npm test -- --run", description: "Run unit tests", status: "done", durationMs: 6000 });
  for (const spec of specs) {
    const launched = await launchAgent(sess, spec);
    const res = await launched.done;
    results.push(res);
    advanceTo(res.endVt + 800);
    await ctx.sleep(randRange(rng, 1000, 3000));
  }
  await finishMaster(sess, "Beide Analysen sind abgeschlossen. Zusammenfassung der Risiken liegt vor.");
}

async function scenarioTeam(ctx) {
  const sess = createSession(ctx, "alpha-shop", "team");
  const rng = sess.rng;
  await startMaster(sess, "Koordiniere ein Team: prüfe Zahlung, Warenkorb, Lager, Bestellungen und Tests in alpha-shop.");
  const plans = [
    { agentType: "general-purpose", durationMs: 22000, description: "Review payment error handling", metaFinished: true, delay: 0 },
    { agentType: "Explore", durationMs: 22000, description: "Explore inventory module", delay: 2000 },
    { agentType: "general-purpose", durationMs: 40000, description: "Audit order API contracts", failed: true, background: true, handback: false, delay: 3000 },
    { agentType: "general-purpose", durationMs: 70000, holdMs: 60000, description: "Run e2e suite and triage failures", longBash: true, finishInOnce: false, delay: 3000, minSteps: 5 },
    { agentType: "Explore", durationMs: 70000, holdMs: 0, description: "Survey UI components", quiet: true, finishInOnce: false, delay: 4000, minSteps: 5 },
    { agentType: "general-purpose", durationMs: 85000, holdMs: 60000, description: "Background dependency audit", background: true, finishInOnce: false, delay: 3000 }
  ];
  const tasks = [
    { command: "npm run build -- --watch=false", description: "Build the web bundle", status: "done", durationMs: 9000 },
    { command: "pytest tests/payments -x -q", description: "Run payment tests", status: "failed", durationMs: 15000, exitCode: 2 },
    { command: "npm run dev:server", description: "Dev server", status: "running", durationMs: 0 },
    { command: "docker compose logs -f api --since 10m", description: "Follow API logs", status: "running", durationMs: 0 }
  ];
  const launched = [];
  let planIndex = 0;
  for (const plan of plans) {
    await ctx.sleep(plan.delay);
    const { delay, ...overrides } = plan;
    launched.push(await launchAgent(sess, newAgentSpec(sess, rng, overrides)));
    planIndex += 1;
    if (planIndex === 2) for (const t of tasks) await launchBackgroundTask(sess, t);
  }
  const results = await Promise.all(launched.map((l) => l.done));
  advanceTo(Math.max(...results.map((r) => r.endVt)) + 800);
  if (allSettled(results)) await finishMaster(sess, "Das Team ist durch. Befunde pro Bereich sind gesammelt, ein Agent ist fehlgeschlagen.");
}

function workflowAgents(sess, rng, wfDir, wave, waveIndex, phase, counts, opts) {
  const specs = [];
  let n = 0;
  for (const [agentType, count] of counts) {
    for (let i = 0; i < count; i++) {
      const description = describeTask(rng, sess.proj, wave * 1000 + n);
      specs.push(
        newAgentSpec(sess, rng, {
          agentType,
          description,
          wfDir,
          phase,
          openTool: opts.openTool ? n % 3 === 0 : false,
          key: `w${waveIndex + 1}-${String(n + 1).padStart(3, "0")}`,
          toolUseId: undefined,
          durationMs: randInt(rng, opts.minMs, opts.maxMs),
          short: opts.short,
          pause: opts.pause,
          handback: false
        })
      );
      n++;
    }
  }
  return specs;
}

async function runWorkflow(ctx, label, waves, opts) {
  const sess = createSession(ctx, "beta-api", label);
  const rng = sess.rng;
  const wfDir = `wf_${hex(rng, 8)}-${hex(rng, 3)}`;
  await startMaster(sess, "Starte den Workflow für die API-Prüfung in beta-api und melde, sobald alle Wellen durch sind.");
  const wfToolUse = `toolu_${hex(rng, 24)}`;
  const wfInput = { description: `Parallel API review (${label})` };
  await masterToolUse(sess, "Workflow", wfInput, wfToolUse);
  await journalLine(sess, wfDir, { type: "workflow_start" });
  let counter = 0;
  const results = [];
  const activeWaves = ctx.once && opts.onceWaves ? waves.slice(0, opts.onceWaves) : waves;
  for (let wi = 0; wi < activeWaves.length; wi++) {
    const specs = workflowAgents(sess, rng, wfDir, wi, wi, activeWaves[wi].phase, activeWaves[wi].counts, opts);
    for (const spec of specs) {
      spec.finishInOnce = opts.finishInOnce(counter);
      counter++;
    }
    const launched = [];
    for (const spec of specs) {
      launched.push(runAgent(sess, spec));
    launched.at(-1).catch(() => {});
      if (!ctx.once) await ctx.sleep(randRange(rng, 0, Math.min(1500, 20000 / specs.length)));
    }
    const waveResults = await Promise.all(launched);
    results.push(...waveResults);
    advanceTo(Math.max(...waveResults.map((r) => r.endVt)) + 800);
  }
  if (allSettled(results)) {
    await masterToolResult(sess, "Workflow", wfInput, wfToolUse, `Workflow finished: ${counter} agents completed.`);
    await finishMaster(sess, "Der Workflow ist abgeschlossen, alle Wellen sind durchgelaufen.");
  }
}

async function scenarioTasks(ctx) {
  const sess = createSession(ctx, "alpha-shop", "tasks");
  const rng = sess.rng;
  await startMaster(sess, "Starte die Entwicklungsumgebung von alpha-shop mit allen Hintergrunddiensten.");
  const commands = [
    ["npm run dev:server", "Dev server"],
    ["npm run dev:web -- --host 127.0.0.1", "Web dev server"],
    ["docker compose logs -f api --since 10m", "Follow API logs"],
    ["docker compose logs -f worker", "Follow worker logs"],
    ["npx tsc --watch --noEmit", "Typecheck in watch mode"],
    ["npx vitest --watch tests/unit", "Unit tests in watch mode"],
    ["stripe listen --forward-to localhost:4000/webhooks", "Forward payment webhooks"],
    ["redis-server --port 6380", "Local cache"],
    ["npx prisma studio --port 5556", "Database browser"],
    ["npm run storybook -- --ci", "Component workshop"],
    ["tail -f logs/orders.log", "Follow order log"],
    ["npm run queue:work", "Queue worker"]
  ];
  for (const [command, description] of commands) {
    await launchBackgroundTask(sess, { command, description, status: "running", durationMs: 0 });
    await ctx.sleep(400);
  }
  const launched = await launchAgent(sess, newAgentSpec(sess, rng, { agentType: "Explore", durationMs: 30000, holdMs: 60000, description: "Check service health endpoints", finishInOnce: false }));
  await launched.done;
}

async function scenarioWorkflow16(ctx) {
  await runWorkflow(
    ctx,
    "workflow16",
    [
      { phase: "plan", counts: [["general-purpose", 4]] },
      { phase: "analyse", counts: [["general-purpose", 13], ["web-fetch", 3]] },
      { phase: "refine", counts: [["general-purpose", 6], ["web-fetch", 2]] },
      { phase: "verify", counts: [["general-purpose", 4]] }
    ],
    { minMs: 20000, maxMs: 60000, short: false, pause: PAUSE, finishInOnce: (i) => i < 4, onceWaves: 2, openTool: true }
  );
}

async function scenarioWorkflow150(ctx) {
  const waves = Array.from({ length: 6 }, (_, i) => ({ phase: `phase-${i + 1}`, counts: [["general-purpose", 25]] }));
  await runWorkflow(ctx, "workflow150", waves, { minMs: 10000, maxMs: 30000, short: true, pause: [300, 1500], finishInOnce: (i) => i < 130 });
}

async function scenarioChaos(ctx) {
  const sessA = createSession(ctx, "alpha-shop", "chaos-a");
  const sessB = createSession(ctx, "alpha-shop", "chaos-b");
  const sessC = createSession(ctx, "gamma-tools", "chaos-c");

  const runA = async () => {
    const rng = sessA.rng;
    await sessA.master.user("Prüfe alpha-shop <b>fett</b> & \"gequotet\" mit Sonderzeichen.");
    await sessA.master.raw('{"type":"assistant","uuid":"broken","message":{"role":"assistant","con', {});
    await sessA.master.raw("");
    await sessA.master.raw(JSON.stringify({ type: "assistant", extraTopLevel: { a: 1 }, uuid: uuidV4(rng), message: { role: "assistant", model: MODEL_MASTER, content: [{ type: "mystery", data: 1 }, { type: "text", text: CHAOS_TEXTS[0] }] } }));
    helperStops(sessA);
    const specs = [
      newAgentSpec(sessA, rng, { durationMs: 30000, minSteps: 7, chaos: ["broken", "unknown", "empty", "huge", "html"], description: "Chaos agent with broken lines" }),
      newAgentSpec(sessA, rng, { agentType: "Explore", durationMs: 25000, minSteps: 6, chaos: ["html"], description: "Escape test <script>alert(1)</script> &amp;" }),
      newAgentSpec(sessA, rng, { durationMs: 20000, minSteps: 4, handback: true, description: "Plain agent in chaos session" })
    ];
    const launched = [];
    for (const spec of specs) launched.push(await launchAgent(sessA, spec));
    const results = await Promise.all(launched.map((l) => l.done));
    advanceTo(Math.max(...results.map((r) => r.endVt)) + 800);
    if (allSettled(results)) await finishMaster(sessA, "Chaos-Sitzung A beendet. 1 < 2 && 3 > 2 &amp; fertig.");
  };

  const runB = async () => {
    const rng = sessB.rng;
    await startMaster(sessB, "Zweite Sitzung im selben Projekt, parallel zur ersten.");
    helperStops(sessB);
    const specs = [
      newAgentSpec(sessB, rng, { durationMs: 20000, minSteps: 4, noMeta: true, description: "Agent without meta file" }),
      newAgentSpec(sessB, rng, { durationMs: 18000, minSteps: 4, badMeta: true, description: "Agent with invalid meta file" }),
      newAgentSpec(sessB, rng, { metaOnly: true, description: "Queued agent that never writes" })
    ];
    const launched = [];
    for (const spec of specs) launched.push(await launchAgent(sessB, spec));
    const results = await Promise.all(launched.map((l) => l.done));
    advanceTo(Math.max(...results.map((r) => r.endVt)) + 800);
    if (allSettled(results)) await finishMaster(sessB, "Sitzung B beendet.");
  };

  const runC = async () => {
    const rng = sessC.rng;
    await startMaster(sessC, "Prüfe die Build-Skripte in gamma-tools.");
    await sessC.master.raw("   ");
    helperStops(sessC);
    const specs = [
      newAgentSpec(sessC, rng, { durationMs: 20000, minSteps: 4, description: "Review build script" }),
      newAgentSpec(sessC, rng, { durationMs: 20000, minSteps: 4, halfEnd: true, description: "Agent with half-written last line" })
    ];
    const launched = [];
    for (const spec of specs) launched.push(await launchAgent(sessC, spec));
    const results = await Promise.all(launched.map((l) => l.done));
    advanceTo(Math.max(...results.map((r) => r.endVt)) + 800);
    if (allSettled(results)) await finishMaster(sessC, "Sitzung C beendet.");
  };

  await Promise.all([clock.run({ vt: 0 }, runA), clock.run({ vt: 0 }, runB), clock.run({ vt: 0 }, runC)]);
}

const RUNNERS = {
  single: scenarioSingle,
  team: scenarioTeam,
  workflow16: scenarioWorkflow16,
  workflow150: scenarioWorkflow150,
  chaos: scenarioChaos,
  tasks: scenarioTasks
};

function progressLine(ctx, scenario) {
  const s = ctx.stats;
  return `[sim] scenario=${scenario} sessions=${ctx.sessions.length} lines=${s.lines} agents_started=${s.agentsStarted} agents_finished=${s.agentsFinished} hooks=${s.hooks} hooks_dropped=${s.hooksDropped}`;
}

function rebaseTimestamps(ctx) {
  const now = Date.now();
  const rng = ctx.fork("anchor");
  const shifts = new Map();
  const globalShift = now - 3000 - ctx.maxVt;
  for (const { file, lastVt } of ctx.activeFiles) shifts.set(file, now - randRange(rng, 1000, 3000) - lastVt);
  for (const file of ctx.tsFiles) {
    const shift = shifts.get(file) ?? globalShift;
    const text = fs.readFileSync(file).toString("latin1");
    let last = 0;
    const out = text.replace(/"timestamp":"(1970-[^"]+Z)"/g, (_, iso) => {
      const t = Date.parse(iso) + shift;
      if (t > last) last = t;
      return `"timestamp":"${new Date(t).toISOString()}"`;
    });
    fs.writeFileSync(file, Buffer.from(out, "latin1"));
    if (last > 0) fs.utimesSync(file, new Date(last), new Date(last));
  }
}

export async function runScenario(opts) {
  const runner = RUNNERS[opts.scenario];
  if (!runner) throw new Error(`unknown scenario: ${opts.scenario}`);
  if (!opts.target) throw new Error("target is required");
  const ctx = makeCtx(opts);
  await fs.promises.mkdir(ctx.target, { recursive: true });
  ctx.log(`[sim] start scenario=${opts.scenario} once=${ctx.once} speed=${ctx.speed} seed=${ctx.seed}`);
  const ticker = ctx.once ? null : setInterval(() => ctx.log(progressLine(ctx, opts.scenario)), 5000);
  try {
    await clock.run({ vt: 0 }, () => runner(ctx));
  } catch (error) {
    if (error?.name !== "AbortError") throw error;
  } finally {
    if (ticker) clearInterval(ticker);
  }
  if (ctx.once) rebaseTimestamps(ctx);
  await Promise.allSettled([...ctx.pending]);
  ctx.log(`${progressLine(ctx, opts.scenario)} done=true`);
  return { sessions: ctx.sessions.map((s) => ({ projectDir: s.projectDir, sessionId: s.sessionId, agentIds: [...s.agentIds] })) };
}

function findAgentFile(sessionDir, agentId) {
  const subagents = path.join(sessionDir, "subagents");
  const direct = path.join(subagents, `agent-${agentId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  const wfRoot = path.join(subagents, "workflows");
  if (fs.existsSync(wfRoot)) {
    for (const wf of fs.readdirSync(wfRoot)) {
      const candidate = path.join(wfRoot, wf, `agent-${agentId}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return direct;
}

export function writeProbeLine({ target, projectDir, sessionId, agentId = null, text }) {
  const file = agentId
    ? findAgentFile(path.join(target, projectDir, sessionId), agentId)
    : path.join(target, projectDir, `${sessionId}.jsonl`);
  let cwd = "/work/probe";
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const match = /"cwd":"([^"]*)"/.exec(buf.subarray(0, n).toString("utf8"));
    if (match?.[1]) cwd = match[1];
  } catch {
    cwd = "/work/probe";
  }
  const rng = mulberry32(hashSeed(`${text}:${Date.now()}`));
  const obj = {
    type: "assistant",
    uuid: uuidV4(rng),
    parentUuid: null,
    sessionId,
    timestamp: new Date().toISOString(),
    cwd,
    version: VERSION,
    isSidechain: agentId !== null
  };
  if (agentId) obj.agentId = agentId;
  obj.message = {
    id: `msg_${hex(rng, 24)}`,
    role: "assistant",
    model: agentId ? MODEL_SONNET : MODEL_MASTER,
    content: [{ type: "text", text }],
    stop_reason: null
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(obj)}\n`);
  return { file, writtenAt: Date.now() };
}
