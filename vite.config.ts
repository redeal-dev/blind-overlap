import http from "node:http";
import https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vitest/config";

/** Local dev/preview proxy mirroring Caddy's 7-route `/api/v1/*` allowlist and body caps. */
const UPSTREAM = new URL(process.env.REDEAL_UPSTREAM ?? "http://127.0.0.1:8080");
const D_ID = "d_[0-9a-f]{64}";
const C_ID = "c_[0-9a-f]{64}";

interface RouteRule {
  method: "GET" | "POST";
  re: RegExp;
  cap: number;
  keepQuery?: boolean;
}

export const API_ROUTES: RouteRule[] = [
  { method: "GET", re: /^\/api\/v1\/status$/, cap: 65536 },
  { method: "POST", re: /^\/api\/v1\/deals$/, cap: 65536 },
  { method: "GET", re: new RegExp(`^/api/v1/deals/${D_ID}$`), cap: 65536, keepQuery: true },
  { method: "POST", re: new RegExp(`^/api/v1/deals/${D_ID}/commit$`), cap: 4096 },
  { method: "POST", re: new RegExp(`^/api/v1/deals/${D_ID}/reveal$`), cap: 131072 },
  { method: "POST", re: new RegExp(`^/api/v1/deals/${D_ID}/cancel$`), cap: 4096 },
  { method: "GET", re: new RegExp(`^/api/v1/certificates/${C_ID}$`), cap: 65536 },
];

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
interface MiddlewareStack {
  use: (fn: Middleware) => void;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, string>): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

function forward(req: IncomingMessage, res: ServerResponse, upstreamPath: string, body: Buffer): void {
  const transport = UPSTREAM.protocol === "https:" ? https : http;
  const headers: http.OutgoingHttpHeaders = { host: UPSTREAM.host };
  for (const name of ["authorization", "content-type", "accept"]) {
    const value = req.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  if (req.method !== "GET") headers["content-length"] = body.length;
  const upstreamReq = transport.request(
    {
      protocol: UPSTREAM.protocol,
      hostname: UPSTREAM.hostname,
      port: UPSTREAM.port || undefined,
      method: req.method,
      path: upstreamPath,
      headers,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.on("error", () => { if (!res.writableEnded) res.destroy(); });
      upRes.on("aborted", () => { if (!res.writableEnded) res.destroy(); });
      upRes.pipe(res);
    },
  );
  upstreamReq.on("error", () => {
    if (!res.headersSent)
      sendJson(res, 502, { error: "UPSTREAM_UNAVAILABLE", message: "Local Redeal server is unreachable." });
    else res.end();
  });
  req.on("aborted", () => upstreamReq.destroy());
  res.on("close", () => {
    if (!res.writableEnded) upstreamReq.destroy();
  });
  if (body.length > 0) upstreamReq.write(body);
  upstreamReq.end();
}

function installApiProxy(middlewares: MiddlewareStack): void {
  middlewares.use((req, res, next) => {
    const parsed = new URL(req.url ?? "/", "http://localhost");
    const pathname = parsed.pathname;
    if (pathname !== "/api" && !pathname.startsWith("/api/")) return next();
    const method = req.method ?? "GET";
    const rule = API_ROUTES.find((r) => r.method === method && r.re.test(pathname));
    if (!rule) return sendJson(res, 404, { error: "NOT_FOUND", message: "Unknown API route." });
    const declared = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > rule.cap) {
      req.resume();
      return sendJson(res, 413, {
        error: "PAYLOAD_TOO_LARGE",
        message: "Request body exceeds the route limit.",
      });
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > rule.cap) {
        rejected = true;
        chunks.length = 0;
        sendJson(res, 413, { error: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the route limit." });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      const upstreamPath = pathname.slice(4) + (rule.keepQuery ? parsed.search : "");
      forward(req, res, upstreamPath, Buffer.concat(chunks));
    });
    req.on("error", () => {
      if (!rejected && !res.headersSent)
        sendJson(res, 400, { error: "BAD_REQUEST", message: "Request stream failed." });
    });
  });
}

const PREVIEW_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function installPreviewHeaders(middlewares: MiddlewareStack): void {
  middlewares.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", PREVIEW_CSP);
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
}

function apiProxyPlugin(): Plugin {
  return {
    name: "blind-overlap-api-proxy",
    configureServer(server) {
      installApiProxy(server.middlewares);
    },
    configurePreviewServer(server) {
      installPreviewHeaders(server.middlewares);
      installApiProxy(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), apiProxyPlugin()],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, host: "127.0.0.1", strictPort: true },
  build: { target: "es2022" },
  test: { include: ["tests/unit/**/*.test.ts"], environment: "node", testTimeout: 20000 },
});
