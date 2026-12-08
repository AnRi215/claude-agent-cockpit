import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "THIRD-PARTY-NOTICES.txt");
const LICENSE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i;
const RULE = "=".repeat(78);
const MIT = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function authorName(author) {
  if (!author) return null;
  const raw = typeof author === "string" ? author : author.name;
  return raw ? raw.replace(/\s*[<(].*$/, "").trim() || null : null;
}

function productionPackages() {
  const text = execFileSync("npm", ["ls", "--omit=dev", "--all", "--parseable"], { cwd: root, encoding: "utf8" });
  const seen = new Map();
  for (const dir of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (resolve(dir) === root) continue;
    const pkgFile = join(dir, "package.json");
    if (!existsSync(pkgFile)) continue;
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
    const key = `${pkg.name}@${pkg.version}`;
    if (seen.has(key)) continue;
    const files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort();
    const texts = files.map((f) => readFileSync(join(dir, f), "utf8").trim());
    seen.set(key, {
      name: pkg.name,
      version: pkg.version,
      license: typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? "UNKNOWN",
      author: authorName(pkg.author),
      homepage: pkg.homepage ?? (typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url) ?? "",
      texts
    });
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function nodeLicense() {
  const url = `https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Node-Lizenz nicht ladbar (${res.status}): ${url}`);
  return (await res.text()).trim();
}

function packageTexts(dir, names) {
  return names.filter((n) => existsSync(join(dir, n))).map((n) => readFileSync(join(dir, n), "utf8").replace(/^\uFEFF/, "").trim());
}

function dotnetComponents() {
  const winApp = join(root, "packaging", "win-app");
  const assetsFile = join(winApp, "obj", "project.assets.json");
  if (!existsSync(assetsFile)) execFileSync("dotnet", ["restore", winApp, "--locked-mode"], { cwd: winApp, stdio: ["ignore", "inherit", "inherit"] });
  const assets = JSON.parse(readFileSync(assetsFile, "utf8"));
  const folder = Object.keys(assets.packageFolders)[0];
  const deps = Object.values(assets.project.frameworks)[0].downloadDependencies ?? [];
  const pinned = (name) => {
    const dep = deps.find((d) => d.name === name);
    const m = dep && /^\[([^,\]]+),\s*\1\]$/.exec(dep.version);
    if (!m) throw new Error(`Keine feste Version fuer ${name} in project.assets.json`);
    return m[1];
  };
  const library = (name) => {
    const key = Object.keys(assets.libraries).find((k) => k.startsWith(`${name}/`));
    if (!key) throw new Error(`${name} fehlt in project.assets.json`);
    return key.slice(name.length + 1);
  };
  const dir = (name, version) => join(folder, name.toLowerCase(), version);
  const runtimeVersion = pinned("Microsoft.NETCore.App.Runtime.win-x64");
  const desktopVersion = pinned("Microsoft.WindowsDesktop.App.Runtime.win-x64");
  const webviewVersion = library("Microsoft.Web.WebView2");
  const runtime = packageTexts(dir("Microsoft.NETCore.App.Runtime.win-x64", runtimeVersion), ["LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"]);
  const host = packageTexts(dir("Microsoft.NETCore.App.Host.win-x64", pinned("Microsoft.NETCore.App.Host.win-x64")), ["LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"]);
  const desktop = packageTexts(dir("Microsoft.WindowsDesktop.App.Runtime.win-x64", desktopVersion), ["LICENSE", "LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"]);
  const webview = packageTexts(dir("Microsoft.Web.WebView2", webviewVersion), ["LICENSE.txt", "NOTICE.txt"]);
  const components = [
    { title: `.NET Runtime ${runtimeVersion} (Microsoft.NETCore.App, win-x64)`, license: "MIT", note: "Self-contained runtime and app host embedded in the Windows exe.", texts: runtime },
    ...(host.join("\n") === runtime.join("\n") ? [] : [{ title: `.NET App Host ${runtimeVersion}`, license: "MIT", note: "Native host of the Windows exe.", texts: host }]),
    { title: `.NET Windows Desktop Runtime ${desktopVersion} (Microsoft.WindowsDesktop.App, Windows Forms)`, license: "MIT", note: "Windows Forms libraries embedded in the Windows exe.", texts: desktop },
    { title: `Microsoft.Web.WebView2 SDK ${webviewVersion}`, license: "BSD-3-Clause", note: "WebView2 SDK (Microsoft.Web.WebView2.Core, WebView2Loader.dll) embedded in the Windows exe. The Microsoft Edge WebView2 Runtime itself is part of Windows and is not bundled.", texts: webview }
  ];
  for (const c of components) if (c.texts.length === 0) throw new Error(`Keine Lizenzdatei gefunden: ${c.title}`);
  return components;
}

const appPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packages = productionPackages();
const missing = packages.filter((p) => p.texts.length === 0);
const node = await nodeLicense();
const dotnet = dotnetComponents();

const lines = [
  `Agent Cockpit ${appPkg.version} - third-party notices`,
  "",
  `Agent Cockpit itself is licensed under ${appPkg.license} (see LICENSE in the source repository).`,
  "The macOS app and the Windows exe bundle the following third-party software,",
  "each under its own license. The Windows exe additionally embeds the .NET runtime",
  "and the WebView2 SDK. The full license texts follow below.",
  "",
  RULE,
  "Summary",
  RULE,
  `Node.js ${process.version}  MIT and others (see below)  https://nodejs.org`,
  ...dotnet.map((c) => `${c.title}  ${c.license}`),
  ...packages.map((p) => `${p.name} ${p.version}  ${p.license}${p.homepage ? `  ${p.homepage.replace(/^git\+/, "").replace(/\.git$/, "")}` : ""}`),
  ""
];

lines.push(RULE, `Node.js ${process.version}`, "Runtime embedded in the macOS app and the Windows exe.", RULE, "", node, "");
for (const c of dotnet) lines.push(RULE, `${c.title} (${c.license})`, c.note, RULE, "", c.texts.join("\n\n"), "");
for (const p of packages) {
  lines.push(RULE, `${p.name} ${p.version} (${p.license})`, RULE, "");
  if (p.texts.length > 0) lines.push(p.texts.join("\n\n"), "");
  else if (p.license === "MIT") lines.push(`No license file is shipped with this package; standard ${p.license} text with the author from its package.json:`, "", MIT(p.author ?? `the ${p.name} authors`), "");
  else lines.push(`No license file is shipped with this package. It is published under ${p.license}.`, "");
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, lines.join("\n"));
console.log(`${out} (${packages.length} Pakete plus Node.js ${process.version} und ${dotnet.length} .NET/WebView2-Komponenten${missing.length ? `; ohne Lizenzdatei: ${missing.map((p) => p.name).join(", ")}` : ""})`);
