import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { isTypingTarget } from "../shortcuts";
import { useCockpit } from "../store";
import { PetEngine } from "./engine";
import { feedOpen, setFeedOpen, toggleFeed, togglePets, useFeedOpen, usePetsEnabled } from "./prefs";

const closeFeed = () => setFeedOpen(false);

function PetCanvas({ leaving, feeding, onGone }: { leaving: boolean; feeding: boolean; onGone: () => void }) {
  const st = useCockpit();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PetEngine | null>(null);
  const goneRef = useRef(onGone);
  goneRef.current = onGone;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new PetEngine(canvas);
    engineRef.current = engine;
    engine.start();
    return () => {
      engine.stop();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setAgents(st.agents, st.master, st.clockOffset);
  }, [st.agents, st.master, st.clockOffset]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (leaving) engine.leave(() => goneRef.current());
    else engine.cancelLeave();
  }, [leaving]);

  useEffect(() => {
    engineRef.current?.setFeed(feeding && !leaving, closeFeed);
  }, [feeding, leaving]);

  return <canvas ref={canvasRef} className="pet-canvas" data-testid="pet-canvas" aria-hidden="true" />;
}

export function Pets() {
  const enabled = usePetsEnabled();
  const feeding = useFeedOpen();
  const [mounted, setMounted] = useState(enabled);
  if (enabled && !mounted) setMounted(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!feedOpen() || e.defaultPrevented) return;
        setFeedOpen(false);
        e.preventDefault();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "p") togglePets();
      else if (key === "y") toggleFeed();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return mounted ? <PetCanvas leaving={!enabled} feeding={feeding} onGone={() => setMounted(false)} /> : null;
}

export function PetToggle() {
  const t = useT();
  const enabled = usePetsEnabled();
  return (
    <button type="button" className="key" data-key="p" data-testid="pet-toggle" aria-label="Pets" aria-pressed={enabled} aria-keyshortcuts="p" title={t("pets.title")} onClick={togglePets}>
      pets
    </button>
  );
}

/* Toolbar button for "y": opens and closes the bowl, and turns the pets on when they are off. */
export function FeedToggle() {
  const t = useT();
  const open = useFeedOpen();
  return (
    <button type="button" className="key" data-key="y" data-testid="feed-toggle" aria-label={t("key.feed")} aria-pressed={open} aria-keyshortcuts="y" title={t("header.keyHint", { label: t("key.feed"), key: "y" })} onClick={toggleFeed}>
      {t("header.feed")}
    </button>
  );
}
