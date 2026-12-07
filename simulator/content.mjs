export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const pick = (rng, list) => list[Math.floor(rng() * list.length)];
export const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
export const randRange = (rng, min, max) => min + rng() * (max - min);

export function hex(rng, length) {
  let out = "";
  for (let i = 0; i < length; i++) out += Math.floor(rng() * 16).toString(16);
  return out;
}

export function uuidV4(rng) {
  const chars = hex(rng, 32).split("");
  chars[12] = "4";
  chars[16] = "89ab"[Math.floor(rng() * 4)];
  const s = chars.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

export const encodeProjectDir = (cwd) => cwd.replace(/[/.]/g, "-");

export const PROJECTS = {
  "alpha-shop": {
    cwd: "/work/alpha-shop",
    files: [
      "src/payment/checkout.ts",
      "src/payment/refund.ts",
      "src/cart/cart-service.ts",
      "src/inventory/stock.ts",
      "src/api/orders.ts",
      "src/ui/ProductList.tsx",
      "src/auth/session.ts",
      "tests/checkout.test.ts"
    ],
    topics: ["Zahlungsabwicklung", "Warenkorb", "Lagerbestand", "Bestellungen", "checkout flow", "discount rules"],
    symbols: ["calculateTotal", "reserveStock", "applyDiscount", "createOrder", "PaymentGateway"]
  },
  "beta-api": {
    cwd: "/work/beta-api",
    files: [
      "src/routes/users.ts",
      "src/routes/billing.ts",
      "src/middleware/rate-limit.ts",
      "src/db/schema.ts",
      "src/db/migrations/0042_add_index.sql",
      "src/auth/token.ts",
      "src/services/mailer.ts",
      "docs/openapi.yaml"
    ],
    topics: ["Authentifizierung", "Ratenbegrenzung", "Datenbankschema", "endpoint coverage", "error contracts", "Migrationen"],
    symbols: ["verifyToken", "rateLimit", "runMigration", "serializeUser", "InvoiceService"]
  },
  "gamma-tools": {
    cwd: "/work/gamma-tools",
    files: [
      "bin/gamma.js",
      "lib/build.js",
      "lib/config-loader.js",
      "lib/plugins/minify.js",
      "scripts/release.sh",
      "test/build.test.js",
      "README.md"
    ],
    topics: ["Build-Skript", "Konfigurationsdateien", "plugin loading", "release automation", "CLI arguments"],
    symbols: ["loadConfig", "runBuild", "resolvePlugin", "parseArgs", "bumpVersion"]
  }
};

const DE = [
  "Analysiere {f} auf Fehlerbehandlung",
  "Ich lese {f} und prüfe die Grenzfälle.",
  "Die Funktion {sym} in {f} validiert die Eingabe nicht vollständig, ich ergänze einen Test.",
  "Suche nach Verwendungen von {sym} im Verzeichnis {d}.",
  "Ergebnis: {n} Treffer in {m} Dateien, keine Auffälligkeiten bei Größen über 2 µs.",
  "Zwischenstand:\n- {f} geprüft\n- {f2} noch offen\n- Nächster Schritt: Tests für {sym} ausführen",
  "Das sieht gut aus. Jetzt vergleiche ich {f} mit {f2}, weil dort dieselbe Logik doppelt vorkommt.",
  "Fehlerfall gefunden → {sym} gibt bei leerer Liste undefined zurück. Das behebe ich gleich.",
  "Kurzer Check der Abhängigkeiten für {t}.",
  "Ich fasse die Änderungen zusammen:\n1. Eingabevalidierung in {f}\n2. Neuer Test für {sym}\n3. Doku in {f2} angepasst\nAlles zusammen ist rückwärtskompatibel."
];

const EN = [
  "Reading {f} to understand the retry logic.",
  "Found {n} call sites of {sym}; checking whether each handles null.",
  "The handler in {f} swallows errors silently. Proposing a fix.",
  "Comparing {f} and {f2} — they diverge in how timeouts are applied.",
  "Next I will run the suite for {t} and look at the failing cases.",
  "Plan:\n- inspect {f}\n- trace {sym} through {d}\n- write a regression test",
  "Looks consistent so far. One remaining question is whether {sym} is idempotent.",
  "Done with the first pass over {t}, collecting notes for the summary."
];

const SHORT = [
  "Prüfe {f}",
  "Checking {f}",
  "Lese {f2}",
  "Scanning {d}",
  "{sym} gefunden",
  "Notiere Befund zu {t}",
  "OK, weiter mit {f}"
];

export const CHAOS_TEXTS = [
  "Rendering <script>alert(1)</script> inside <b>bold</b> & &amp; &lt;tag&gt; \"quotes\" 'single'",
  "<img src=x onerror=alert(1)> und </div></span> offene Tags & Entities: &amp;amp; &#x3C;script&#x3E;",
  "Template literal ${process.env.SECRET} and `backticks` and {{constructor.constructor('alert(1)')()}}",
  "Zeilen mit Steuerzeichen\tTab und \\n literal, sowie Umlaute ÄÖÜ äöü ß und Emoji-ähnliche Zeichen ✓ ✗ → ★"
];

function fill(template, rng, proj) {
  const f = pick(rng, proj.files);
  const f2 = pick(rng, proj.files);
  return template
    .replaceAll("{f2}", f2)
    .replaceAll("{f}", f)
    .replaceAll("{sym}", pick(rng, proj.symbols))
    .replaceAll("{t}", pick(rng, proj.topics))
    .replaceAll("{d}", f.split("/").slice(0, -1).join("/") || ".")
    .replaceAll("{n}", String(randInt(rng, 2, 40)))
    .replaceAll("{m}", String(randInt(rng, 1, 9)));
}

export function narration(rng, proj, short = false) {
  if (short) return fill(pick(rng, SHORT), rng, proj);
  return fill(pick(rng, rng() < 0.6 ? DE : EN), rng, proj);
}

export function describeTask(rng, proj, index) {
  const topic = pick(rng, proj.topics);
  const verbs = ["Analyse", "Review", "Audit", "Inspect", "Prüfung", "Survey"];
  return `${pick(rng, verbs)} ${topic} #${index + 1}`;
}

export function promptText(rng, proj, description) {
  const f = pick(rng, proj.files);
  return `${description}. Untersuche ${f} und die angrenzenden Module in ${proj.cwd}. Berichte kurz, was du findest, und nenne offene Fragen.`;
}

export function summaryText(rng, proj, failed) {
  const f = pick(rng, proj.files);
  if (failed) return `Abbruch: Zugriff auf ${f} nicht möglich, mehrere Tool-Aufrufe sind fehlgeschlagen.`;
  return pick(rng, [
    `Zusammenfassung: ${f} geprüft, zwei Randfälle ohne Test gefunden, Vorschlag liegt vor.`,
    `Summary: reviewed ${f} and its callers, no blocking issues, three small cleanups suggested.`,
    `Fertig. Befund:\n- ${f} behandelt Fehler uneinheitlich\n- Tests decken den Fehlerpfad nicht ab\nEmpfehlung: gemeinsame Fehlerklasse einführen.`
  ]);
}

const COMMANDS = [
  ["npm test -- --run", "Run unit tests"],
  ["git log --oneline -n 5", "Show recent commits"],
  ["ls -la src", "List source directory"],
  ["npx tsc --noEmit", "Type check project"],
  ["grep -rn TODO src | head -20", "List open TODO markers"]
];

const BASH_OUT = ["12 passed, 0 failed", "a1b2c3d fix: handle empty cart\n9f8e7d6 chore: bump deps", "total 48\ndrwxr-xr-x  8 sim sim  256 src", "Found 0 errors.", "src/cart/cart-service.ts:31: // TODO retry"];

export function makeToolCall(rng, proj, agentType, { webBias = 0 } = {}) {
  const file = pick(rng, proj.files);
  const abs = `${proj.cwd}/${file}`;
  const sym = pick(rng, proj.symbols);
  const slug = `${pick(rng, ["guide", "reference", "changelog", "faq"])}-${randInt(rng, 1, 99)}`;
  if (agentType === "web-fetch" || rng() < webBias) {
    return {
      name: "WebFetch",
      input: { url: `https://example.invalid/docs/${slug}`, prompt: `Summarize section about ${sym}` },
      result: `Synthetic page ${slug}: ${sym} is described with two examples and a note about error handling.`
    };
  }
  const explore = agentType === "Explore";
  const roll = rng() * (explore ? 58 : 100);
  if (roll < 30) {
    return {
      name: "Read",
      input: { file_path: abs },
      result: `1\texport function ${sym}(input) {\n2\t  if (!input) return null;\n3\t  return input.value;\n4\t}`
    };
  }
  if (roll < 50) {
    return {
      name: "Grep",
      input: { pattern: sym, path: `${proj.cwd}/src` },
      result: `${file}:${randInt(rng, 3, 120)}:${sym}(payload)\n${pick(rng, proj.files)}:${randInt(rng, 3, 120)}:import { ${sym} }`
    };
  }
  if (roll < 58) {
    return { name: "Glob", input: { pattern: "src/**/*.ts" }, result: proj.files.slice(0, 4).join("\n") };
  }
  if (roll < 78) {
    const [command, description] = pick(rng, COMMANDS);
    return { name: "Bash", input: { command, description }, result: pick(rng, BASH_OUT) };
  }
  if (roll < 93) {
    return {
      name: "Edit",
      input: { file_path: abs, old_string: "return total;", new_string: "return Math.max(total, 0);" },
      result: `The file ${abs} has been updated.`
    };
  }
  return {
    name: "TodoWrite",
    input: { todos: [{ content: `Check ${sym}`, status: "in_progress", activeForm: `Checking ${sym}` }] },
    result: "Todos have been modified successfully."
  };
}

export function longBashCall() {
  return {
    name: "Bash",
    input: { command: "npm run test:e2e -- --run", description: "Run full end-to-end suite" },
    result: "48 passed, 0 failed (e2e)"
  };
}

export function errorResult(rng, proj) {
  const f = pick(rng, proj.files);
  return pick(rng, [
    `Error: ENOENT: no such file or directory, open '${proj.cwd}/${f}'`,
    "Command failed with exit code 1",
    "Error: request failed with status 503"
  ]);
}
