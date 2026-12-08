export const APP_NAME = "Agent Cockpit";
export const BUNDLE_ID = "local.agentcockpit";
export const MIN_NODE_MAJOR = 22;
export const MIN_MACOS = "12.0";

export function archName(arch) {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x64";
  throw new Error(`Nicht unterstuetzte Architektur: ${arch}`);
}

export function nodeMajor(version) {
  const m = /^v?(\d+)\./.exec(version);
  if (!m) throw new Error(`Ungueltige Node-Version: ${version}`);
  return Number(m[1]);
}

export function assertNodeVersion(version) {
  if (nodeMajor(version) < MIN_NODE_MAJOR) {
    throw new Error(`Node ${MIN_NODE_MAJOR} oder neuer erforderlich, gefunden: ${version}`);
  }
}

export function foreignDylibs(otoolOutput) {
  return otoolOutput
    .split("\n")
    .slice(1)
    .map((l) => l.trim().split(" ")[0])
    .filter((p) => p.length > 0 && !p.startsWith("/System/") && !p.startsWith("/usr/lib/"));
}

export function zipName(arch) {
  return `Agent-Cockpit-mac-${archName(arch)}.zip`;
}

export function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function infoPlist({ version, executable = "agent-cockpit", icon = "AppIcon" }) {
  const entries = [
    ["CFBundleName", APP_NAME],
    ["CFBundleDisplayName", APP_NAME],
    ["CFBundleIdentifier", BUNDLE_ID],
    ["CFBundleExecutable", executable],
    ["CFBundleIconFile", icon],
    ["CFBundlePackageType", "APPL"],
    ["LSApplicationCategoryType", "public.app-category.developer-tools"],
    ["CFBundleShortVersionString", version],
    ["CFBundleVersion", version],
    ["LSMinimumSystemVersion", MIN_MACOS]
  ];
  const body = entries.map(([k, v]) => `  <key>${k}</key>\n  <string>${xmlEscape(v)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
`;
}

export function iconSvg(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024"><rect width="1024" height="1024" rx="228" fill="#1f1e1d"/><g fill="#d97757">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path transform="rotate(${a} 512 512)" d="M512 512C478 452 452 352 470 262C478 224 494 196 512 196C530 196 546 224 554 262C572 352 546 452 512 512Z"/>`).join("")}</g></svg>`;
}

const ENTITLEMENTS = {
  arm64: ["com.apple.security.cs.allow-jit"],
  x64: ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory"]
};

const NOT_DEVELOPER_ID = /^(Apple Development|Apple Distribution|Mac Developer|3rd Party Mac Developer|iPhone Developer|iPhone Distribution)\b/;

export function swiftTarget(arch) {
  return `${archName(arch) === "x64" ? "x86_64" : "arm64"}-apple-macos${MIN_MACOS}`;
}

export function swiftcCommand({ arch, source, output }) {
  return ["xcrun", ["swiftc", "-swift-version", "5", "-O", "-target", swiftTarget(arch), "-o", output, source]];
}

export function dmgName(arch) {
  return `Agent-Cockpit-mac-${archName(arch)}.dmg`;
}

export function entitlementKeys(arch) {
  return [...ENTITLEMENTS[archName(arch)]];
}

export function entitlementsPlist(keys) {
  const body = keys.map((k) => `  <key>${xmlEscape(k)}</key>\n  <true/>\n`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}</dict>
</plist>
`;
}

export function packagingOptions(env) {
  const identity = (env.COCKPIT_SIGN_IDENTITY ?? "").trim() || null;
  const notaryProfile = (env.COCKPIT_NOTARY_PROFILE ?? "").trim() || null;
  const dmg = env.COCKPIT_DMG === "1";
  if (notaryProfile && !identity) {
    throw new Error("COCKPIT_NOTARY_PROFILE braucht COCKPIT_SIGN_IDENTITY (Developer ID Application)");
  }
  if (notaryProfile && (identity === "-" || NOT_DEVELOPER_ID.test(identity))) {
    throw new Error(`Notarisierung braucht ein Zertifikat "Developer ID Application", nicht "${identity}"`);
  }
  return { identity, notaryProfile, dmg };
}

export function resolveIdentity(findIdentityOutput, identity) {
  if (identity === "-" || /^[0-9A-F]{40}$/i.test(identity)) {
    if (identity === "-") return identity;
    return findIdentityOutput.toUpperCase().includes(identity.toUpperCase()) ? identity.toUpperCase() : null;
  }
  const wanted = identity.normalize("NFC");
  for (const line of findIdentityOutput.split("\n")) {
    const match = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"/i.exec(line);
    if (match && match[2].normalize("NFC").includes(wanted)) return match[1].toUpperCase();
  }
  return null;
}

export function identityAvailable(findIdentityOutput, identity) {
  return resolveIdentity(findIdentityOutput, identity) !== null;
}

export function isMachO(head) {
  if (!head || head.length < 8) return false;
  const be = ((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0;
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(be)) return true;
  if (be === 0xcafebabe || be === 0xcafebabf) {
    const count = ((head[4] << 24) | (head[5] << 16) | (head[6] << 8) | head[7]) >>> 0;
    return count > 0 && count < 32;
  }
  return false;
}

export function signOrder(paths) {
  const depth = (p) => p.split("/").length;
  return [...paths].sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));
}

function signArgs(identity) {
  const args = ["--force", "--options", "runtime"];
  if (identity !== "-") args.push("--timestamp");
  return args;
}

export function signCommands({ identity, app, nested, executables = [], entitlements }) {
  if (!identity) {
    return [
      ["codesign", ["--force", "--deep", "--sign", "-", app]],
      ["codesign", ["--verify", "--deep", "--strict", app]]
    ];
  }
  const inner = signOrder(nested).map((p) => {
    const args = signArgs(identity);
    if (executables.includes(p)) args.push("--entitlements", entitlements);
    return ["codesign", [...args, "--sign", identity, p]];
  });
  return [
    ...inner,
    ["codesign", [...signArgs(identity), "--sign", identity, app]],
    ["codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]]
  ];
}

export function zipCommand(app, zip) {
  return ["ditto", ["-c", "-k", "--keepParent", app, zip]];
}

export function notarizeCommand(profile, file) {
  return ["xcrun", ["notarytool", "submit", file, "--keychain-profile", profile, "--wait", "--output-format", "json"]];
}

export function notaryLogCommand(profile, id) {
  return ["xcrun", ["notarytool", "log", id, "--keychain-profile", profile]];
}

export function parseNotaryResult(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Unerwartete Antwort von notarytool");
  const data = JSON.parse(text.slice(start, end + 1));
  return { id: data.id ?? null, status: data.status ?? null, accepted: data.status === "Accepted" };
}

export function stapleCommands(file) {
  return [
    ["xcrun", ["stapler", "staple", file]],
    ["xcrun", ["stapler", "validate", file]]
  ];
}

export function dmgCommands({ identity, srcDir, dmg, volume = APP_NAME }) {
  const cmds = [["hdiutil", ["create", "-volname", volume, "-srcfolder", srcDir, "-fs", "HFS+", "-format", "UDZO", "-ov", dmg]]];
  if (identity && identity !== "-") {
    cmds.push(["codesign", ["--force", "--timestamp", "--sign", identity, dmg]]);
    cmds.push(["codesign", ["--verify", "--strict", dmg]]);
  }
  return cmds;
}

export function releaseSteps({ identity, notaryProfile, dmg }) {
  const steps = ["sign", "zip"];
  if (notaryProfile) steps.push("notarize-zip", "staple-app", "rezip");
  if (dmg) {
    steps.push("dmg");
    if (notaryProfile) steps.push("notarize-dmg", "staple-dmg");
  }
  if (notaryProfile) steps.push("assess");
  return steps;
}

export function winArchName(arch) {
  if (arch === "x64") return "x64";
  throw new Error(`Nicht unterstuetzte Windows-Architektur: ${arch}`);
}

export function winExeName(arch) {
  return `Agent-Cockpit-win-${winArchName(arch)}.exe`;
}

export function nodeWinDist(version, arch) {
  const v = version.startsWith("v") ? version : `v${version}`;
  const folder = `node-${v}-win-${winArchName(arch)}`;
  return {
    zipName: `${folder}.zip`,
    zipUrl: `https://nodejs.org/dist/${v}/${folder}.zip`,
    sumsUrl: `https://nodejs.org/dist/${v}/SHASUMS256.txt`,
    member: `${folder}/node.exe`
  };
}

