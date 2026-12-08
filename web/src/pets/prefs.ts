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
  if (!on) setFeedOpen(false);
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

/* The bowl is not persisted: a reload starts with it closed. */
let feeding = false;
const feedListeners = new Set<() => void>();

export function feedOpen(): boolean {
  return feeding;
}

export function setFeedOpen(open: boolean): void {
  if (feeding === open) return;
  feeding = open;
  for (const l of feedListeners) l();
}

/* "y" and the feed button: opening the bowl also brings the pets back. */
export function toggleFeed(): void {
  if (!enabled) {
    setPetsEnabled(true);
    setFeedOpen(true);
    return;
  }
  setFeedOpen(!feeding);
}

function subscribeFeed(listener: () => void): () => void {
  feedListeners.add(listener);
  return () => feedListeners.delete(listener);
}

export function useFeedOpen(): boolean {
  return useSyncExternalStore(subscribeFeed, feedOpen);
}
