import { deflateRawSync, inflateRawSync } from "node:zlib";
import { describe, it, expect } from "vitest";
// @ts-expect-error plain mjs helper
import {
  archName, assertNodeVersion, dmgCommands, dmgName, entitlementKeys, entitlementsPlist, foreignDylibs, identityAvailable, infoPlist, resolveIdentity,
  isMachO, nodeMajor, notarizeCommand, notaryLogCommand, packagingOptions, parseNotaryResult, releaseSteps, signCommands, signOrder,
  stapleCommands, swiftcCommand, swiftTarget, zipCommand, zipName,
  expectedSha256, icoFromPngs, nodeWinDist, seaConfig, webAssetKeys, winArchName, winExeName, winVersionParts,
  BUNDLE_SIGNATURE, WIN_APP_COPYRIGHT, WIN_SERVER_EXE, bundleEntryData, dotnetEnv, dotnetPublishArgs, findLeaks, leakNeedles, parseBundle, peInfo, winResFile
} from "../../packaging/lib.mjs";

describe("mac packaging helpers", () => {
  it("maps architectures and rejects unknown ones", () => {
    expect(archName("arm64")).toBe("arm64");
    expect(archName("x64")).toBe("x64");
    expect(() => archName("ia32")).toThrow();
    expect(zipName("arm64")).toBe("Agent-Cockpit-mac-arm64.zip");
  });

  it("checks the node major version", () => {
    expect(nodeMajor("v22.12.0")).toBe(22);
    expect(() => assertNodeVersion("v20.11.0")).toThrow();
    expect(() => assertNodeVersion("v26.1.0")).not.toThrow();
  });

  it("detects non-system dylibs", () => {
    const out = "/x/node:\n\t/usr/lib/libSystem.B.dylib (compat)\n\t/System/Library/Frameworks/Security.framework/Security (compat)\n\t/opt/homebrew/lib/libfoo.dylib (compat)\n";
    expect(foreignDylibs(out)).toEqual(["/opt/homebrew/lib/libfoo.dylib"]);
  });

  it("renders an Info.plist for a regular Dock app with local networking", () => {
    const plist = infoPlist({ version: "1.2.3" });
    expect(plist).not.toContain("LSUIElement");
    expect(plist).toContain("<key>NSAllowsLocalNetworking</key>\n    <true/>");
    expect(plist).toContain("<key>CFBundleExecutable</key>\n  <string>agent-cockpit</string>");
    expect(plist).toContain("local.agentcockpit");
    expect(plist).toContain("<string>1.2.3</string>");
  });
});

const APP = "/out/Agent Cockpit.app";
const RES = `${APP}/Contents/Resources`;
const NODE = `${RES}/node`;
const ADDON = `${RES}/app/node_modules/x/build/Release/x.node`;
const DEV_ID = "Developer ID Application: Name (TEAMID)";

describe("mac window app build", () => {
  it("compiles the Swift app for the build architecture and minimum macOS", () => {
    expect(swiftTarget("arm64")).toBe("arm64-apple-macos12.0");
    expect(swiftTarget("x64")).toBe("x86_64-apple-macos12.0");
    expect(swiftcCommand({ arch: "arm64", source: "/s/main.swift", output: "/a/MacOS/agent-cockpit" })).toEqual(
      ["xcrun", ["swiftc", "-swift-version", "5", "-O", "-target", "arm64-apple-macos12.0", "-o", "/a/MacOS/agent-cockpit", "/s/main.swift"]]
    );
  });
});

