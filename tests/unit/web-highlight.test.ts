import { describe, expect, it } from "vitest";
import { isDiffBlock, splitRows, tokenize, toolStates } from "../../web/src/highlight";

function kinds(text: string, mode: "prose" | "output" = "output"): string[] {
  return tokenize(text, mode)
    .filter((t) => t.kind !== "plain")
    .map((t) => `${t.kind}:${t.text}`);
}

describe("tokenize", () => {
  it("keeps the text intact", () => {
    const text = "Found 3 errors in src/api/orders.ts:47 see https://example.invalid/x?y=1 <script>alert(1)</script>";
    expect(tokenize(text).map((t) => t.text).join("")).toBe(text);
    expect(tokenize("")).toEqual([]);
  });

  it("marks paths, urls, numbers and keywords in output", () => {
    expect(kinds("12 passed, 2 failed in 3.4s")).toEqual(["num:12", "ok:passed", "num:2", "bad:failed", "num:3.4s"]);
    expect(kinds("tests/checkout.test.ts:47:PaymentGateway(payload)")).toEqual(["path:tests/checkout.test.ts:47"]);
    expect(kinds("see https://example.invalid/docs/a-1 now")).toEqual(["url:https://example.invalid/docs/a-1"]);
    expect(kinds("edit package.json and `npm test`")).toEqual(["path:package.json", "code:`npm test`"]);
  });

  it("treats zero errors as good news", () => {
    expect(kinds("Found 0 errors.")).toEqual(["ok:0 errors"]);
  });

  it("only marks paths, urls and code in prose", () => {
    expect(kinds("12 failed in src/a.ts", "prose")).toEqual(["path:src/a.ts"]);
  });

  it("leaves very long text untouched", () => {
    const long = "a/b ".repeat(2000);
    expect(tokenize(long)).toEqual([{ kind: "plain", text: long }]);
  });
});

describe("splitRows", () => {
  it("detects unified diffs", () => {
    const rows = splitRows("@@ -1,2 +1,2 @@\n-old line\n+new line\n same");
    expect(rows.map((r) => r.kind)).toEqual(["hunk", "del", "add", "plain"]);
    expect(rows[1]).toMatchObject({ gutter: "-", text: "old line" });
  });

  it("does not treat bullet lists as diffs", () => {
    expect(isDiffBlock(["- src/a.ts geprüft", "- src/b.ts offen"])).toBe(false);
    expect(splitRows("- a\n- b").map((r) => r.kind)).toEqual(["plain", "plain"]);
  });

  it("handles numbered diff rows and numbered file listings", () => {
    expect(splitRows("  12 -  const a = 1;\n  12 +  const a = 2;").map((r) => r.kind)).toEqual(["del", "add"]);
    expect(splitRows("1      export function x() {")[0]).toMatchObject({ kind: "plain", gutter: "1      ", text: "export function x() {" });
    expect(splitRows("3 tests passed")[0]).toMatchObject({ gutter: "", text: "3 tests passed" });
  });

  it("turns checkbox lines into todo rows", () => {
    expect(splitRows("- [ ] offen\n- [x] erledigt\n☒ fertig").map((r) => `${r.kind}:${r.text}`)).toEqual(["todo-open:offen", "todo-done:erledigt", "todo-done:fertig"]);
  });
});

describe("toolStates", () => {
  it("marks tool calls by what follows them", () => {
    const lines = [{ kind: "tool" }, { kind: "result" }, { kind: "tool" }, { kind: "error" }, { kind: "tool" }, { kind: "tool" }];
    expect([...toolStates(lines, true)]).toEqual([[0, "done"], [2, "error"], [4, "active"], [5, "active"]]);
    expect(toolStates(lines, false).get(5)).toBe("done");
  });
});
