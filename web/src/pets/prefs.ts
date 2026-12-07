import { useSyncExternalStore } from "react";

export const PETS_KEY = "cockpit.pets";

const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(PETS_KEY) !== "0";
  } catch {
    return true;
  }
}

let enabled = read();

export function petsEnabled(): boolean {
  return enabled;
}

export function setPetsEnabled(on: boolean): void {
  if (enabled === on) return;
  enabled = on;
  try {
    localStorage.setItem(PETS_KEY, on ? "1" : "0");
  } catch {
    enabled = on;
  }
  for (const l of listeners) l();
}

export function togglePets(): void {
  setPetsEnabled(!enabled);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePetsEnabled(): boolean {
  return useSyncExternalStore(subscribe, petsEnabled);
}