describe("mac signing options", () => {
  it("defaults to ad-hoc without env vars", () => {
    expect(packagingOptions({})).toEqual({ identity: null, notaryProfile: null, dmg: false });
    expect(packagingOptions({ COCKPIT_SIGN_IDENTITY: "  " }).identity).toBeNull();
  });

  it("reads identity, notary profile and dmg flag", () => {
    expect(packagingOptions({ COCKPIT_SIGN_IDENTITY: DEV_ID, COCKPIT_NOTARY_PROFILE: "cockpit", COCKPIT_DMG: "1" }))
      .toEqual({ identity: DEV_ID, notaryProfile: "cockpit", dmg: true });
  });

  it("refuses notarization without a Developer ID identity", () => {
    expect(() => packagingOptions({ COCKPIT_NOTARY_PROFILE: "cockpit" })).toThrow(/COCKPIT_SIGN_IDENTITY/);
    expect(() => packagingOptions({ COCKPIT_SIGN_IDENTITY: "-", COCKPIT_NOTARY_PROFILE: "cockpit" })).toThrow(/Developer ID/);
    expect(() => packagingOptions({ COCKPIT_SIGN_IDENTITY: "Apple Development: Name (TEAMID)", COCKPIT_NOTARY_PROFILE: "p" })).toThrow();
    expect(() => packagingOptions({ COCKPIT_SIGN_IDENTITY: "Apple Distribution: Name (TEAMID)", COCKPIT_NOTARY_PROFILE: "p" })).toThrow();
    expect(() => packagingOptions({ COCKPIT_SIGN_IDENTITY: "0123456789ABCDEF0123456789ABCDEF01234567", COCKPIT_NOTARY_PROFILE: "p" })).not.toThrow();
  });

  it("finds an identity only in the valid identity list", () => {
    const out = `  1) 0123456789ABCDEF0123456789ABCDEF01234567 "${DEV_ID}"\n     1 valid identities found\n`;
    expect(identityAvailable(out, DEV_ID)).toBe(true);
    expect(identityAvailable(out, "0123456789ABCDEF0123456789ABCDEF01234567")).toBe(true);
    expect(identityAvailable(out, "Developer ID Application: Other (OTHER)")).toBe(false);
    expect(identityAvailable(out, "valid identities")).toBe(false);
    expect(identityAvailable("", "-")).toBe(true);
  });

  it("resolves a name to its fingerprint regardless of Unicode normalisation", () => {
    const hash = "89ABCDEF0123456789ABCDEF0123456789ABCDEF";
    const nfd = `  1) ${hash} "Developer ID Application: Jose\u0301 Muster (TEAM123456)"\n     1 valid identities found`;
    expect(resolveIdentity(nfd, "Developer ID Application: Jos\u00e9 Muster (TEAM123456)")).toBe(hash);
    expect(resolveIdentity(nfd, hash.toLowerCase())).toBe(hash);
    expect(resolveIdentity(nfd, "Developer ID Application: Other (OTHER)")).toBeNull();
    expect(resolveIdentity(nfd, "-")).toBe("-");
  });
});

describe("mac signing commands", () => {
  it("keeps the ad-hoc commands unchanged", () => {
    expect(signCommands({ identity: null, app: APP, nested: [NODE], executables: [NODE], entitlements: "/e" })).toEqual([
      ["codesign", ["--force", "--deep", "--sign", "-", APP]],
      ["codesign", ["--verify", "--deep", "--strict", APP]]
    ]);
  });

  it("signs inside-out with hardened runtime and timestamp, entitlements only on node", () => {
    const cmds = signCommands({ identity: DEV_ID, app: APP, nested: [NODE, ADDON], executables: [NODE], entitlements: "/e.plist" });
    expect(cmds).toEqual([
      ["codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", DEV_ID, ADDON]],
      ["codesign", ["--force", "--options", "runtime", "--timestamp", "--entitlements", "/e.plist", "--sign", DEV_ID, NODE]],
      ["codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", DEV_ID, APP]],
      ["codesign", ["--verify", "--deep", "--strict", "--verbose=2", APP]]
    ]);
    expect(cmds.slice(0, 3).every(([, a]: [string, string[]]) => !a.includes("--deep"))).toBe(true);
  });

  it("drops the timestamp for a local ad-hoc hardened-runtime test build", () => {
    const [first] = signCommands({ identity: "-", app: APP, nested: [NODE], executables: [NODE], entitlements: "/e" });
    expect(first[1]).toEqual(["--force", "--options", "runtime", "--entitlements", "/e", "--sign", "-", NODE]);
  });

  it("orders nested code deepest first", () => {
    expect(signOrder(["/a/b", "/a/b/c/d", "/a/b/c", "/a/b/c/a"])).toEqual(["/a/b/c/a", "/a/b/c/d", "/a/b/c", "/a/b"]);
  });

  it("detects Mach-O headers and ignores Java class files", () => {
    const h = (...b: number[]) => Uint8Array.from(b);
    expect(isMachO(h(0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1))).toBe(true);
    expect(isMachO(h(0xfe, 0xed, 0xfa, 0xcf, 0, 0, 0, 0x0c))).toBe(true);
    expect(isMachO(h(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2))).toBe(true);
    expect(isMachO(h(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x34))).toBe(false);
    expect(isMachO(h(0x23, 0x21, 0x2f, 0x62, 0x69, 0x6e, 0x2f, 0x62))).toBe(false);
    expect(isMachO(h(0xcf, 0xfa))).toBe(false);
  });

  it("grants node only what V8 needs under the hardened runtime", () => {
    expect(entitlementKeys("arm64")).toEqual(["com.apple.security.cs.allow-jit"]);
    expect(entitlementKeys("x64")).toContain("com.apple.security.cs.allow-unsigned-executable-memory");
    const plist = entitlementsPlist(entitlementKeys("arm64"));
    expect(plist).toContain("<key>com.apple.security.cs.allow-jit</key>\n  <true/>");
    expect(plist).not.toContain("get-task-allow");
    expect(plist).not.toContain("disable-library-validation");
  });
});

