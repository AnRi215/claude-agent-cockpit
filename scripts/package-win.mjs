import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, inflateRawSync } from "node:zlib";
import { build } from "rolldown";
import * as ResEdit from "resedit";
import {
  APP_NAME, WIN_APP_COPYRIGHT, WIN_SERVER_COPYRIGHT, WIN_SERVER_EXE, assertNodeVersion, bundleEntryData, dotnetEnv, dotnetPublishArgs,
  expectedSha256, findLeaks, icoFromPngs, leakNeedles, nodeWinDist, parseBundle, peInfo, seaConfig, webAssetKeys, winArchName, winExeName,
  winResFile, winVersionParts
} from "../packaging/lib.mjs";
import { renderPngs } from "./make-icons.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arch = winArchName(process.env.COCKPIT_WIN_ARCH ?? "x64");
const out = join(root, "dist", "win");
const stage = join(root, "tmp", "package-win-stage");
const cache = join(root, "tmp", "node-dist");
const winApp = join(root, "packaging", "win-app");
const exe = join(out, winExeName(arch));
const serverExe = join(stage, WIN_SERVER_EXE);
const LANG = 1033;
const CODEPAGE = 1200;
const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const SUBSYSTEM_GUI = 2;
const SUBSYSTEM_CONSOLE = 3;
const needles = leakNeedles(root, homedir());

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

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

function dotnetVersion() {
  try {
    return execFileSync("dotnet", ["--version"], { cwd: winApp, encoding: "utf8" }).trim();
  } catch {
    throw new Error("dotnet nicht gefunden. Fuer das Windows-Fenster wird das .NET SDK 11 gebraucht.");
  }
}

async function windowsNode() {
  const dist = nodeWinDist(process.version, arch);
  mkdirSync(cache, { recursive: true });
  const zip = join(cache, dist.zipName);
  const sums = join(cache, `SHASUMS256-${process.version}.txt`);
  if (!existsSync(sums)) await download(dist.sumsUrl, sums);
  const expected = expectedSha256(readFileSync(sums, "utf8"), dist.zipName);
  if (!expected) throw new Error(`Keine Pruefsumme fuer ${dist.zipName}`);
  if (!existsSync(zip) || sha256(readFileSync(zip)) !== expected) {
    console.log(`Lade ${dist.zipUrl}`);
    await download(dist.zipUrl, zip);
    if (sha256(readFileSync(zip)) !== expected) throw new Error(`Pruefsumme stimmt nicht: ${dist.zipName}`);
  }
  run("tar", ["-xf", zip, "-C", stage, dist.member]);
  return join(stage, ...dist.member.split("/"));
}

function versionStrings(version, description, original, internal, copyright) {
  return {
    CompanyName: APP_NAME,
    FileDescription: description,
    ProductName: APP_NAME,
    InternalName: internal,
    OriginalFilename: original,
    FileVersion: version,
    ProductVersion: version,
    LegalCopyright: copyright
  };
}

function brandServer(nodeExe, ico, version, target) {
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
  vi.setStringValues(lang, versionStrings(version, `${APP_NAME} Server`, WIN_SERVER_EXE, "agent-cockpit-server", WIN_SERVER_COPYRIGHT));
  vi.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  writeFileSync(target, Buffer.from(pe.generate()));
}

