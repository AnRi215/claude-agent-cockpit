// Tracks whether the last input was a pointer or a navigation key, so focus rings
// can be hidden after mouse use (Chrome and WebKit match :focus-visible on <select>
// even after a click). Letter shortcuts, Enter and Space never count as keyboard
// navigation, so they do not bring a ring back onto the element clicked last.
const NAV_KEYS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

export type InputModality = "pointer" | "keyboard";

export function isNavigationKey(key: string): boolean {
  return NAV_KEYS.has(key);
}

export function inputModality(doc: Document = document): InputModality | null {
  const v = doc.documentElement.dataset.input;
  return v === "pointer" || v === "keyboard" ? v : null;
}

export function startInputModality(doc: Document = document): () => void {
  const root = doc.documentElement;
  const set = (m: InputModality) => {
    if (root.dataset.input !== m) root.dataset.input = m;
  };
  const onPointer = () => set("pointer");
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    if (isNavigationKey(e.key)) set("keyboard");
  };
  doc.addEventListener("pointerdown", onPointer, true);
  doc.addEventListener("keydown", onKey, true);
  return () => {
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("keydown", onKey, true);
  };
}

// After a mouse-driven change a <select> keeps focus, and the app's letter shortcuts
// ignore keys typed in a select. Release focus so shortcuts work again.
export function blurAfterPointer(el: HTMLElement): void {
  if (inputModality(el.ownerDocument) === "pointer") el.blur();
}
