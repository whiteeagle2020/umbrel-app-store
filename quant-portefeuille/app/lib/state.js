// Stored data: data/portfolio.json. Every save is checked and cleaned here, written atomically,
// and a copy per day is kept in data/backups (last 30 days).
import fs from "node:fs";
import path from "node:path";

export const SYMBOL_RE = /^[A-Za-z0-9.\-^=&]{1,24}$/;
const str = (v, max) => String(v ?? "").slice(0, max);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const id = (v) => (/^[A-Za-z0-9_-]{1,40}$/.test(String(v)) ? String(v) : Math.random().toString(36).slice(2, 10));

export function emptyState() {
  return {
    version: 1,
    settings: { base: "EUR", hide: false, refresh: 60 },
    lists: [],
  };
}

export function clean(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.lists)) throw new Error("format invalide");
  const s = data.settings || {};
  const out = {
    version: 1,
    settings: {
      base: /^[A-Z]{3}$/.test(s.base) ? s.base : "EUR",
      hide: !!s.hide,
      refresh: [15, 30, 60, 120, 300].includes(s.refresh) ? s.refresh : 60,
      view: str(s.view, 40),
    },
    lists: [],
  };
  const ids = new Set();
  for (const l of data.lists.slice(0, 100)) {
    let lid = id(l.id);
    while (ids.has(lid)) lid += "x";
    ids.add(lid);
    const symbols = [];
    for (const sym of Array.isArray(l.symbols) ? l.symbols : [])
      if (SYMBOL_RE.test(sym) && !symbols.includes(sym) && symbols.length < 500) symbols.push(sym);
    const lots = [];
    for (const lot of (Array.isArray(l.lots) ? l.lots : []).slice(0, 5000)) {
      if (!SYMBOL_RE.test(lot?.symbol)) continue;
      lots.push({
        id: id(lot.id),
        symbol: lot.symbol,
        date: /^\d{4}-\d{2}-\d{2}$/.test(lot.date) ? lot.date : "",
        qty: num(lot.qty),
        price: num(lot.price),
        fees: num(lot.fees),
        note: str(lot.note, 200),
      });
    }
    out.lists.push({
      id: lid,
      name: str(l.name, 60).trim() || "Sans nom",
      kind: l.kind === "watchlist" ? "watchlist" : "portfolio",
      symbols,
      lots: l.kind === "watchlist" ? [] : lots,
      notes: l.notes && typeof l.notes === "object" ? Object.fromEntries(Object.entries(l.notes).slice(0, 500).filter(([k]) => SYMBOL_RE.test(k)).map(([k, v]) => [k, str(v, 500)])) : {},
    });
  }
  return out;
}

export function createStore(dir) {
  fs.mkdirSync(path.join(dir, "backups"), { recursive: true });
  const file = path.join(dir, "portfolio.json");
  let rev = 0;
  let data;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    data = clean(raw.data || raw);
    rev = Number(raw.rev) || 1;
  } catch (e) {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.broken-${Date.now()}`);
    data = emptyState();
  }
  return {
    get: () => ({ rev, data }),
    save(next, expectRev) {
      if (expectRev !== undefined && expectRev !== rev) {
        const e = new Error("conflict");
        e.status = 409;
        throw e;
      }
      data = clean(next);
      rev++;
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ rev, data }, null, 1));
      fs.renameSync(tmp, file);
      const day = new Date().toISOString().slice(0, 10);
      fs.copyFileSync(file, path.join(dir, "backups", `portfolio-${day}.json`));
      const old = fs.readdirSync(path.join(dir, "backups")).filter((f) => f.startsWith("portfolio-")).sort();
      for (const f of old.slice(0, -30)) fs.rmSync(path.join(dir, "backups", f));
      return { rev, data };
    },
  };
}
