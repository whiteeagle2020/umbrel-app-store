// Details (side tab): a symbol overview like TradingView's info panel, for the active chart.
// Price and change, bid/ask (crypto), volume vs its 30-day average, day and 52-week ranges,
// the latest headline, perpetual funding and open interest (crypto), and performance.
import { api, esc, fmtPct, fmtPrice, fmtNum, ticker, exchange } from "./api.js";

const DAY = 86400;
let timer = null;
let names = {};

export function stopDetails() {
  clearInterval(timer);
  timer = null;
}

const range = (label, lo, hi, now) => {
  const pos = hi > lo ? Math.min(100, Math.max(0, ((now - lo) / (hi - lo)) * 100)) : 50;
  return `<div class="dt-range"><div class="dt-range-lbl"><span>${fmtPrice(lo)}</span><span class="muted">${label}</span><span>${fmtPrice(hi)}</span></div>
    <div class="dt-bar"><div class="dt-fill" style="width:${pos}%"></div><div class="dt-mark" style="left:${pos}%"></div></div></div>`;
};

function performance(bars) {
  const last = bars.at(-1);
  if (!last) return [];
  const t = last.time;
  const closeAt = (time) => {
    let c = null;
    for (const b of bars) {
      if (b.time > time) break;
      c = b.close;
    }
    return c;
  };
  const ytd = Date.UTC(new Date(t * 1000).getUTCFullYear(), 0, 1) / 1000 - 1;
  const periods = [
    ["1S", t - 7 * DAY],
    ["1M", t - 30 * DAY],
    ["3M", t - 91 * DAY],
    ["6M", t - 182 * DAY],
    ["YTD", ytd],
    ["1A", t - 365 * DAY],
    ["5A", t - 5 * 365 * DAY],
  ];
  return periods.map(([label, from]) => {
    const base = from >= bars[0].time ? closeAt(from) : null;
    return { label, pct: base ? ((last.close - base) / base) * 100 : null };
  });
}

async function nameOf(sym) {
  if (names[sym] !== undefined) return names[sym];
  try {
    const hits = await api.search(ticker(sym));
    names[sym] = hits.find((h) => h.symbol === sym)?.name?.trim() || "";
  } catch {
    names[sym] = "";
  }
  return names[sym];
}