export function expectedSha256(sumsText, fileName) {
  for (const line of sumsText.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/i.exec(line.trim());
    if (m && m[2] === fileName) return m[1].toLowerCase();
  }
  return null;
}

export function winVersionParts(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw new Error(`Ungueltige Version: ${version}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), 0];
}

export function icoFromPngs(entries) {
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sorted.length, 4);
  const dir = Buffer.alloc(16 * sorted.length);
  let offset = 6 + dir.length;
  sorted.forEach(([size, png], i) => {
    if (size < 1 || size > 256) throw new Error(`Ungueltige Icon-Groesse: ${size}`);
    const o = i * 16;
    dir.writeUInt8(size === 256 ? 0 : size, o);
    dir.writeUInt8(size === 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...sorted.map(([, png]) => png)]);
}

export function webAssetKeys(relPaths) {
  return [...relPaths].map((p) => p.split(/[\\/]/).join("/")).sort();
}

export const WIN_SERVER_EXE = "agent-cockpit-server.exe";
export const WIN_APP_COPYRIGHT = "Copyright (C) 2026 AnRi215. AGPL-3.0-only. Includes Node.js (MIT), .NET (MIT) and WebView2 SDK (BSD-3-Clause).";
export const WIN_SERVER_COPYRIGHT = "Copyright (C) 2026 AnRi215. AGPL-3.0-only. Includes Node.js (MIT).";
export const BUNDLE_SIGNATURE = Buffer.from("8b1202b96a612038727b930214d7a03213f5b9e6efae3318ee3b2dce24b36aae", "hex");

function resName(value) {
  if (typeof value === "number") {
    const b = Buffer.alloc(4);
    b.writeUInt16LE(0xffff, 0);
    b.writeUInt16LE(value, 2);
    return b;
  }
  return Buffer.from(`${value.toUpperCase()}\0`, "utf16le");
}

function pad4(buf) {
  const rest = buf.length % 4;
  return rest === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rest)]);
}

export function winResFile(entries) {
  const parts = [];
  const record = (type, id, lang, data, flags) => {
    const names = pad4(Buffer.concat([resName(type), resName(id)]));
    const head = Buffer.alloc(8);
    const tail = Buffer.alloc(16);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(8 + names.length + 16, 4);
    tail.writeUInt16LE(flags, 4);
    tail.writeUInt16LE(lang, 6);
    parts.push(head, names, tail, pad4(data));
  };
  record(0, 0, 0, Buffer.alloc(0), 0);
  for (const e of entries) record(e.type, e.id, e.lang, Buffer.from(e.bin), 0x1030);
  return Buffer.concat(parts);
}

export function peInfo(buf) {
  if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) throw new Error("Keine PE-Datei (MZ fehlt)");
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x00004550) throw new Error("Keine PE-Datei (PE-Signatur fehlt)");
  const opt = pe + 24;
  return { machine: buf.readUInt16LE(pe + 4), pe32plus: buf.readUInt16LE(opt) === 0x20b, subsystem: buf.readUInt16LE(opt + 68) };
}

export function parseBundle(buf) {
  const at = buf.indexOf(BUNDLE_SIGNATURE);
  if (at < 8 || buf.indexOf(BUNDLE_SIGNATURE, at + 1) !== -1) throw new Error("Bundle-Signatur nicht eindeutig gefunden");
  let p = Number(buf.readBigInt64LE(at - 8));
  if (p <= 0 || p >= buf.length) throw new Error("Kein .NET-Single-File-Bundle");
  const str = () => {
    let len = 0;
    let shift = 0;
    let byte;
    do {
      byte = buf[p++];
      len |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    const s = buf.toString("utf8", p, p + len);
    p += len;
    return s;
  };
  const major = buf.readUInt32LE(p);
  const minor = buf.readUInt32LE(p + 4);
  const count = buf.readInt32LE(p + 8);
  p += 12;
  if (major < 6) throw new Error(`Bundle-Version ${major}.${minor} wird nicht unterstuetzt`);
  const id = str();
  p += 40;
  const files = [];
  for (let i = 0; i < count; i++) {
    const offset = Number(buf.readBigInt64LE(p));
    const size = Number(buf.readBigInt64LE(p + 8));
    const compressedSize = Number(buf.readBigInt64LE(p + 16));
    const type = buf[p + 24];
    p += 25;
    files.push({ path: str(), offset, size, compressedSize, type });
  }
  return { major, minor, id, files };
}

export function bundleEntryData(buf, entry, inflateRaw) {
  const stored = buf.subarray(entry.offset, entry.offset + (entry.compressedSize > 0 ? entry.compressedSize : entry.size));
  const data = entry.compressedSize > 0 ? inflateRaw(stored) : stored;
  if (data.length !== entry.size) throw new Error(`Bundle-Eintrag hat falsche Groesse: ${entry.path}`);
  return data;
}

export function findLeaks(buf, needles) {
  return needles.filter((n) => n && (buf.includes(Buffer.from(n, "utf8")) || buf.includes(Buffer.from(n, "utf16le"))));
}

export function leakNeedles(root, home) {
  const list = [root, "/Users/"];
  if (home && home.length > 3) list.push(home);
  if (root.includes("/")) list.push(root.split("/").join("\\"));
  return [...new Set(list)];
}

export function dotnetPublishArgs({ project, output, version, arch = "x64" }) {
  return [
    "publish", project,
    "--nologo",
    "-c", "Release",
    "-r", `win-${winArchName(arch)}`,
    "--self-contained", "true",
    "-o", output,
    "-p:PublishSingleFile=true",
    "-p:IncludeNativeLibrariesForSelfExtract=true",
    "-p:EnableCompressionInSingleFile=true",
    "-p:EnableWindowsTargeting=true",
    "-p:RestoreLockedMode=true",
    `-p:Version=${version}`
  ];
}

export function dotnetEnv({ payload, sha256, size, icon, res }) {
  return {
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_NOLOGO: "1",
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
    CockpitServerPayload: payload,
    CockpitServerSha256: sha256,
    CockpitServerSize: String(size),
    CockpitIcon: icon,
    CockpitWin32Res: res,
    CockpitCopyright: WIN_APP_COPYRIGHT
  };
}

export function seaConfig({ main, output, executable, assets }) {
  return {
    main,
    output,
    executable,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets
  };
}
