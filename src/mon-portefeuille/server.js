#!/usr/bin/env node
// Mon Portefeuille — small server: serves the app (public/), keeps your data (data/portfolio.json)
// and fetches prices from Yahoo Finance. No dependency: Node 18+ only.
//
//   node server.js                 http://127.0.0.1:3778 (this computer only)
//   PF_PORT=3778 PF_HOST=0.0.0.0   listen on the network (only behind a login, e.g. Umbrel)
//   PF_ALLOWED_HOSTS=a,b           extra host names accepted in the Host header
//   PF_BEHIND_LOGIN_PROXY=1        any Host accepted (an authenticating proxy is in front)
//   PF_DATA=/path                  where portfolio.json lives (default ./data)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as yahoo from "./lib/yahoo.js";
import { createStore } from "./lib/state.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PF_PORT) || 3778;
const HOST = process.env.PF_HOST || "127.0.0.1";
const BEHIND_PROXY = process.env.PF_BEHIND_LOGIN_PROXY === "1";
const EXTRA_HOSTS = (process.env.PF_ALLOWED_HOSTS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const store = createStore(process.env.PF_DATA || path.join(ROOT, "data"));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const hostName = (h) => String(h || "").toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
function hostAllowed(req) {
  if (BEHIND_PROXY) return true;
  const h = hostName(req.headers.host);
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || EXTRA_HOSTS.includes(h);
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": buf.length,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

function readBody(req, limit = 5e6) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("trop volumineux"), { status: 413 }));
        req.destroy();
      } else parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

const symbolsParam = (u) =>
  String(u.searchParams.get("symbols") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => yahoo.SYMBOL_RE.test(s));

async function api(req, res, u) {
  // Writes need our header (a page from another site can't add it without a CORS preflight we refuse)
  if (req.method !== "GET") {
    if (req.headers["x-pf"] !== "1") return send(res, 403, { error: "en-tête manquant" });
    if (!BEHIND_PROXY && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, { error: "origine refusée" });
      } catch {
        return send(res, 403, { error: "origine refusée" });
      }
    }
  }
  const p = u.pathname;
  if (p === "/api/state" && req.method === "GET") return send(res, 200, store.get());
  if (p === "/api/state" && req.method === "PUT") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      return send(res, e.status || 400, { error: e.status ? e.message : "JSON invalide" });
    }
    try {
      return send(res, 200, store.save(body.data, body.rev));
    } catch (e) {
      if (e.status === 409) return send(res, 409, { error: "modifié ailleurs", ...store.get() });
      return send(res, 400, { error: e.message });
    }
  }
  if (p === "/api/quotes") return send(res, 200, await yahoo.quotes(symbolsParam(u)));
  if (p === "/api/profiles") {
    const out = {};
    for (const s of symbolsParam(u).slice(0, 100)) {
      try {
        out[s] = await yahoo.profile(s);
      } catch {
        /* skip */
      }
    }
    return send(res, 200, out);
  }
  if (p === "/api/search") return send(res, 200, await yahoo.search(u.searchParams.get("q")));
  if (p === "/api/histories") return send(res, 200, await yahoo.histories(symbolsParam(u), u.searchParams.get("range") || "1y"));
  if (p === "/api/history")
    return send(res, 200, await yahoo.history(u.searchParams.get("symbol") || "", u.searchParams.get("range") || "1y"));
  return send(res, 404, { error: "inconnu" });
}

function serveStatic(req, res, u) {
  let rel = decodeURIComponent(u.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, "interdit", "text/plain");
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, "introuvable", "text/plain");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Content-Length": buf.length,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-cache",
      ...(file.endsWith(".html")
        ? {
            "Content-Security-Policy":
              "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'",
          }
        : {}),
    });
    res.end(buf);
  });
}

export const server = http.createServer(async (req, res) => {
  if (!hostAllowed(req)) return send(res, 403, "Host refusé", "text/plain");
  const u = new URL(req.url, "http://x");
  try {
    if (u.pathname.startsWith("/api/")) return await api(req, res, u);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "", "text/plain");
    serveStatic(req, res, u);
  } catch (e) {
    send(res, e.status || 502, { error: e.message });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`Mon Portefeuille : http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`));
}