export async function renderDetails(el, app, { quiet = false } = {}) {
  const sym = app.active?.cfg.symbol;
  if (!sym) return;
  if (!quiet) el.innerHTML = `<div class="pad hint-text">Chargement de ${esc(ticker(sym))}…</div>`;
  const isCrypto = ["BINANCE", "BYBIT", "BLOFIN", "COINBASE", "KRAKEN"].includes(exchange(sym));

  const [quotes, daily, name, spread, derivs, news] = await Promise.all([
    api.quotes([sym]).catch(() => ({})),
    api.candles(sym, "1D", 2000).then((r) => r.candles).catch(() => []),
    nameOf(sym),
    isCrypto ? api.get(`/api/spread?symbol=${encodeURIComponent(sym)}`).catch(() => null) : null,
    isCrypto ? api.get(`/api/derivs?symbol=${encodeURIComponent(sym)}`).catch(() => null) : null,
    quiet && el._news?.sym === sym ? el._news.data : api.get(`/api/news?symbol=${encodeURIComponent(sym)}`).catch(() => null),
  ]);
  if (app.active?.cfg.symbol !== sym) return; // the chart changed while loading
  el._news = { sym, data: news };

  const last = daily.at(-1);
  const q = quotes[sym] || {};
  const price = Number.isFinite(q.price) ? q.price : last?.close;
  const pct = Number.isFinite(q.changePct) ? q.changePct : null;
  const chg = pct != null && price ? price - price / (1 + pct / 100) : null;
  const cls = (v) => (v == null ? "" : v >= 0 ? "up" : "down");

  const prev30 = daily.slice(-31, -1);
  const avgVol = prev30.length ? prev30.reduce((s, b) => s + (b.volume || 0), 0) / prev30.length : null;
  const vol = last?.volume;
  const volMax = Math.max(vol || 0, avgVol || 0) || 1;

  const yearBars = last ? daily.filter((b) => b.time >= last.time - 365 * DAY) : [];
  const lo52 = yearBars.length ? Math.min(...yearBars.map((b) => b.low)) : null;
  const hi52 = yearBars.length ? Math.max(...yearBars.map((b) => b.high)) : null;

  const headline = news?.items?.[0];
  if (headline && !headline.ago && headline.time) {
    const m = Math.round((Date.now() - headline.time) / 60000);
    headline.ago = m < 60 ? `il y a ${m} min` : m < 1440 ? `il y a ${Math.round(m / 60)} h` : new Date(headline.time).toLocaleDateString();
  }
  const perf = performance(daily);
  const nextFunding = derivs?.nextFunding ? new Date(derivs.nextFunding).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";

  el.innerHTML = `<div class="dt">
    <div class="dt-head"><b class="dt-sym">${esc(ticker(sym))}</b><span class="muted">${esc(exchange(sym))}</span></div>
    ${name ? `<div class="dt-name muted">${esc(name)}</div>` : ""}
    <div class="dt-price"><span class="dt-last">${fmtPrice(price)}</span>
      <span class="${cls(chg)}">${chg == null ? "" : `${chg >= 0 ? "+" : ""}${fmtPrice(chg)}`}</span>
      <span class="${cls(pct)}">${fmtPct(pct)}</span></div>
    ${isCrypto ? `<div class="dt-status up">● Marché ouvert 24h/24</div>` : last ? `<div class="dt-status muted">Dernière séance : ${new Date(last.time * 1000).toLocaleDateString()}</div>` : ""}
    ${spread ? `<div class="dt-book"><span class="dt-bid" title="Meilleur prix d'achat">${fmtPrice(spread.bid)}</span><span class="dt-ask" title="Meilleur prix de vente">${fmtPrice(spread.ask)}</span><span class="muted" title="Écart achat/vente">${spread.spreadPct.toFixed(3)}%</span></div>` : ""}

    ${vol != null && (vol > 0 || avgVol > 0) ? `<div class="dt-sec"><div class="dt-range-lbl"><span class="muted">Volume</span><span class="muted">Volume moyen (30 j)</span></div>
      <div class="dt-range-lbl"><b>${fmtNum(vol)}</b><b>${fmtNum(avgVol)}</b></div>
      <div class="dt-vol"><div style="width:${(vol / volMax) * 100}%" class="dt-vol-a"></div></div>
      <div class="dt-vol"><div style="width:${((avgVol || 0) / volMax) * 100}%" class="dt-vol-b"></div></div></div>` : ""}
    ${last ? range("Plage de la journée", last.low, last.high, price) : ""}
    ${lo52 != null ? range("Plage sur 52 sem.", lo52, hi52, price) : ""}

    ${headline ? `<a class="dt-news" href="${esc(headline.url)}" target="_blank" rel="noopener"><div class="dt-news-top"><b>Actualités</b>${headline.ago ? ` · <span class="muted">${esc(headline.ago)}</span>` : ""}</div><div>${esc(headline.title)}</div><div class="muted dt-more" data-more>Plus d'actualités ›</div></a>` : ""}

    ${derivs?.available ? `<div class="dt-sec"><h4>Statistiques clés</h4><div class="hint-text">Contrat perpétuel ${esc(derivs.pair)} sur ${esc(derivs.source)}</div>
      <div class="dt-kv"><span>Intérêt ouvert</span><b>${fmtNum(derivs.openInterestUsd)} $</b></div>
      <div class="dt-kv"><span>Intérêt ouvert (en ${esc(derivs.pair.replace(/USDT$/, ""))})</span><b>${fmtNum(derivs.openInterest)}</b></div>
      <div class="dt-kv"><span>Taux de financement</span><b class="${cls(derivs.fundingRate)}">${(derivs.fundingRate * 100).toFixed(4)}%</b></div>
      ${nextFunding ? `<div class="dt-kv"><span>Prochain financement</span><b>${nextFunding}</b></div>` : ""}
      <div class="dt-kv"><span>Prix de marque</span><b>${fmtPrice(derivs.markPrice)}</b></div></div>` : ""}

    ${perf.length ? `<div class="dt-sec"><h4>Performance</h4><div class="dt-perf">${perf
      .map((p) => `<div class="dt-cell ${p.pct == null ? "" : p.pct >= 0 ? "pos" : "neg"}"><b>${fmtPct(p.pct)}</b><span>${p.label}</span></div>`)
      .join("")}</div></div>` : ""}
    <div class="hint-text dt-foot">Mise à jour toutes les 20 s</div>
  </div>`;

  el.querySelector("[data-more]")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    app.panels?.showSide?.("news");
  });

  stopDetails();
  timer = setInterval(() => {
    if (!document.hidden && el.isConnected) renderDetails(el, app, { quiet: true });
  }, 20000);
}
