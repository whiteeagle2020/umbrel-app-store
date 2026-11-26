// Performance over time of a set of portfolios, and of benchmark indices on the same dates.
// Pure functions, shared by the page and the tests.
//
// Performance is time-weighted (TWR): each step's return is (value now − money put in during the
// step) / value before. Buying more shares therefore doesn't count as a gain, which makes the
// curve comparable with an index. "Value" and "net invested" are also returned for the € view.
import { unit, fxSymbol } from "./calc.js";

const DAY = 86400;
const dayOf = (t) => Math.floor(t / DAY);
const lotDay = (d) => (d ? Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000 / DAY) : -Infinity);

// Bucket key so that bars of different exchanges line up.
export function bucket(interval) {
  if (interval === "1wk") return (t) => Math.floor((dayOf(t) + 3) / 7); // Monday-based weeks
  if (interval === "1d" || interval === "1mo") return dayOf;
  const step = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600, "1h": 3600 }[interval] || 300;
  return (t) => Math.floor(t / step);
}

// points [[t, v]...] -> array aligned on keys: last value at or before each key, the first
// value before the series starts (backfill), null if the series is empty.
function align(points, keys, keyOf, anchor) {
  const byKey = new Map();
  for (const [t, v] of points || []) if (v != null) byKey.set(keyOf(t), v);
  const out = [];
  let last = anchor ?? null;
  for (const k of keys) {
    if (byKey.has(k)) last = byKey.get(k);
    out.push(last);
  }
  const first = out.find((v) => v != null);
  if (first == null) return null;
  for (let i = 0; i < out.length && out[i] == null; i++) out[i] = first;
  return out;
}

/**
 * lots:      merged lots of the portfolios [{symbol, date, qty, price, fees}]
 * series:    {symbol: {points, currency}} closes of held symbols, benchmarks and FX pairs
 * opts:      {base, interval, benchmarks: [symbols], start: unix s (optional trim),
 *             anchors: {symbol: price before the first point} (1-day view), fxNow: {pair: rate}}
 */
export function performance(lots, series, opts) {
  const { base = "EUR", interval = "1d", benchmarks = [], anchors = {}, fxNow = {} } = opts;
  const keyOf = bucket(interval);
  const held = [...new Set(lots.map((l) => l.symbol))];
  const missing = held.filter((s) => !series[s]?.points?.length);
  const usable = held.filter((s) => !missing.includes(s));

  // Timeline: dates where at least one held symbol traded (benchmarks alone if nothing is held).
  const rep = new Map();
  for (const s of usable.length ? usable : benchmarks)
    for (const [t] of series[s]?.points || []) {
      const k = keyOf(t);
      if (!rep.has(k) || t < rep.get(k)) rep.set(k, t);
    }
  let keys = [...rep.keys()].sort((a, b) => a - b);
  if (opts.start != null) {
    const sk = keyOf(opts.start);
    const trimmed = keys.filter((k) => k >= sk);
    if (trimmed.length > 1) keys = trimmed;
  }
  const times = keys.map((k) => rep.get(k));
  const n = keys.length;
  const result = { t: times, value: [], invested: [], perf: [], bench: {}, missing };
  if (n < 2) return result;

  const price = {};
  const factor = {};
  const fxArr = {};
  for (const s of usable) {
    price[s] = align(series[s].points, keys, keyOf, anchors[s]);
    const u = unit(series[s].currency);
    factor[s] = u.factor;
    if (u.cur && u.cur !== base && !fxArr[u.cur]) {
      const pair = fxSymbol(u.cur, base);
      fxArr[u.cur] = align(series[pair]?.points, keys, keyOf, fxNow[pair]) || keys.map(() => fxNow[pair] ?? null);
    }
  }
  const fxAt = (s, i) => {
    const { cur } = unit(series[s].currency);
    return !cur || cur === base ? 1 : fxArr[cur]?.[i];
  };

  // Lots by the first timeline step that includes them.
  const usableLots = lots.filter((l) => usable.includes(l.symbol));
  const qty = Object.fromEntries(usable.map((s) => [s, 0]));
  let cum = 1;
  let invested = 0;
  let prevValue = 0;
  let included = 0;
  const sorted = [...usableLots].sort((a, b) => lotDay(a.date) - lotDay(b.date));
  for (let i = 0; i < n; i++) {
    const today = dayOf(times[i]);
    let flow = 0;
    while (included < sorted.length && lotDay(sorted[included].date) <= today) {
      const l = sorted[included++];
      const q = Number(l.qty) || 0;
      qty[l.symbol] = Math.max(0, qty[l.symbol] + q);
      const fx = fxAt(l.symbol, i) ?? 0;
      flow += (q * (Number(l.price) || 0) + (Number(l.fees) || 0)) * factor[l.symbol] * fx;
    }
    let value = 0;
    for (const s of usable) if (qty[s]) value += qty[s] * price[s][i] * factor[s] * (fxAt(s, i) ?? 0);
    if (i === 0) invested = flow;
    else {
      invested += flow;
      if (prevValue > 0) cum *= (value - flow) / prevValue;
    }
    // Shares bought before the first step: the 1-day view starts from yesterday's close.
    if (i === 0 && Object.keys(anchors).length) {
      let start = 0;
      for (const s of usable) if (qty[s] && anchors[s] != null) start += qty[s] * anchors[s] * factor[s] * (fxAt(s, 0) ?? 0);
      if (start > 0) cum = value / start;
      result.startValue = start;
    }
    prevValue = value;
    result.value.push(value);
    result.invested.push(invested);
    result.perf.push((cum - 1) * 100);
  }

  for (const b of benchmarks) {
    const arr = align(series[b]?.points, keys, keyOf, anchors[b]);
    if (!arr) continue;
    const b0 = anchors[b] ?? arr[0];
    result.bench[b] = arr.map((v) => (v / b0 - 1) * 100);
  }
  return result;
}
