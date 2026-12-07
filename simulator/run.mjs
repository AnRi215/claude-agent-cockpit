#!/usr/bin/env node
import { SCENARIOS, cleanTarget, runScenario } from "./lib.mjs";

const BOOLEAN_FLAGS = new Set(["once", "clean", "loop"]);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) out[key] = true;
    else {
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for --${key}`);
      out[key] = value;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!SCENARIOS.includes(args.scenario)) throw new Error(`--scenario must be one of ${SCENARIOS.join("|")}`);
  if (!args.target) throw new Error("--target is required");
  if (args.clean) cleanTarget(args.target);
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  const baseSeed = args.seed !== undefined ? Number(args.seed) : Math.floor(Math.random() * 0xffffffff);
  let iteration = 0;
  do {
    await runScenario({
      scenario: args.scenario,
      target: args.target,
      speed: args.speed !== undefined ? Number(args.speed) : 1,
      hookUrl: args["hook-url"] ?? null,
      hookDrop: args["hook-drop"] !== undefined ? Number(args["hook-drop"]) : 0,
      hookDelayMs: args["hook-delay-ms"] !== undefined ? Number(args["hook-delay-ms"]) : 0,
      seed: baseSeed + iteration * 7919,
      once: Boolean(args.once),
      signal: controller.signal,
      log: (line) => console.log(line)
    });
    iteration++;
  } while (args.loop && !controller.signal.aborted);
}

main().catch((error) => {
  console.error(`[sim] error: ${error.message}`);
  process.exit(1);
});
