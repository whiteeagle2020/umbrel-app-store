// Portfolio arithmetic. Pure functions, shared by the page and the tests.
// Prices and lot prices stay in the quote's own units (pence for "GBp" London lines);
// unit() turns them into a real currency, fx() into the base currency (EUR by default).
// Costs are converted at today's exchange rate, like Yahoo's portfolio totals.

const MINOR = { GBp: ["GBP", 0.01], GBX: ["GBP", 0.01], ZAc: ["ZAR", 0.01], ILA: ["ILS", 0.01] };

export function unit(currency) {
  const m = MINOR[currency];
  return m ? { cur: m[0], factor: m[1] } : { cur: currency || "", factor: 1 };
}

// Yahoo FX symbol giving how many `base` for one `cur`
export const fxSymbol = (cur, base) => `${cur}${base}=X`;

export function fxNeeded(quotes, base) {
  const out = new Set();
  for (const q of Object.values(quotes || {})) {
    const { cur } = unit(q.currency);
    if (cur && cur !== base) out.add(fxSymbol(cur, base));
  }
  return [...out];
}

export function rate(cur, base, fxQuotes) {
  if (!cur || cur === base) return 1;
  const q = fxQuotes?.[fxSymbol(cur, base)];
  return q?.price ? q.price : null;
}

// Lots of one symbol -> quantity, cost basis (raw units), realised gain (raw units).
// Average-cost method: a sale takes its share of the average cost.
export function aggregateLots(lots) {
  let qty = 0;
  let cost = 0;
  let realized = 0;
  const sorted = [...lots].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  for (const l of sorted) {
    const q = Number(l.qty) || 0;
    const p = Number(l.price) || 0;
    const f = Number(l.fees) || 0;
    if (q > 0) {
      qty += q;
      cost += q * p + f;
    } else if (q < 0) {
      const sold = Math.min(-q, qty);
      const avg = qty > 0 ? cost / qty : 0;
      realized += sold * p - f - sold * avg;
      cost -= sold * avg;
      qty -= sold;
    }
  }
  if (Math.abs(qty) < 1e-9) {
    qty = 0;
    cost = 0;
  }
  return { qty, cost, avgCost: qty ? cost / qty : 0, realized };
}

// lists: portfolios to merge (one for a single portfolio, all of them for "Tout")
// Returns one row per symbol, in the order the symbols appear in the lists.
export function positions(lists, quotes, fxQuotes, base = "EUR") {
  const order = [];
  const lotsBy = {};
  for (const l of lists) {
    for (const s of l.symbols || []) if (!order.includes(s)) order.push(s);
    for (const lot of l.lots || []) {
      if (!order.includes(lot.symbol)) order.push(lot.symbol);
      (lotsBy[lot.symbol] ||= []).push(lot);
    }
  }
  return order.map((symbol) => {
    const q = quotes?.[symbol] || null;
    const agg = aggregateLots(lotsBy[symbol] || []);
    const { cur, factor } = unit(q?.currency);
    const fx = q ? rate(cur, base, fxQuotes) : null;
    const row = { symbol, quote: q, lots: lotsBy[symbol] || [], ...agg, cur, factor, fx };
    if (q?.price != null && fx != null && agg.qty) {
      row.valueNative = agg.qty * q.price * factor;
      row.value = row.valueNative * fx;
      row.costBase = agg.cost * factor * fx;
      row.gain = row.value - row.costBase;
      row.gainPct = row.costBase ? (row.gain / row.costBase) * 100 : null;
      row.dayGain = q.change != null ? agg.qty * q.change * factor * fx : 0;
      row.realizedBase = agg.realized * factor * fx;
    }
    return row;
  });
}

export function totals(rows) {
  let value = 0;
  let cost = 0;
  let day = 0;
  let realized = 0;
  let missing = 0;
  for (const r of rows) {
    if (!r.qty) continue;
    if (r.value == null) {
      missing++;
      continue;
    }
    value += r.value;
    cost += r.costBase;
    day += r.dayGain;
    realized += r.realizedBase || 0;
  }
  const prev = value - day;
  return {
    value,
    cost,
    gain: value - cost,
    gainPct: cost ? ((value - cost) / cost) * 100 : null,
    day,
    dayPct: prev ? (day / prev) * 100 : null,
    realized,
    missing,
  };
}

// Group the value of the positions by a key -> [{label, value, pct}] largest first.
// keyFn may return a string, or an object {label: weight} to split one position (ETF sectors).
export function allocation(rows, keyFn) {
  const acc = {};
  let total = 0;
  for (const r of rows) {
    if (!r.value || r.value <= 0) continue;
    let k = keyFn(r);
    if (!k || typeof k === "string") k = { [k || "Autre"]: 1 };
    const sum = Object.values(k).reduce((a, b) => a + b, 0) || 1;
    for (const [label, w] of Object.entries(k)) {
      acc[label] = (acc[label] || 0) + (r.value * w) / sum;
    }
    total += r.value;
  }
  return Object.entries(acc)
    .map(([label, value]) => ({ label, value, pct: total ? (value / total) * 100 : 0 }))
    .sort((a, b) => b.value - a.value);
}

export const typeLabel = (t) =>
  ({ EQUITY: "Actions", ETF: "ETF", MUTUALFUND: "Fonds", CRYPTOCURRENCY: "Crypto", INDEX: "Indices", CURRENCY: "Devises", FUTURE: "Futures" })[
    String(t || "").toUpperCase()
  ] || "Autre";