describe("mac notarization and release steps", () => {
  it("builds notarytool, stapler, zip and dmg commands", () => {
    expect(zipCommand(APP, "/out/a.zip")).toEqual(["ditto", ["-c", "-k", "--keepParent", APP, "/out/a.zip"]]);
    expect(notarizeCommand("cockpit", "/out/a.zip")).toEqual(
      ["xcrun", ["notarytool", "submit", "/out/a.zip", "--keychain-profile", "cockpit", "--wait", "--output-format", "json"]]
    );
    expect(notaryLogCommand("cockpit", "abc")).toEqual(["xcrun", ["notarytool", "log", "abc", "--keychain-profile", "cockpit"]]);
    expect(stapleCommands(APP)).toEqual([["xcrun", ["stapler", "staple", APP]], ["xcrun", ["stapler", "validate", APP]]]);
    expect(dmgName("arm64")).toBe("Agent-Cockpit-mac-arm64.dmg");
    expect(dmgCommands({ identity: null, srcDir: "/s", dmg: "/out/a.dmg" })).toEqual([
      ["hdiutil", ["create", "-volname", "Agent Cockpit", "-srcfolder", "/s", "-fs", "HFS+", "-format", "UDZO", "-ov", "/out/a.dmg"]]
    ]);
    expect(dmgCommands({ identity: "-", srcDir: "/s", dmg: "/d" })).toHaveLength(1);
    expect(dmgCommands({ identity: DEV_ID, srcDir: "/s", dmg: "/d" }).slice(1)).toEqual([
      ["codesign", ["--force", "--timestamp", "--sign", DEV_ID, "/d"]],
      ["codesign", ["--verify", "--strict", "/d"]]
    ]);
  });

  it("parses notarytool results", () => {
    expect(parseNotaryResult('Conducting pre-submission checks...\n{"id":"abc","status":"Accepted","message":"ok"}\n'))
      .toEqual({ id: "abc", status: "Accepted", accepted: true });
    expect(parseNotaryResult('{"id":"abc","status":"Invalid"}').accepted).toBe(false);
    expect(() => parseNotaryResult("Error: no credentials")).toThrow();
  });

  it("orders release steps: sign, zip, notarize, staple, rezip, dmg", () => {
    expect(releaseSteps({ identity: null, notaryProfile: null, dmg: false })).toEqual(["sign", "zip"]);
    expect(releaseSteps({ identity: DEV_ID, notaryProfile: null, dmg: true })).toEqual(["sign", "zip", "dmg"]);
    expect(releaseSteps({ identity: DEV_ID, notaryProfile: "p", dmg: true })).toEqual(
      ["sign", "zip", "notarize-zip", "staple-app", "rezip", "dmg", "notarize-dmg", "staple-dmg", "assess"]
    );
  });
});

