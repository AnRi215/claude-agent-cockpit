import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { log } from "./log.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const built = await buildApp(config);
  built.debug.autostart = config.autostart;
  if (config.autostart === "on-unexpected-value") log("autostart_value_unexpected");
  await built.app.listen({ host: config.listenHost, port: config.listenPort });
  built.scanner.start();
  log("listening", { port: config.listenPort });

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log("shutdown", { signal });
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();
    built.close().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  log("fatal", { errorClass: error instanceof Error ? error.name : "unknown" });
  process.exit(1);
});
