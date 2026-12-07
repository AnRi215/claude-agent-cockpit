import { describe, expect, it } from "vitest";
import { MIN_KEY, PINS_KEY, PINS_MAX_SESSIONS, loadPins, savePins, type PinStorage } from "../../web/src/pins";

function memory(initial: Record<string, string> = {}): PinStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    }
  };
}

describe("pin storage", () => {
  it("round-trips pins per session and storage key", () => {
    const store = memory();
    savePins("p/s1", ["a", "b"], PINS_KEY, store);
    savePins("p/s1", ["c"], MIN_KEY, store);
    savePins("p/s2", ["x"], PINS_KEY, store);
    expect(loadPins("p/s1", PINS_KEY, store)).toEqual(["a", "b"]);
    expect(loadPins("p/s1", MIN_KEY, store)).toEqual(["c"]);
    expect(loadPins("p/s2", PINS_KEY, store)).toEqual(["x"]);
    expect(loadPins(null, PINS_KEY, store)).toEqual([]);
  });

  it("recovers from stored values that are valid JSON but not an object", () => {
    for (const broken of ["null", "[]", "5", '"text"', "true", "{broken"]) {
      const store = memory({ [PINS_KEY]: broken });
      expect(loadPins("p/s1", PINS_KEY, store), broken).toEqual([]);
      savePins("p/s1", ["a"], PINS_KEY, store);
      expect(loadPins("p/s1", PINS_KEY, store), broken).toEqual(["a"]);
      expect(JSON.parse(store.data.get(PINS_KEY) as string), broken).toEqual({ "p/s1": ["a"] });
    }
  });

  it("drops entries that are not string lists and removes a session without pins", () => {
    const store = memory({ [PINS_KEY]: JSON.stringify({ "p/s1": "a", "p/s2": ["b", 3, null, "c"] }) });
    expect(loadPins("p/s1", PINS_KEY, store)).toEqual([]);
    expect(loadPins("p/s2", PINS_KEY, store)).toEqual(["b", "c"]);
    savePins("p/s2", [], PINS_KEY, store);
    expect(Object.keys(JSON.parse(store.data.get(PINS_KEY) as string))).toEqual(["p/s1"]);
  });

  it("keeps only the most recently saved sessions", () => {
    const store = memory();
    for (let i = 0; i < PINS_MAX_SESSIONS + 5; i++) savePins(`p/s${i}`, ["a"], PINS_KEY, store);
    savePins("p/s5", ["again"], PINS_KEY, store);
    const keys = Object.keys(JSON.parse(store.data.get(PINS_KEY) as string));
    expect(keys).toHaveLength(PINS_MAX_SESSIONS);
    expect(keys).not.toContain("p/s4");
    expect(keys.at(-1)).toBe("p/s5");
  });

  it("survives a storage that throws", () => {
    const store: PinStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      }
    };
    expect(loadPins("p/s1", PINS_KEY, store)).toEqual([]);
    expect(() => savePins("p/s1", ["a"], PINS_KEY, store)).not.toThrow();
    expect(loadPins("p/s1", PINS_KEY, null)).toEqual([]);
  });
});