describe("windows packaging helpers", () => {
  it("names the exe and only supports x64", () => {
    expect(winArchName("x64")).toBe("x64");
    expect(() => winArchName("arm64")).toThrow();
    expect(winExeName("x64")).toBe("Agent-Cockpit-win-x64.exe");
  });

  it("builds node download urls for the running version", () => {
    const d = nodeWinDist("v26.13.1", "x64");
    expect(d.zipUrl).toBe("https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip");
    expect(d.sumsUrl).toBe("https://nodejs.org/dist/v26.13.1/SHASUMS256.txt");
    expect(d.member).toBe("node-v26.13.1-win-x64/node.exe");
    expect(nodeWinDist("26.13.1", "x64").zipName).toBe("node-v26.13.1-win-x64.zip");
  });

  it("finds the expected checksum by exact file name", () => {
    const a = "a".repeat(64);
    const b = "B".repeat(64);
    const sums = `${a}  node-v1.0.0-win-x64.zip.sig\n${b}  node-v1.0.0-win-x64.zip\n`;
    expect(expectedSha256(sums, "node-v1.0.0-win-x64.zip")).toBe("b".repeat(64));
    expect(expectedSha256(sums, "missing.zip")).toBeNull();
  });

  it("maps semver to a four part windows version", () => {
    expect(winVersionParts("1.0.0")).toEqual([1, 0, 0, 0]);
    expect(winVersionParts("2.10.3-beta.1")).toEqual([2, 10, 3, 0]);
    expect(() => winVersionParts("x")).toThrow();
  });

  it("writes an ico with png entries sorted by size", () => {
    const p16 = Buffer.from([1, 2, 3]);
    const p256 = Buffer.from([4, 5, 6, 7]);
    const ico = icoFromPngs([[256, p256], [16, p16]]);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    expect(ico.readUInt8(6)).toBe(16);
    expect(ico.readUInt8(22)).toBe(0);
    expect(ico.readUInt32LE(6 + 8)).toBe(3);
    expect(ico.readUInt32LE(6 + 12)).toBe(38);
    expect(ico.readUInt32LE(22 + 12)).toBe(41);
    expect(ico.subarray(41)).toEqual(p256);
    expect(() => icoFromPngs([[512, p16]])).toThrow();
  });

  it("normalizes web asset keys to sorted forward-slash paths", () => {
    expect(webAssetKeys(["index.html", "assets\\a.js", "assets/b.css"])).toEqual(["assets/a.js", "assets/b.css", "index.html"]);
  });

  it("disables the experimental warning and code cache in the sea config", () => {
    const c = seaConfig({ main: "m.cjs", output: "o.exe", executable: "node.exe", assets: { a: "b" } });
    expect(c).toMatchObject({ main: "m.cjs", output: "o.exe", executable: "node.exe", disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false, assets: { a: "b" } });
  });
});

function fakePe({ machine = 0x8664, subsystem = 2, magic = 0x20b } = {}) {
  const b = Buffer.alloc(0x200);
  b.writeUInt16LE(0x5a4d, 0);
  b.writeUInt32LE(0x80, 0x3c);
  b.writeUInt32LE(0x00004550, 0x80);
  b.writeUInt16LE(machine, 0x84);
  b.writeUInt16LE(magic, 0x98);
  b.writeUInt16LE(subsystem, 0x98 + 68);
  return b;
}

function str7(s: string) {
  const bytes = Buffer.from(s, "utf8");
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

function i64(n: number) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
}

function fakeBundle(files: { path: string; data: Buffer; compress?: boolean }[]) {
  const host = Buffer.concat([Buffer.from("MZ host "), Buffer.alloc(8), BUNDLE_SIGNATURE, Buffer.from(" tail")]);
  const blobs: Buffer[] = [];
  const entries: Buffer[] = [];
  let offset = host.length;
  for (const f of files) {
    const stored = f.compress ? deflateRawSync(f.data) : f.data;
    entries.push(Buffer.concat([i64(offset), i64(f.data.length), i64(f.compress ? stored.length : 0), Buffer.from([1]), str7(f.path)]));
    blobs.push(stored);
    offset += stored.length;
  }
  const head = Buffer.alloc(12);
  head.writeUInt32LE(6, 0);
  head.writeUInt32LE(0, 4);
  head.writeInt32LE(files.length, 8);
  const manifest = Buffer.concat([head, str7("bundle-id"), Buffer.alloc(40), ...entries]);
  const out = Buffer.concat([host, ...blobs, manifest]);
  out.writeBigInt64LE(BigInt(offset), 8);
  return out;
}

