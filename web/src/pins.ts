export const PINS_KEY = "cockpit.pins";
export const MIN_KEY = "cockpit.minimized";
export const PINS_MAX_SESSIONS = 24;

export type PinStorage = Pick<Storage, "getItem" | "setItem">;

function readAll(storage: PinStorage, storageKey: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(storageKey) ?? "{}");
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>));
  } catch {
    return {};
  }
}

function defaultStorage(): PinStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadPins(sessionKey: string | null, storageKey: string = PINS_KEY, storage: PinStorage | null = defaultStorage()): string[] {
  if (!sessionKey || !storage) return [];
  const list = readAll(storage, storageKey)[sessionKey];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

export function savePins(sessionKey: string | null, pins: readonly string[], storageKey: string = PINS_KEY, storage: PinStorage | null = defaultStorage()): void {
  if (!sessionKey || !storage) return;
  const all = readAll(storage, storageKey);
  delete all[sessionKey];
  if (pins.length > 0) all[sessionKey] = [...pins];
  const keys = Object.keys(all);
  for (const key of keys.slice(0, Math.max(0, keys.length - PINS_MAX_SESSIONS))) delete all[key];
  try {
    storage.setItem(storageKey, JSON.stringify(all));
  } catch {
    return;
  }
}
