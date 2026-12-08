import { open } from "node:fs/promises";

export interface LineTailOptions {
  initialTailBytes: number;
  maxCarryBytes?: number;
}

export interface LineTailResult {
  lines: string[];
  reset: boolean;
  missing: boolean;
  /** Set on the read that skipped a file head: the head [0, headEnd) ends at a line boundary. */
  headEnd?: number;
}

const CHUNK = 1024 * 1024;
const NEWLINE = 10;

export class LineTail {
  readonly filePath: string;
  private readonly initialTailBytes: number;
  private readonly maxCarryBytes: number;
  private offset = 0;
  private inode: number | undefined;
  private carry: Buffer = Buffer.alloc(0);
  private started = false;
  private skipPartial = false;
  private droppedCount = 0;
  private initialSkip = false;
  private foundHeadEnd: number | undefined;

  constructor(filePath: string, options: LineTailOptions) {
    this.filePath = filePath;
    this.initialTailBytes = options.initialTailBytes;
    this.maxCarryBytes = options.maxCarryBytes ?? 8 * 1024 * 1024;
  }

  get position(): number {
    return this.offset;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  async read(): Promise<LineTailResult> {
    let fh;
    try {
      fh = await open(this.filePath, "r");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { lines: [], reset: false, missing: true };
      throw error;
    }
    try {
      const st = await fh.stat();
      let reset = false;
      if (this.started && ((this.inode !== undefined && st.ino !== this.inode) || st.size < this.offset)) {
        reset = true;
        this.offset = 0;
        this.carry = Buffer.alloc(0);
        this.started = false;
        this.skipPartial = false;
        this.initialSkip = false;
      }
      this.inode = st.ino;
      this.foundHeadEnd = undefined;
      if (!this.started) {
        this.started = true;
        if (st.size > this.initialTailBytes) {
          this.offset = st.size - this.initialTailBytes - 1;
          this.skipPartial = true;
          this.initialSkip = true;
        }
      }
      const lines: string[] = [];
      const target = st.size;
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, target - this.offset)));
      while (this.offset < target) {
        const want = Math.min(chunk.length, target - this.offset);
        const { bytesRead } = await fh.read(chunk, 0, want, this.offset);
        if (bytesRead <= 0) break;
        this.offset += bytesRead;
        this.consume(chunk.subarray(0, bytesRead), lines);
      }
      const res: LineTailResult = { lines, reset, missing: false };
      if (this.foundHeadEnd !== undefined) res.headEnd = this.foundHeadEnd;
      return res;
    } finally {
      await fh.close();
    }
  }

  private consume(data: Buffer, out: string[]): void {
    const bufStart = this.offset - data.length - this.carry.length;
    let buf = this.carry.length > 0 ? Buffer.concat([this.carry, data]) : Buffer.from(data);
    this.carry = Buffer.alloc(0);
    if (this.skipPartial) {
      const nl = buf.indexOf(NEWLINE);
      if (nl < 0) return;
      buf = buf.subarray(nl + 1);
      this.skipPartial = false;
      if (this.initialSkip) {
        this.initialSkip = false;
        this.foundHeadEnd = bufStart + nl + 1;
      }
    }
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(NEWLINE, start);
      if (nl < 0) break;
      let end = nl;
      if (end > start && buf[end - 1] === 13) end -= 1;
      if (end > start) out.push(buf.toString("utf8", start, end));
      start = nl + 1;
    }
    const rest = buf.subarray(start);
    if (rest.length > this.maxCarryBytes) {
      this.droppedCount += 1;
      this.skipPartial = true;
      this.carry = Buffer.alloc(0);
    } else {
      this.carry = Buffer.from(rest);
    }
  }
}
