import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";
import * as ResEdit from "resedit";
import {
  APP_NAME, assertNodeVersion, expectedSha256, icoFromPngs, nodeWinDist, seaConfig, webAssetKeys, winArchName, winExeName, winVersionParts
} from "../packaging/lib.mjs";
import { renderPngs } from "./make-icons.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arch = winArchName(process.env.COCKPIT_WIN_ARCH ?? "x64");
const out = join(root, "dist", "win");
const stage = join(root, "tmp", "package-win-stage");
const cache = join(root, "tmp", "node-dist");
const exe = join(out, winExeName(arch));
const LANG = 1033;
const CODEPAGE = 1200;

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"], ...opts });
}

function listFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(p));
    else if (entry.isFile()) found.push(p);
  }
  return found;
}

async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

async function windowsNode() {
  const dist = nodeWinDist(process.version, arch);
  mkdirSync(cache, { recursive: true });
  const zip = join(cache, dist.zipName);
  const sums = join(cache, `SHASUMS256-${process.version}.txt`);
  if (!existsSync(sums)) await download(dist.sumsUrl, sums);
  const expected = expectedSha256(readFileSync(sums, "utf8"), dist.zipName);
  if (!expected) throw new Error(`Keine Pruefsumme fuer ${dist.zipName}`);
  const hashOf = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
  if (!existsSync(zip) || hashOf(zip) !== expected) {
    console.log(`Lade ${dist.zipUrl}`);
    await download(dist.zipUrl, zip);
    if (hashOf(zip) !== expected) throw new Error(`Pruefsumme stimmt nicht: ${dist.zipName}`);
  }
  run("tar", ["-xf", zip, "-C", stage, dist.member]);
  return join(stage, ...dist.member.split("/"));
}

function brand(nodeExe, ico, version, target) {
  const pe = ResEdit.NtExecutable.from(readFileSync(nodeExe), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);

  const icon = ResEdit.Data.IconFile.from(ico);
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups[0]?.id ?? 1;
  const groupLang = groups[0]?.lang ?? LANG;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, groupLang, icon.icons.map((i) => i.data));

  const parts = winVersionParts(version);
  const infos = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = infos[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  const lang = vi.getAllLanguagesForStringValues()[0] ?? { lang: LANG, codepage: CODEPAGE };
  vi.setFileVersion(...parts, lang.lang);
  vi.setProductVersion(...parts, lang.lang);
  vi.setStringValues(lang, {
    CompanyName: APP_NAME,
    FileDescription: APP_NAME,
    ProductName: APP_NAME,
    InternalName: "agent-cockpit",
    OriginalFilename: winExeName(arch),
    FileVersion: version,
    ProductVersion: version,
    LegalCopyright: "Copyright (C) 2026 AnRi215. AGPL-3.0-only. Includes Node.js (MIT)."
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  writeFileSync(target, Buffer.from(pe.generate()));
}

function verify(file) {
  const pe = ResEdit.NtExecutable.from(readFileSync(file), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  const blob = res.entries.find((e) => e.type === 10 && e.id === "NODE_SEA_BLOB");
  if (!blob) throw new Error("NODE_SEA_BLOB fehlt in der Exe");
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  const leaked = Buffer.from(blob.bin).includes(Buffer.from(root));
  if (leaked) throw new Error(`Lokaler Pfad im SEA-Blob: ${root}`);
  return { blobBytes: blob.bin.byteLength, product: vi?.getStringValues(vi.getAllLanguagesForStringValues()[0])?.ProductName };
}

assertNodeVersion(process.version);
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

run("npm", ["run", "build"]);

rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
mkdirSync(out, { recursive: true });
mkdirSync(stage, { recursive: true });

const bundle = join(stage, "cockpit.cjs");
await build({
  input: join(root, "packaging", "win-entry.mjs"),
  platform: "node",
  logLevel: "warn",
  output: { file: bundle, format: "cjs", codeSplitting: false }
});

const webRoot = join(root, "dist", "web");
const webFiles = webAssetKeys(listFiles(webRoot).map((f) => relative(webRoot, f)));
const manifest = join(stage, "web-files.json");
writeFileSync(manifest, JSON.stringify(webFiles));
const assets = { "web-files.json": manifest };
for (const rel of webFiles) assets[`web/${rel}`] = join(webRoot, ...rel.split("/"));

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => [s, join(stage, `icon-${s}.png`)]);
await renderPngs(pngs);
const ico = icoFromPngs(pngs.map(([s, f]) => [s, readFileSync(f)]));

const nodeExe = await windowsNode();
const branded = join(stage, "base.exe");
brand(nodeExe, ico, pkg.version, branded);

const config = join(stage, "sea-config.json");
writeFileSync(config, JSON.stringify(seaConfig({ main: "cockpit.cjs", output: exe, executable: "base.exe", assets }), null, 2));
run(process.execPath, ["--build-sea", "sea-config.json"], { cwd: stage });

const info = verify(exe);
rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const mb = (statSync(exe).size / 1048576).toFixed(1);
console.log(`${exe} (${mb} MB, win-${arch}, Node ${process.version}, ${info.product} ${pkg.version}, ${webFiles.length} Web-Dateien)`);
