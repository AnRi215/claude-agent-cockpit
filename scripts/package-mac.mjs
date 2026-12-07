import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_NAME, archName, assertNodeVersion, dmgCommands, dmgName, entitlementKeys, entitlementsPlist, foreignDylibs, resolveIdentity,
  infoPlist, isMachO, notarizeCommand, notaryLogCommand, packagingOptions, parseNotaryResult, releaseSteps, signCommands,
  stapleCommands, swiftcCommand, zipCommand, zipName
} from "../packaging/lib.mjs";
import { renderPngs } from "./make-icons.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "mac");
const app = join(out, `${APP_NAME}.app`);
const contents = join(app, "Contents");
const resources = join(contents, "Resources");
const stage = join(root, "tmp", "package-mac-stage");

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"], ...opts });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, { cwd: root, encoding: "utf8" });
}

function machOFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...machOFiles(p));
    else if (entry.isFile()) {
      const fd = openSync(p, "r");
      const head = Buffer.alloc(8);
      const n = readSync(fd, head, 0, 8, 0);
      closeSync(fd);
      if (isMachO(head.subarray(0, n))) found.push(p);
    }
  }
  return found;
}

function notarize(profile, file) {
  const [cmd, args] = notarizeCommand(profile, file);
  console.log(`Notarisierung: ${file}`);
  let text;
  try {
    text = execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  } catch (err) {
    text = String(err.stdout ?? "");
    if (!text.includes("{")) throw err;
  }
  const result = parseNotaryResult(text);
  if (!result.accepted) {
    if (result.id) {
      const [lcmd, largs] = notaryLogCommand(profile, result.id);
      try { run(lcmd, largs); } catch {}
    }
    throw new Error(`Notarisierung abgelehnt: ${result.status} (${result.id})`);
  }
  console.log(`Notarisierung angenommen: ${result.id}`);
}

if (process.platform !== "darwin") throw new Error("package:mac laeuft nur auf macOS");
assertNodeVersion(process.version);
const options = packagingOptions(process.env);
const signingIdentity = options.identity ? resolveIdentity(capture("security", ["find-identity", "-v", "-p", "codesigning"]), options.identity) : null;
if (options.identity && !signingIdentity) {
  throw new Error(`Signatur-Identitaet nicht im Schluesselbund: ${options.identity}`);
}
const arch = archName(process.arch);
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const dylibs = foreignDylibs(capture("otool", ["-L", process.execPath]));
if (dylibs.length > 0) throw new Error(`Node-Binary ist nicht eigenstaendig, nutzt: ${dylibs.join(", ")}`);

run("npm", ["run", "build"]);

rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(join(resources, "app"), { recursive: true });
mkdirSync(stage, { recursive: true });

copyFileSync(join(root, "package.json"), join(stage, "package.json"));
copyFileSync(join(root, "package-lock.json"), join(stage, "package-lock.json"));
run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], { cwd: stage });

cpSync(join(stage, "node_modules"), join(resources, "app", "node_modules"), { recursive: true });
cpSync(join(root, "dist", "server"), join(resources, "app", "dist", "server"), { recursive: true });
cpSync(join(root, "dist", "web"), join(resources, "app", "dist", "web"), { recursive: true });
copyFileSync(join(root, "package.json"), join(resources, "app", "package.json"));
rmSync(join(resources, "app", "node_modules", ".package-lock.json"), { force: true });
rmSync(join(resources, "app", "node_modules", ".bin"), { recursive: true, force: true });

copyFileSync(process.execPath, join(resources, "node"));
chmodSync(join(resources, "node"), 0o755);

copyFileSync(join(root, "packaging", "launcher.sh"), join(resources, "launcher.sh"));
chmodSync(join(resources, "launcher.sh"), 0o755);
run(...swiftcCommand({ arch: process.arch, source: join(root, "packaging", "mac-app", "main.swift"), output: join(contents, "MacOS", "agent-cockpit") }));
writeFileSync(join(contents, "Info.plist"), infoPlist({ version: pkg.version }));
writeFileSync(join(contents, "PkgInfo"), "APPL????");

const iconset = join(stage, "AppIcon.iconset");
mkdirSync(iconset, { recursive: true });
const sizes = [16, 32, 64, 128, 256, 512, 1024];
await renderPngs(sizes.map((s) => [s, join(stage, `raw-${s}.png`)]));
const names = {
  "icon_16x16.png": 16, "icon_16x16@2x.png": 32, "icon_32x32.png": 32, "icon_32x32@2x.png": 64,
  "icon_128x128.png": 128, "icon_128x128@2x.png": 256, "icon_256x256.png": 256, "icon_256x256@2x.png": 512,
  "icon_512x512.png": 512, "icon_512x512@2x.png": 1024
};
for (const [name, size] of Object.entries(names)) copyFileSync(join(stage, `raw-${size}.png`), join(iconset, name));
run("iconutil", ["-c", "icns", iconset, "-o", join(resources, "AppIcon.icns")]);

const zip = join(out, zipName(process.arch));
const dmg = join(out, dmgName(process.arch));
const nodeBin = join(resources, "node");
const entitlements = join(stage, "node.entitlements");
writeFileSync(entitlements, entitlementsPlist(entitlementKeys(process.arch)));
const makeZip = () => {
  rmSync(zip, { force: true });
  run(...zipCommand(app, zip));
  if (!existsSync(zip)) throw new Error("zip fehlt");
};

for (const step of releaseSteps(options)) {
  if (step === "sign") {
    const nested = machOFiles(resources);
    for (const [cmd, args] of signCommands({ identity: signingIdentity, app, nested, executables: [nodeBin], entitlements })) run(cmd, args);
  } else if (step === "zip" || step === "rezip") {
    makeZip();
  } else if (step === "notarize-zip") {
    notarize(options.notaryProfile, zip);
  } else if (step === "staple-app") {
    for (const [cmd, args] of stapleCommands(app)) run(cmd, args);
  } else if (step === "dmg") {
    const dmgDir = join(stage, "dmg");
    mkdirSync(dmgDir, { recursive: true });
    run("ditto", [app, join(dmgDir, `${APP_NAME}.app`)]);
    symlinkSync("/Applications", join(dmgDir, "Programme"));
    for (const [cmd, args] of dmgCommands({ identity: signingIdentity, srcDir: dmgDir, dmg })) run(cmd, args);
  } else if (step === "notarize-dmg") {
    notarize(options.notaryProfile, dmg);
  } else if (step === "staple-dmg") {
    for (const [cmd, args] of stapleCommands(dmg)) run(cmd, args);
  } else if (step === "assess") {
    try {
      run("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
    } catch {
      console.warn("Warnung: spctl-Pruefung der App fehlgeschlagen");
    }
  }
}

rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const mb = (p) => (statSync(p).size / 1048576).toFixed(1);
const signedAs = options.identity ? options.identity : "ad-hoc";
const notarized = options.notaryProfile ? ", notarisiert" : "";
console.log(`${app}\n${zip} (${mb(zip)} MB, ${arch}, Node ${process.version}, Signatur ${signedAs}${notarized})`);
if (options.dmg) console.log(`${dmg} (${mb(dmg)} MB)`);
