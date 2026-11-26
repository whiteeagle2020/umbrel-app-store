// Yahoo Finance access, server side (the browser can't call Yahoo itself: CORS).
//  - spark (batch of 20, no cookie): price, day change, day/52-week range, volume, name, type, intraday line
//  - quote v7 (needs a cookie + "crumb"): adds the 3-month average volume and market state
//  - quoteSummary v10 (crumb): sector of a stock, or sector weights of an ETF
//  - search v1: symbol lookup
// Everything is cached in memory so many open tabs don't multiply requests.

// Yahoo answers 429 to full browser User-Agents but 200 to a bare one (seen Oct 2026).
const UA = { "User-Agent": "Mozilla/5.0" };
export const SYMBOL_RE = /^[A-Za-z0-9.\-^=&]{1,24}$/;

const cache = new Map(); // key -> { t, v }
function cached(key, ttlMs) {
  const c = cache.get(key);
  return c && Date.now() - c.t < ttlMs ? c.v : undefined;
}
function put(key, v) {
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return v;
}

let downUntil = 0;
async function getJSON(url, headers = {}) {
  if (Date.now() < downUntil) throw new Error("Yahoo limite les requêtes, nouvel essai dans quelques minutes");
  const r = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(15000) });
  if (r.status === 429) {
    downUntil = Date.now() + 5 * 60e3;
    throw new Error("Yahoo limite les requêtes (429)");
  }
  if (!r.ok) {
    const e = new Error(`Yahoo HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

// ---------- cookie + crumb ----------
let auth = null; // { cookie, crumb, t }
let authFailUntil = 0;
async function getAuth(force = false) {
  if (!force && auth && Date.now() - auth.t < 6 * 3600e3) return auth;
  if (!force && Date.now() < authFailUntil) return null;
  try {
    const r1 = await fetch("https://fc.yahoo.com", { headers: UA, redirect: "manual", signal: AbortSignal.timeout(10000) });
    const cookie = (r1.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
    if (!cookie) throw new Error("no cookie");
    const r2 = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
      headers: { ...UA, cookie },
      signal: AbortSignal.timeout(10000),
    });
    const crumb = (await r2.text()).trim();
    if (!r2.ok || !crumb || crumb.length > 40 || /[<\s]/.test(crumb)) throw new Error("no crumb");
    auth = { cookie, crumb, t: Date.now() };
    return auth;
  } catch {
    auth = null;
    authFailUntil = Date.now() + 10 * 60e3;
    return null;
  }
}
async function withCrumb(urlFn) {
  for (const force of [false, true]) {
    const a = await getAuth(force);
    if (!a) return null;
    try {
      return await getJSON(urlFn(encodeURIComponent(a.crumb)), { cookie: a.cookie });
    } catch (e) {
      if (e.status !== 401 && e.status !== 403) throw e;
    }
  }
  return null;
}

function chunks(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// ---------- spark: the main quote source ----------
export function parseSpark(j) {
  const out = {};
  for (const item of j?.spark?.result || []) {
    const r = item?.response?.[0];
    const m = r?.meta;
    if (!m) continue;
    const closes = r.indicators?.quote?.[0]?.close || [];
    const ts = r.timestamp || [];
    const line = [];
    for (let i = 0; i < ts.length; i++) if (closes[i] != null) line.push([ts[i], +closes[i].toFixed(6)]);
    const price = m.regularMarketPrice;
    const prev = m.chartPreviousClose ?? m.previousClose;
    // Regular-session change against the previous close, like Yahoo's portfolio table.
    // ("fulldayChange" also counts after-hours trading, which the regular price doesn't.)
    const change = price != null && prev != null ? price - prev : (m.fulldayChange ?? null);
    const changePct = change != null && prev ? (change / prev) * 100 : (m.regularMarketChangePercent ?? null);
    out[item.symbol] = {
      symbol: item.symbol,
      name: m.longName || m.shortName || item.symbol,
      shortName: m.shortName || m.longName || item.symbol,
      type: m.instrumentType || "",
      currency: m.currency || "",
      exchange: m.fullExchangeName || m.exchangeName || "",
      tz: m.exchangeTimezoneName || "",
      tzShort: m.timezone || "",
      price,
      prevClose: prev ?? (price != null && change != null ? price - change : null),
      change,
      changePct,
      dayLow: m.regularMarketDayLow,
      dayHigh: m.regularMarketDayHigh,
      low52: m.fiftyTwoWeekLow,
      high52: m.fiftyTwoWeekHigh,
      volume: m.regularMarketVolume,
      time: m.regularMarketTime,
      line,
    };
  }
  return out;
}

async function sparkBatch(symbols) {
  const j = await getJSON(
    `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${symbols.map(encodeURIComponent).join(",")}&range=1d&interval=5m`,
  );
  return parseSpark(j);
}

async function quoteBatch(symbols) {
  const j = await withCrumb(
    (crumb) =>
      `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${symbols.map(encodeURIComponent).join(",")}&crumb=${crumb}`,
  );
  const out = {};
  for (const q of j?.quoteResponse?.result || []) {
    out[q.symbol] = {
      avgVol3m: q.averageDailyVolume3Month,
      marketState: q.marketState,
      quoteType: q.quoteType,
      dividendYield: q.dividendYield ?? q.trailingAnnualDividendYield,
      dividendRate: q.trailingAnnualDividendRate,
      exDividendDate: q.exDividendDate,
      marketCap: q.marketCap,
      pe: q.trailingPE,
    };
  }
  return out;
}

// Quotes for many symbols: spark (30 s cache) merged with v7 extras (10 min cache, best effort).
export async function quotes(symbols) {
  symbols = [...new Set(symbols)].filter((s) => SYMBOL_RE.test(s)).slice(0, 300);
  const result = {};
  const missing = [];
  for (const s of symbols) {
    const c = cached(`q:${s}`, 30e3);
    if (c) result[s] = c;
    else missing.push(s);
  }
  const errors = [];
  await Promise.all(
    chunks(missing, 20).map(async (batch) => {
      try {
        const got = await sparkBatch(batch);
        for (const [s, q] of Object.entries(got)) result[s] = put(`q:${s}`, q);
      } catch (e) {
        errors.push(e.message);
        // Serve stale data rather than nothing.
        for (const s of batch) if (cache.has(`q:${s}`)) result[s] = { ...cache.get(`q:${s}`).v, stale: true };
      }
    }),
  );
  const needExtra = symbols.filter((s) => result[s] && cached(`x:${s}`, 10 * 60e3) === undefined);
  if (needExtra.length) {
    await Promise.all(
      chunks(needExtra, 50).map(async (batch) => {
        try {
          const got = (await quoteBatch(batch)) || {};
          for (const s of batch) put(`x:${s}`, got[s] || {});
        } catch {
          /* optional data */
        }
      }),
    );
  }
  for (const s of symbols) if (result[s]) result[s] = { ...result[s], ...(cached(`x:${s}`, 24 * 3600e3) || {}) };
  return { quotes: result, errors: [...new Set(errors)] };
}

// ---------- sector / ETF sector weights (cached 7 days) ----------
const SECTOR_FR = {
  technology: "Technologie",
  industrials: "Industrie",
  financial_services: "Services financiers",
  communication_services: "Communication",
  consumer_cyclical: "Consommation cyclique",
  consumer_defensive: "Consommation de base",
  healthcare: "Santé",
  energy: "Énergie",
  utilities: "Services publics",
  basic_materials: "Matériaux de base",
  realestate: "Immobilier",
  real_estate: "Immobilier",
};
export function sectorKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/&/g, "")
    .replace(/[^a-z]+/g, "_")
    .replace(/^_|_$/g, "");
}
export const sectorLabel = (name) => SECTOR_FR[sectorKey(name)] || name;

export async function profile(symbol) {
  if (!SYMBOL_RE.test(symbol)) throw new Error("symbole invalide");
  const c = cached(`p:${symbol}`, 7 * 86400e3);
  if (c) return c;
  const j = await withCrumb(
    (crumb) =>
      `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=assetProfile,topHoldings,fundProfile&crumb=${crumb}`,
  );
  const r = j?.quoteSummary?.result?.[0];
  const out = { symbol, sectors: {} };
  if (r?.assetProfile?.sector) {
    out.sectors[sectorLabel(r.assetProfile.sector)] = 1;
    out.industry = r.assetProfile.industry || "";
    out.country = r.assetProfile.country || "";
  } else if (r?.topHoldings?.sectorWeightings?.length) {
    for (const w of r.topHoldings.sectorWeightings) {
      for (const [k, v] of Object.entries(w)) {
        const val = v?.raw ?? v;
        if (typeof val === "number" && val > 0) out.sectors[SECTOR_FR[k] || k] = val;
      }
    }
    out.category = r?.fundProfile?.categoryName || "";
  }
  if (!r) return out; // not cached: try again next time
  return put(`p:${symbol}`, out);
}

export async function search(q) {
  q = String(q || "").slice(0, 60);
  if (!q.trim()) return [];
  const c = cached(`s:${q}`, 3600e3);
  if (c) return c;
  const j = await getJSON(
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0`,
  );
  const out = (j?.quotes || [])
    .filter((x) => x.symbol && SYMBOL_RE.test(x.symbol))
    .map((x) => ({
      symbol: x.symbol,
      name: x.longname || x.shortname || x.symbol,
      type: x.typeDisp || x.quoteType || "",
      exchange: x.exchDisp || x.exchange || "",
    }));
  return put(`s:${q}`, out);
}

