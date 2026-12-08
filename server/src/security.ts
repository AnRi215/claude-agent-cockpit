import type { FastifyInstance } from "fastify";
import type { Config } from "./config.js";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; manifest-src 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin"
};

export function allowedHosts(config: Config): Set<string> {
  const hosts = new Set<string>();
  for (const port of new Set([config.publicPort, config.listenPort])) {
    hosts.add(`127.0.0.1:${port}`);
    hosts.add(`localhost:${port}`);
  }
  return hosts;
}

export function allowedOrigins(config: Config): Set<string> {
  const origins = new Set<string>();
  for (const h of allowedHosts(config)) origins.add(`http://${h}`);
  for (const o of config.devOrigins) origins.add(o);
  return origins;
}

const ORIGIN_CHECKED = new Set(["/api/stream", "/hook", "/statusline"]);
const NO_BROWSER = new Set(["/statusline"]);

function decodedPath(url: string): string {
  const q = url.indexOf("?");
  const raw = q >= 0 ? url.slice(0, q) : url;
  try {
    return decodeURIComponent(raw).replace(/\/{2,}/g, "/").toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function routeIn(set: ReadonlySet<string>, routeUrl: string | undefined, rawUrl: string): boolean {
  if (routeUrl !== undefined && set.has(routeUrl)) return true;
  return set.has(decodedPath(rawUrl));
}

export function needsOriginCheck(routeUrl: string | undefined, rawUrl: string): boolean {
  return routeIn(ORIGIN_CHECKED, routeUrl, rawUrl);
}

export function rejectsBrowsers(routeUrl: string | undefined, rawUrl: string): boolean {
  return routeIn(NO_BROWSER, routeUrl, rawUrl);
}

function fromBrowser(headers: Record<string, string | string[] | undefined>): boolean {
  return headers["origin"] !== undefined || headers["sec-fetch-mode"] !== undefined || headers["sec-fetch-site"] !== undefined;
}

export function registerSecurity(app: FastifyInstance, config: Config): void {
  const hosts = allowedHosts(config);
  const origins = allowedOrigins(config);

  app.addHook("onRequest", async (request, reply) => {
    const host = request.headers.host;
    if (typeof host !== "string" || !hosts.has(host.toLowerCase())) {
      return reply.code(403).send();
    }
    if (rejectsBrowsers(request.routeOptions.url, request.url) && fromBrowser(request.headers)) {
      return reply.code(403).send();
    }
    if (needsOriginCheck(request.routeOptions.url, request.url)) {
      const origin = request.headers.origin;
      if (origin !== undefined && !origins.has(origin)) {
        return reply.code(403).send();
      }
    }
    return undefined;
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    return payload;
  });
}
