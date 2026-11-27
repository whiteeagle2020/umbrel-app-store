// Osmium (crystalline, per gram) from osmium-preis.com: one reference price per day since 2017.
// Osmium isn't traded on any exchange; this is the daily price published by the crystalline
// osmium trade, the series the site draws its own chart from. EUR, USD and CHF.
// Symbols: METAL:OSMIUMEUR, METAL:OSMIUMUSD, METAL:OSMIUMCHF (type OSMIUM/EUR, OSMIUMUSD, ...).
import { parseTf, resample } from "../public/lib/series.js";

const OFFLINE = process.env.QT_OFFLINE === "1";
export const CURRENCIES = ["EUR", "USD", "CHF"];
const TTL_MS = 60 * 60 * 1000; // the price changes once a day: ask the site at most once an hour
const cache = new Map();

const bad = (message) => Object.assign(new Error(message), { status: 400 });

// "OSMIUM", "OSMIUM/EUR", "OSMIUM:USD", "OSMIUMEUR", "METAL:OSMIUMEUR", "XOS/EUR" -> "EUR" | null
export function osmiumCurrency(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  const m = /^(?:METAL:)?(?:OSMIUM|XOS)(?:[-/:]?([A-Z]{3}))?$/.exec(s);
  if (!m) return null;
  const cur = m[1] || "EUR";
  if (!CURRENCIES.includes(cur)) throw bad(`Osmium is published in ${CURRENCIES.join(", ")} only`);
  return cur;
}

// The site's points are midnight in Germany; keep the calendar day, as midnight UTC like daily bars elsewhere.
function dayUtc(ms) {
  const d = new Date(ms + 3 * 3600e3);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
}

export function parseSeries(points) {
  if (!Array.isArray(points)) throw new Error("osmium-preis.com sent no price list");
  const byDay = new Map();
  for (const p of points) {
    const [t, v] = Array.isArray(p) ? p : [];
    if (Number.isFinite(t) && Number.isFinite(v) && v > 0) byDay.set(dayUtc(t), v);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  // One price a day: each bar opens at the previous day's price so the candle shows the day's change.
  return days.map((time, i) => {
    const close = byDay.get(time);
    const open = i ? byDay.get(days[i - 1]) : close;
    return { time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 0 };
  });
}

async function fetchDaily(cur) {
  const hit = cache.get(cur);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.bars;
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const url = `https://www.osmium-preis.com/en/price/${cur.toLowerCase()}/x/daily/${today}.json?get=json`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (Quant Terminal)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`osmium-preis.com returned HTTP ${res.status}`);
    const bars = parseSeries(await res.json());
    if (bars.length < 2) throw new Error("osmium-preis.com sent too few prices");
    cache.set(cur, { at: Date.now(), bars });
    return bars;
  } catch (e) {
    if (hit) return hit.bars; // the site is down: keep showing the last prices we had
    throw Object.assign(new Error(`Osmium price unavailable: ${e.message}`), { upstream: true });
  }
}

export async function osmiumCandles(cur, tf, limit) {
  const { seconds } = parseTf(tf);
  if (seconds < 86400)
    throw bad("Osmium has one price a day: use 1D, 1W or 1M.");
  if (OFFLINE) throw bad("Osmium needs the internet");
  const daily = await fetchDaily(cur);
  const candles = tf === "1D" ? daily : resample(daily, tf);
  return {
    symbol: `METAL:OSMIUM${cur}`,
    tf,
    provider: "osmium-preis.com",
    candles: candles.slice(-limit),
    notes: ["Crystalline osmium, price per gram. One reference price a day, not an exchange price."],
  };
}
