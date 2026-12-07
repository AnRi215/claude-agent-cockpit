export type LogFields = Record<string, string | number | boolean>;

export function log(event: string, fields?: LogFields): void {
  if (process.env["COCKPIT_LOG"] === "silent") return;
  process.stdout.write(JSON.stringify({ t: Date.now(), event, ...fields }) + "\n");
}