// Closes for charts. Interval follows the range; intraday ranges are cached 5 min, others 1 h.
export const HISTORY = {
  "5d": "15m",
  "1mo": "1d",
  "3mo": "1d",
  "6mo": "1d",
  ytd: "1d",
  "1y": "1d",
  "2y": "1d",
  "5y": "1wk",
  max: "1wk",
};
export async function history(symbol, range = "1y") {
  if (!SYMBOL_RE.test(symbol)) throw new Error("symbole invalide");
  if (!HISTORY[range]) range = "1y";
  const interval = HISTORY[range];
  const key = `h:${symbol}:${range}`;
  const c = cached(key, interval.endsWith("m") ? 5 * 60e3 : 3600e3);
  if (c) return c;
  const j = await getJSON(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`,
  );
  const r = j?.chart?.result?.[0];
  const ts = r?.timestamp || [];
  const cl = r?.indicators?.quote?.[0]?.close || [];
  const pts = [];
  for (let i = 0; i < ts.length; i++) if (cl[i] != null) pts.push([ts[i], +cl[i].toFixed(6)]);
  return put(key, { symbol, currency: r?.meta?.currency || "", interval, points: pts });
}

// Many symbols at once, 4 requests in flight. A symbol that fails is left out (listed in errors).
export async function histories(symbols, range) {
  symbols = [...new Set(symbols)].filter((s) => SYMBOL_RE.test(s)).slice(0, 80);
  const out = {};
  const errors = {};
  let i = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (i < symbols.length) {
        const s = symbols[i++];
        try {
          out[s] = await history(s, range);
        } catch (e) {
          errors[s] = e.message;
        }
      }
    }),
  );
  return { range: HISTORY[range] ? range : "1y", histories: out, errors };
}
