import http from "node:http";

export interface SseEvent {
  id?: number;
  event: string;
  data: unknown;
}

export class SseClient {
  readonly events: SseEvent[] = [];
  readonly comments: string[] = [];
  status = 0;
  headers: http.IncomingHttpHeaders = {};
  private req: http.ClientRequest | undefined;
  private buffer = "";
  private ended = false;

  constructor(
    private readonly port: number,
    private readonly path: string,
    private readonly hostHeader: string = `127.0.0.1:${port}`,
    private readonly extraHeaders: Record<string, string> = {}
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: this.port,
          path: this.path,
          method: "GET",
          headers: { Host: this.hostHeader, Accept: "text/event-stream", ...this.extraHeaders }
        },
        (res) => {
          this.status = res.statusCode ?? 0;
          this.headers = res.headers;
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => this.onData(chunk));
          res.on("end", () => {
            this.ended = true;
          });
          res.on("error", () => {
            this.ended = true;
          });
          resolve();
        }
      );
      req.on("error", (error) => {
        if (!this.ended) reject(error);
      });
      req.end();
      this.req = req;
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf("\n\n");
      if (idx < 0) break;
      const block = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      let id: number | undefined;
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith(":")) this.comments.push(line.slice(1).trim());
        else if (line.startsWith("id:")) id = Number(line.slice(3).trim());
        else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      if (data.length > 0) {
        const ev: SseEvent = { event, data: JSON.parse(data.join("\n")) as unknown };
        if (id !== undefined) ev.id = id;
        this.events.push(ev);
      }
    }
  }

  async waitFor(predicate: (e: SseEvent) => boolean, timeoutMs = 5000, from = 0): Promise<SseEvent> {
    const start = Date.now();
    for (;;) {
      const found = this.events.slice(from).find(predicate);
      if (found) return found;
      if (Date.now() - start > timeoutMs) throw new Error(`SSE timeout, saw: ${this.events.map((e) => e.event).join(",")}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  close(): void {
    this.req?.destroy();
  }
}
