import { readdir, readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import type { FastifyInstance } from "fastify";

interface Asset {
  body: Buffer;
  type: string;
  cache: string;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8"
};

const FALLBACK_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Cockpit</title>
</head>
<body>
<h1>Agent Cockpit</h1>
<p>Oberfläche nicht gebaut.</p>
<p>Bitte <code>npm run build:web</code> ausführen oder das Docker-Image neu bauen.</p>
</body>
</html>
`;

async function loadDir(root: string, dir: string, out: Map<string, Asset>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) {
      await loadDir(root, abs, out);
    } else if (e.isFile()) {
      const rel = "/" + abs.slice(root.length + 1).split(/[\\/]/).join("/");
      const type = TYPES[extname(e.name).toLowerCase()] ?? "application/octet-stream";
      const hashed = rel.startsWith("/assets/");
      out.set(rel, {
        body: await readFile(abs),
        type,
        cache: hashed ? "public, max-age=31536000, immutable" : "no-cache"
      });
    }
  }
}

export async function loadStatic(staticDir: string): Promise<Map<string, Asset>> {
  const assets = new Map<string, Asset>();
  try {
    await loadDir(staticDir, staticDir, assets);
  } catch {
    assets.clear();
  }
  if (!assets.has("/index.html")) {
    assets.set("/index.html", { body: Buffer.from(FALLBACK_HTML, "utf8"), type: TYPES[".html"]!, cache: "no-cache" });
  }
  return assets;
}

export function registerStatic(app: FastifyInstance, assets: Map<string, Asset>): void {
  app.get("/*", async (request, reply) => {
    const q = request.url.indexOf("?");
    const rawPath = q >= 0 ? request.url.slice(0, q) : request.url;
    if (rawPath === "/api" || rawPath.startsWith("/api/")) return reply.code(404).send();
    let path: string;
    try {
      path = decodeURIComponent(rawPath);
    } catch {
      return reply.code(400).send();
    }
    if (path.includes("\0") || path.includes("\\") || path.split("/").includes("..")) {
      return reply.code(400).send();
    }
    if (path === "/") path = "/index.html";
    let asset = assets.get(path);
    if (!asset) {
      if (extname(path) !== "") return reply.code(404).send();
      asset = assets.get("/index.html");
    }
    if (!asset) return reply.code(404).send();
    return reply.header("Content-Type", asset.type).header("Cache-Control", asset.cache).send(asset.body);
  });
}
