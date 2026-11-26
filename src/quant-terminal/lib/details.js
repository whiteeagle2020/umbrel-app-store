// Perpetual-futures stats for the Details tab: funding rate and open interest.
// Public endpoints only, no key: Binance USD-M futures first, then Bybit linear perpetuals.
import { resolve, kindOf } from "./providers.js";

const OFFLINE = process.env.QT_OFFLINE === "1";
const cache = new Map();

async function getJson(url) {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} returned HTTP ${res.status}`);
  return res.json();
}

// BINANCE:BTCUSDT, BINANCE:BTCUSDT.P, KRAKEN:XMRUSD, COINBASE:BTC-USD -> BTC / XMR
export function baseCoin(ticker) {
  return String(ticker || "")
    .toUpperCase()
    .replace(/\.P$|PERP$/, "")
    .replace(/[-/]?(USDT|USDC|FDUSD|USD|EUR)$/, "");
}

async function fromBinance(pair) {
  const [p, oi] = await Promise.all([
    getJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${pair}`),
    getJson(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${pair}`),
  ]);
  const mark = +p.markPrice;
  return {
    source: "Binance futures",
    pair,
    fundingRate: +p.lastFundingRate,
    nextFunding: +p.nextFundingTime || null,
    markPrice: mark,
    openInterest: +oi.openInterest,
    openInterestUsd: +oi.openInterest * mark,
  };
}

async function fromBybit(pair) {
  const j = await getJson(`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${pair}`);
  const r = j?.result?.list?.[0];
  if (j.retCode || !r) throw new Error(`Bybit: ${j.retMsg || "no such perpetual"}`);
  return {
    source: "Bybit",
    pair,
    fundingRate: +r.fundingRate,
    nextFunding: +r.nextFundingTime || null,
    markPrice: +r.markPrice,
    openInterest: +r.openInterest,
    openInterestUsd: +r.openInterestValue,
  };
}

export async function derivStats(rawSymbol) {
  const sym = await resolve(rawSymbol);
  if (kindOf(sym.id) !== "crypto") return { available: false, reason: "Only crypto has perpetual futures." };
  if (OFFLINE) return { available: false, reason: "Offline" };
  const pair = `${baseCoin(sym.ticker)}USDT`;
  const hit = cache.get(pair);
  if (hit && Date.now() - hit.at < 30e3) return hit.value;
  let value;
  try {
    value = { available: true, ...(await fromBinance(pair)) };
  } catch (e1) {
    try {
      value = { available: true, ...(await fromBybit(pair)) };
    } catch (e2) {
      value = { available: false, reason: `No perpetual found for ${pair} (${e2.message})` };
    }
  }
  cache.set(pair, { at: Date.now(), value });
  return value;
}