function appResources(ico, version, manifest) {
  const entries = [];
  const icon = ResEdit.Data.IconFile.from(ico);
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(entries, 1, LANG, icon.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.createEmpty();
  vi.lang = LANG;
  vi.fixedInfo.fileOS = 0x40004;
  vi.fixedInfo.fileType = 1;
  vi.setFileVersion(...winVersionParts(version), LANG);
  vi.setProductVersion(...winVersionParts(version), LANG);
  vi.setStringValues({ lang: LANG, codepage: CODEPAGE }, versionStrings(version, APP_NAME, winExeName(arch), "agent-cockpit", WIN_APP_COPYRIGHT));
  vi.outputToResourceEntries(entries);
  entries.push({ type: 24, id: 1, lang: LANG, codepage: 0, bin: manifest });
  return winResFile(entries);
}

function assertNoLeaks(buf, what) {
  const found = findLeaks(buf, needles);
  if (found.length > 0) throw new Error(`Lokaler Pfad in ${what}: ${found.join(", ")}`);
}

function verifyServer(file) {
  const bin = readFileSync(file);
  const pe = ResEdit.NtExecutable.from(bin, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  const blob = res.entries.find((e) => e.type === 10 && e.id === "NODE_SEA_BLOB");
  if (!blob) throw new Error("NODE_SEA_BLOB fehlt in der Server-Exe");
  assertNoLeaks(Buffer.from(blob.bin), "SEA-Blob");
  assertNoLeaks(bin, "Server-Exe");
  const info = peInfo(bin);
  if (info.machine !== IMAGE_FILE_MACHINE_AMD64 || info.subsystem !== SUBSYSTEM_CONSOLE) throw new Error(`Server-Exe: unerwarteter PE-Kopf ${JSON.stringify(info)}`);
  return { bin, blobBytes: blob.bin.byteLength };
}

function verifyApp(file, payload, version) {
  const bin = readFileSync(file);
  const info = peInfo(bin);
  if (info.machine !== IMAGE_FILE_MACHINE_AMD64 || !info.pe32plus) throw new Error(`Keine x64-Exe: ${JSON.stringify(info)}`);
  if (info.subsystem !== SUBSYSTEM_GUI) throw new Error(`Exe ist keine GUI-Anwendung (Subsystem ${info.subsystem})`);

  const pe = ResEdit.NtExecutable.from(bin, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  if (!res.entries.some((e) => e.type === 14)) throw new Error("Icon fehlt in der Exe");
  if (!res.entries.some((e) => e.type === 24)) throw new Error("Manifest fehlt in der Exe");
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  const strings = vi?.getStringValues(vi.getAllLanguagesForStringValues()[0]) ?? {};
  if (strings.ProductName !== APP_NAME || strings.FileVersion !== version || strings.LegalCopyright !== WIN_APP_COPYRIGHT) {
    throw new Error(`Versionsinfo der Exe stimmt nicht: ${JSON.stringify(strings)}`);
  }

  assertNoLeaks(bin, "Exe");
  const bundle = parseBundle(bin);
  let carrier = null;
  for (const entry of bundle.files) {
    const data = bundleEntryData(bin, entry, inflateRawSync);
    assertNoLeaks(data, `Bundle-Eintrag ${entry.path}`);
    if (entry.path === "AgentCockpit.dll") carrier = data;
  }
  if (!carrier) throw new Error("AgentCockpit.dll fehlt im Bundle");
  if (!carrier.includes(payload)) throw new Error("Server-Payload in AgentCockpit.dll stimmt nicht mit der geprueften Server-Exe ueberein");
  const loader = bundle.files.find((f) => f.path.endsWith("WebView2Loader.dll"));
  if (!loader) throw new Error("WebView2Loader.dll fehlt im Bundle");
  return { files: bundle.files.length, product: strings.ProductName };
}

assertNodeVersion(process.version);
const sdk = dotnetVersion();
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
brandServer(nodeExe, ico, pkg.version, branded);

const config = join(stage, "sea-config.json");
writeFileSync(config, JSON.stringify(seaConfig({ main: "cockpit.cjs", output: WIN_SERVER_EXE, executable: "base.exe", assets }), null, 2));
run(process.execPath, ["--build-sea", "sea-config.json"], { cwd: stage });
const server = verifyServer(serverExe);

const payloadFile = join(stage, "server.exe.gz");
const payload = gzipSync(server.bin, { level: 9 });
writeFileSync(payloadFile, payload);
const icoFile = join(stage, "app.ico");
writeFileSync(icoFile, ico);
const resFile = join(stage, "app.res");
writeFileSync(resFile, appResources(ico, pkg.version, readFileSync(join(winApp, "app.manifest"))));

const publishDir = join(stage, "publish");
run("dotnet", dotnetPublishArgs({ project: join(winApp, "AgentCockpit.csproj"), output: publishDir, version: pkg.version, arch }), {
  cwd: winApp,
  env: { ...process.env, ...dotnetEnv({ payload: payloadFile, sha256: sha256(server.bin), size: server.bin.length, icon: icoFile, res: resFile }) }
});
copyFileSync(join(publishDir, "AgentCockpit.exe"), exe);

const info = verifyApp(exe, payload, pkg.version);
rmSync(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const mb = (n) => (n / 1048576).toFixed(1);
console.log(
  `${relative(root, exe)} (${mb(statSync(exe).size)} MB, win-${arch}, WebView2-Fenster, .NET SDK ${sdk}, ${info.files} Bundle-Dateien; ` +
  `Server ${mb(server.bin.length)} MB mit Node ${process.version}, gepackt ${mb(payload.length)} MB, ${webFiles.length} Web-Dateien; ${info.product} ${pkg.version})`
);
