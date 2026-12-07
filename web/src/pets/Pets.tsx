import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { useCockpit } from "../store";
import { PetEngine } from "./engine";
import { togglePets, usePetsEnabled } from "./prefs";

function PetCanvas({ leaving, onGone }: { leaving: boolean; onGone: () => void }) {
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

  return <canvas ref={canvasRef} className="pet-canvas" data-testid="pet-canvas" aria-hidden="true" />;
}

export function Pets() {
  const enabled = usePetsEnabled();
  const [mounted, setMounted] = useState(enabled);
  if (enabled && !mounted) setMounted(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || target?.closest("select, input, textarea, [contenteditable]")) return;
      if (e.key.toLowerCase() !== "p") return;
      togglePets();
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return mounted ? <PetCanvas leaving={!enabled} onGone={() => setMounted(false)} /> : null;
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
