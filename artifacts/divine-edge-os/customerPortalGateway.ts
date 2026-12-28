import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import { isCustomerPortalPath } from "./customerPortalPath";

const PORTAL_DEV_PORT = Number(process.env.CUSTOMER_PORTAL_DEV_PORT || 23434);
const portalRoot = path.resolve(import.meta.dirname, "../customer-portal");
const portalDist = path.join(portalRoot, "dist/public");

function contentType(filePath: string): string {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".ico")) return "image/x-icon";
  if (filePath.endsWith(".woff2")) return "font/woff2";
  return "application/octet-stream";
}

function serveBuiltPortal(req: Connect.IncomingMessage, res: http.ServerResponse, next: Connect.NextFunction) {
  if (!isCustomerPortalPath(req.url) || !fs.existsSync(path.join(portalDist, "index.html"))) {
    next();
    return;
  }
  const pathname = decodeURIComponent((req.url || "").split("?")[0] || "");
  const relative = pathname === "/portal" || pathname === "/portal/"
    ? "index.html"
    : pathname.replace(/^\/portal\/?/, "");
  const candidate = path.resolve(portalDist, relative);
  const filePath = candidate.startsWith(portalDist) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    ? candidate
    : path.join(portalDist, "index.html");
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType(filePath));
  fs.createReadStream(filePath).pipe(res);
}

function portalProxyPath(url: string | undefined): string {
  const raw = url || "/portal/";
  const [pathname, query] = raw.split("?");
  const nextPath = pathname === "/portal" ? "/portal/" : pathname;
  return query ? `${nextPath}?${query}` : nextPath;
}

function proxyToPortal(req: Connect.IncomingMessage, res: http.ServerResponse) {
  const proxyReq = http.request({
    hostname: "127.0.0.1",
    port: PORTAL_DEV_PORT,
    path: portalProxyPath(req.url),
    method: req.method,
    headers: { ...req.headers, host: `127.0.0.1:${PORTAL_DEV_PORT}` },
  }, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on("error", () => {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
    }
    res.end("Customer portal is starting.");
  });
  req.pipe(proxyReq);
}

async function waitForPortal(timeoutMs = 30000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const ready = await new Promise<boolean>((resolve) => {
      const req = http.get({ hostname: "127.0.0.1", port: PORTAL_DEV_PORT, path: "/portal/" }, (res) => {
        res.resume();
        resolve((res.statusCode || 500) < 500);
      });
      req.on("error", () => resolve(false));
    });
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Customer portal did not start on port ${PORTAL_DEV_PORT}`);
}

function startPortalDev(): ChildProcess {
  const apiUrl = process.env.VITE_API_URL || "";
  return spawn("pnpm", ["--filter", "@workspace/customer-portal", "run", "dev"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      PORT: String(PORTAL_DEV_PORT),
      BASE_PATH: "/portal/",
      CUSTOMER_PORTAL_EMBEDDED: "1",
      ...(apiUrl ? { VITE_API_URL: apiUrl } : {}),
    },
    stdio: "inherit",
  });
}

function attachDevGateway(server: ViteDevServer) {
  const child = startPortalDev();
  const ready = waitForPortal();
  server.middlewares.use((req, res, next) => {
    if (!isCustomerPortalPath(req.url)) {
      next();
      return;
    }
    void ready.then(() => proxyToPortal(req, res)).catch(() => {
      res.statusCode = 502;
      res.end("Customer portal failed to start.");
    });
  });
  const stop = () => {
    if (!child.killed) child.kill("SIGTERM");
  };
  server.httpServer?.once("close", stop);
  process.once("exit", stop);
}

function attachPreviewGateway(server: PreviewServer) {
  server.middlewares.use(serveBuiltPortal);
}

export function customerPortalGateway(): Plugin {
  return {
    name: "customer-portal-gateway",
    configureServer: attachDevGateway,
    configurePreviewServer: attachPreviewGateway,
  };
}