describe("windows webview2 host build", () => {
  it("reads machine and subsystem from a PE header", () => {
    expect(peInfo(fakePe())).toEqual({ machine: 0x8664, pe32plus: true, subsystem: 2 });
    expect(peInfo(fakePe({ subsystem: 3, magic: 0x10b })).subsystem).toBe(3);
    expect(() => peInfo(Buffer.alloc(100))).toThrow(/MZ/);
  });

  it("parses a .NET single-file bundle and inflates compressed entries", () => {
    const dll = Buffer.from("managed assembly ".repeat(50));
    const bin = fakeBundle([{ path: "App.dll", data: dll, compress: true }, { path: "app.runtimeconfig.json", data: Buffer.from("{}") }]);
    const bundle = parseBundle(bin);
    expect(bundle).toMatchObject({ major: 6, id: "bundle-id" });
    expect(bundle.files.map((f: { path: string }) => f.path)).toEqual(["App.dll", "app.runtimeconfig.json"]);
    expect(bundleEntryData(bin, bundle.files[0], inflateRawSync)).toEqual(dll);
    expect(bundleEntryData(bin, bundle.files[1], inflateRawSync).toString()).toBe("{}");
    expect(() => parseBundle(Buffer.from("no bundle here"))).toThrow();
  });

  it("finds local paths in utf-8 and utf-16 data", () => {
    const needles = leakNeedles("/srv/dev/repo", "/srv/dev");
    expect(needles).toEqual(["/srv/dev/repo", "/Users/", "/srv/dev", "\\srv\\dev\\repo"]);
    expect(findLeaks(Buffer.from("x /srv/dev/repo/a.cs y"), needles)).toEqual(["/srv/dev/repo", "/srv/dev"]);
    expect(findLeaks(Buffer.from("C:/" + "Users/", "utf16le"), needles)).toEqual(["/Users/"]);
    expect(findLeaks(Buffer.from("/_/MainForm.cs"), needles)).toEqual([]);
  });

  it("writes a .res file with an empty header record and dword alignment", () => {
    const res = winResFile([{ type: 16, id: 1, lang: 1033, bin: Uint8Array.from([1, 2, 3]) }, { type: 24, id: 1, lang: 1033, bin: Buffer.from("<a/>") }]);
    expect(res.readUInt32LE(0)).toBe(0);
    expect(res.readUInt32LE(4)).toBe(32);
    const first = 32;
    expect(res.readUInt32LE(first)).toBe(3);
    expect(res.readUInt32LE(first + 4)).toBe(32);
    expect(res.readUInt16LE(first + 8)).toBe(0xffff);
    expect(res.readUInt16LE(first + 10)).toBe(16);
    expect(res.readUInt16LE(first + 14)).toBe(1);
    expect(res.readUInt16LE(first + 22)).toBe(1033);
    const second = first + 32 + 4;
    expect(res.readUInt32LE(second)).toBe(4);
    expect(res.readUInt16LE(second + 10)).toBe(24);
    expect(res.length).toBe(second + 32 + 4);
  });

  it("publishes a self-contained single-file x64 exe with locked restore", () => {
    const args = dotnetPublishArgs({ project: "/p/App.csproj", output: "/o", version: "1.1.0" });
    expect(args.slice(0, 2)).toEqual(["publish", "/p/App.csproj"]);
    expect(args).toEqual(expect.arrayContaining(["-r", "win-x64", "--self-contained", "true", "-p:PublishSingleFile=true", "-p:RestoreLockedMode=true", "-p:Version=1.1.0"]));
    expect(() => dotnetPublishArgs({ project: "p", output: "o", version: "1", arch: "arm64" })).toThrow();
  });

  it("hands payload, checksum, icon, resources and copyright to msbuild via the environment", () => {
    const env = dotnetEnv({ payload: "/s/server.exe.gz", sha256: "ab", size: 42, icon: "/s/app.ico", res: "/s/app.res" });
    expect(env).toMatchObject({ CockpitServerPayload: "/s/server.exe.gz", CockpitServerSha256: "ab", CockpitServerSize: "42", CockpitWin32Res: "/s/app.res", DOTNET_CLI_TELEMETRY_OPTOUT: "1" });
    expect(env.CockpitCopyright).toBe(WIN_APP_COPYRIGHT);
    expect(WIN_APP_COPYRIGHT).toContain("AGPL-3.0-only");
    expect(WIN_APP_COPYRIGHT).toContain("WebView2 SDK (BSD-3-Clause)");
    expect(WIN_SERVER_EXE).toBe("agent-cockpit-server.exe");
  });
});
