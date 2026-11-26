// Mon Portefeuille — page logic. Data lives on the server (/api/state); quotes come from /api/quotes.
import { positions, totals, allocation, fxNeeded, typeLabel, aggregateLots, unit } from "./calc.js";
import { parseYahooExport, parseSymbolList, parseNum } from "./csv.js";
import { performance as perfCalc } from "./perf.js";
import { drawChart } from "./chart.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const COLORS = ["#1f6fd1", "#22b8a7", "#c8102e", "#f2a900", "#8e44ad", "#e67e22", "#2ecc71", "#7f8c8d", "#e84393", "#34495e", "#16a085", "#d35400"];

// ---------- state ----------
let S = { rev: 0, data: { settings: { base: "EUR", hide: false, refresh: 60 }, lists: [] } };
let quotes = {};
let fx = {};
let profiles = JSON.parse(localStorage.getItem("pf.profiles") || "{}");
const ui = Object.assign({ section: "portfolio", list: "all", watch: "", tab: "summary", sort: null, asc: false, perfRange: "1y", perfMode: "pct", bench: ["^FCHI", "^GSPC"] }, JSON.parse(localStorage.getItem("pf.ui") || "{}"));
const saveUi = () => localStorage.setItem("pf.ui", JSON.stringify(ui));
let lastUpdate = 0;
let lastError = "";

const D = () => S.data;
const base = () => D().settings.base || "EUR";
const hide = () => !!D().settings.hide;
const portfolios = () => D().lists.filter((l) => l.kind === "portfolio");
const watchlists = () => D().lists.filter((l) => l.kind === "watchlist");
const listById = (id) => D().lists.find((l) => l.id === id);

// ---------- formatting ----------
const nf = (d) => new Intl.NumberFormat("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmt = (v, d = 2) => (v == null || !Number.isFinite(v) ? "–" : nf(d).format(v));
const priceDigits = (v) => (v == null ? 2 : Math.abs(v) < 1 ? 4 : Math.abs(v) >= 10000 ? 0 : 2);
const fmtPrice = (v) => fmt(v, priceDigits(v));
const sign = (v) => (v > 0 ? "+" : "");
const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const pct = (v) => (v == null || !Number.isFinite(v) ? "–" : `<span class="${cls(v)}">${sign(v)}${fmt(v)} %</span>`);
const chg = (v, d) => (v == null || !Number.isFinite(v) ? "–" : `<span class="${cls(v)}">${sign(v)}${fmt(v, d ?? priceDigits(v))}</span>`);
const MASK = "•••••";
const money = (v, { signed = false, color = false } = {}) => {
  if (hide()) return MASK;
  if (v == null || !Number.isFinite(v)) return "–";
  const s = `${signed ? sign(v) : ""}${fmt(v)} ${curSym(base())}`;
  return color ? `<span class="${cls(v)}">${s}</span>` : s;
};
const curSym = (c) => ({ EUR: "€", USD: "$", GBP: "£", CHF: "CHF", JPY: "¥" })[c] || c;
function fmtVol(v) {
  if (v == null) return "–";
  if (v >= 1e9) return `${fmt(v / 1e9, 3)} Md`;
  if (v >= 1e6) return `${fmt(v / 1e6, 3)} M`;
  return fmt(v, 0);
}
function fmtTime(q) {
  if (!q?.time) return "–";
  const d = new Date(q.time * 1000);
  const today = new Date().toDateString() === d.toDateString();
  try {
    const opts = { timeZone: q.tz || undefined, hour: "2-digit", minute: "2-digit" };
    if (!today) Object.assign(opts, { day: "2-digit", month: "2-digit" });
    return `${new Intl.DateTimeFormat("fr-FR", opts).format(d)} ${esc(q.tzShort || "")}`;
  } catch {
    return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }
}

// ---------- server ----------
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { "x-pf": "1", "Content-Type": "application/json", ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, body: j });
  return j;
}
let saveTimer = null;
let saving = Promise.resolve();
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saving = saving.then(async () => {
      try {
        const r = await api("/api/state", { method: "PUT", body: JSON.stringify({ rev: S.rev, data: S.data }) });
        S = r;
      } catch (e) {
        if (e.status === 409 && e.body?.data) {
          S = { rev: e.body.rev, data: e.body.data };
          toast("Les données ont été modifiées sur un autre appareil : rechargées. Refaites la dernière modification.");
          render();
        } else toast(`Enregistrement impossible : ${e.message}`);
      }
    });
  }, 250);
}
const commit = () => {
  save();
  render();
};

// ---------- quotes ----------
function allSymbols() {
  const set = new Set();
  for (const l of D().lists) {
    l.symbols.forEach((s) => set.add(s));
    l.lots.forEach((x) => set.add(x.symbol));
  }
  return [...set];
}
async function fetchQuotes(symbols) {
  const out = {};
  const errs = [];
  for (let i = 0; i < symbols.length; i += 100) {
    const j = await api(`/api/quotes?symbols=${symbols.slice(i, i + 100).map(encodeURIComponent).join(",")}`);
    Object.assign(out, j.quotes);
    errs.push(...(j.errors || []));
  }
  return { out, errs };
}
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  setStatus("Mise à jour…");
  try {
    const syms = allSymbols();
    if (ui.perfRange === "1d") for (const b of ui.bench) if (!syms.includes(b)) syms.push(b);
    if (syms.length) {
      const { out, errs } = await fetchQuotes(syms);
      Object.assign(quotes, out);
      const need = fxNeeded(quotes, base());
      if (need.length) Object.assign(fx, (await fetchQuotes(need)).out);
      lastError = errs[0] || "";
    }
    lastUpdate = Date.now();
    localStorage.setItem("pf.quotes", JSON.stringify({ quotes, fx }));
    render();
    loadProfiles();
  } catch (e) {
    lastError = e.message;
  } finally {
    refreshing = false;
    setStatus();
  }
}
function setStatus(text) {
  const el = $("#status");
  el.classList.toggle("err", !text && !!lastError);
  el.textContent = text || (lastError ? `⚠ ${lastError}` : lastUpdate ? `Mis à jour ${new Date(lastUpdate).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "");
}
let profilesLoading = false;
async function loadProfiles() {
  if (profilesLoading) return;
  const week = 7 * 86400e3;
  const need = [...new Set(portfolios().flatMap((l) => [...l.symbols, ...l.lots.map((x) => x.symbol)]))].filter(
    (s) => !profiles[s] || Date.now() - profiles[s].t > week,
  );
  if (!need.length) return;
  profilesLoading = true;
  try {
    for (let i = 0; i < need.length; i += 10) {
      const j = await api(`/api/profiles?symbols=${need.slice(i, i + 10).map(encodeURIComponent).join(",")}`);
      for (const [s, p] of Object.entries(j)) profiles[s] = { t: Date.now(), sectors: p.sectors || {} };
    }
    localStorage.setItem("pf.profiles", JSON.stringify(profiles));
    renderCards();
  } catch {
    /* sectors are optional */
  } finally {
    profilesLoading = false;
  }
}

// ---------- current view ----------
function currentLists() {
  if (ui.section === "watchlist") {
    const w = listById(ui.watch) || watchlists()[0];
    return w ? [w] : [];
  }
  if (ui.list === "all") return portfolios();
  const p = listById(ui.list);
  return p ? [p] : portfolios();
}
function currentList() {
  // the list that "add symbol" / list menu act on (null for "Tout")
  if (ui.section === "watchlist") return listById(ui.watch) || watchlists()[0] || null;
  return ui.list === "all" ? null : listById(ui.list) || null;
}

// ---------- render ----------
function render() {
  document.querySelectorAll(".section-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.section === ui.section));
  renderChips();
  const lists = currentLists();
  const rows = positions(lists, quotes, fx, base());
  const tot = totals(rows);
  renderSummary(lists, tot);
  renderPerf();
  renderTable(lists, rows, tot);
  renderCards(rows, tot);
  setStatus();
}

function renderChips() {
  const el = $("#chips");
  if (ui.section === "portfolio") {
    const ps = portfolios();
    if (ui.list !== "all" && !listById(ui.list)) ui.list = "all";
    el.innerHTML =
      (ps.length > 1 ? `<button class="chip ${ui.list === "all" ? "on" : ""}" data-act="pick" data-id="all">Tout</button>` : "") +
      ps.map((p) => `<button class="chip ${ui.list === p.id || (ps.length === 1 && ui.list === "all") ? "on" : ""}" data-act="pick" data-id="${p.id}">${esc(p.name)}</button>`).join("") +
      `<button class="chip add" data-act="newList" data-kind="portfolio">+ Nouveau portefeuille</button>`;
  } else {
    const ws = watchlists();
    if (!listById(ui.watch) && ws[0]) ui.watch = ws[0].id;
    el.innerHTML =
      ws.map((w) => `<button class="chip ${ui.watch === w.id ? "on" : ""}" data-act="pick" data-id="${w.id}">${esc(w.name)}</button>`).join("") +
      `<button class="chip add" data-act="newList" data-kind="watchlist">+ Nouvelle liste</button>`;
  }
}

function renderSummary(lists, t) {
  const el = $("#summary");
  if (ui.section !== "portfolio" || !lists.length) return (el.innerHTML = "");
  el.innerHTML = `
    <h3>Résumé des avoirs <button class="icon-btn small" data-act="hide" title="${hide() ? "Afficher" : "Masquer"} les montants">${hide() ? "🙈" : "👁"}</button></h3>
    <span class="big">${money(t.value)}</span>
    <span class="sep"></span>
    <div class="kv"><span>Variation du jour</span><span>${money(t.day, { signed: true, color: true })} ${pct(t.dayPct)}</span></div>
    <span class="sep"></span>
    <div class="kv"><span>Gains/pertes non réalisés</span><span>${money(t.gain, { signed: true, color: true })} ${pct(t.gainPct)}</span></div>
    <span class="sep"></span>
    <div class="kv"><span>Coût de base</span><span>${money(t.cost)}</span></div>
    ${t.realized ? `<span class="sep"></span><div class="kv"><span>Gains réalisés</span><span>${money(t.realized, { signed: true, color: true })}</span></div>` : ""}
    ${t.missing ? `<span class="muted">(${t.missing} valeur(s) sans cours)</span>` : ""}`;
}

function rangeBar(lo, hi, v) {
  if (lo == null || hi == null || v == null || hi <= lo) return "–";
  const p = Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  return `<div class="range"><div class="track"><div class="fill" style="left:0;width:${p}%"></div><div class="dot" style="left:${p}%"></div></div><div class="ends"><span>${fmtPrice(lo)}</span><span>${fmtPrice(hi)}</span></div></div>`;
}
function sparkline(q, w = 90, h = 30) {
  const pts = q?.line || [];
  if (pts.length < 2) return "";
  const vals = pts.map((p) => p[1]);
  const ref = q.prevClose ?? vals[0];
  let lo = Math.min(...vals, ref);
  let hi = Math.max(...vals, ref);
  if (hi === lo) hi = lo + 1;
  const x = (i) => (i / (pts.length - 1)) * w;
  const y = (v) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  const color = (q.change ?? vals.at(-1) - ref) >= 0 ? "var(--up)" : "var(--down)";
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const yr = y(ref).toFixed(1);
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}L${w},${yr}L0,${yr}Z" fill="${color}" opacity=".12"/><line x1="0" x2="${w}" y1="${yr}" y2="${yr}" stroke="var(--muted)" stroke-dasharray="2 2" stroke-width=".7"/><path d="${d}" fill="none" stroke="${color}" stroke-width="1.3"/></svg>`;
}

function columns(holdings) {
  const q = (r) => r.quote || {};
  const symCell = (r) =>
    `<span class="sym">${esc(r.symbol)}</span><span class="sym-name">${esc(q(r).shortName || q(r).name || "")}</span>`;
  if (!holdings)
    return [
      { k: "symbol", l: "Symbole", v: (r) => r.symbol, c: symCell },
      { k: "price", l: "Cours", v: (r) => q(r).price, c: (r) => fmtPrice(q(r).price) },
      { k: "pct", l: "Var. %", v: (r) => q(r).changePct, c: (r) => pct(q(r).changePct) },
      { k: "chg", l: "Var.", v: (r) => q(r).change, c: (r) => chg(q(r).change, priceDigits(q(r).price)), m: 1 },
      { k: "cur", l: "Devise", v: (r) => q(r).currency, c: (r) => esc(q(r).currency || ""), m: 1 },
      { k: "time", l: "Heure du marché", v: (r) => q(r).time, c: (r) => fmtTime(q(r)), m: 1 },
      { k: "vol", l: "Volume", v: (r) => q(r).volume, c: (r) => fmtVol(q(r).volume), m: 1 },
      { k: "avg", l: "Vol. moy. (3 m)", v: (r) => q(r).avgVol3m, c: (r) => fmtVol(q(r).avgVol3m), m: 1 },
      { k: "day", l: "Plage du jour", ns: 1, c: (r) => rangeBar(q(r).dayLow, q(r).dayHigh, q(r).price), m: 1 },
      { k: "y52", l: "Plage 52 sem.", v: (r) => (q(r).high52 > q(r).low52 ? (q(r).price - q(r).low52) / (q(r).high52 - q(r).low52) : null), c: (r) => rangeBar(q(r).low52, q(r).high52, q(r).price), m: 1 },
      { k: "spark", l: "Graphique du jour", ns: 1, c: (r) => sparkline(q(r)) },
    ];
  return [
    { k: "symbol", l: "Symbole", v: (r) => r.symbol, c: symCell },
    { k: "price", l: "Cours", v: (r) => q(r).price, c: (r) => fmtPrice(q(r).price), m: 1 },
    { k: "pct", l: "Var. %", v: (r) => q(r).changePct, c: (r) => pct(q(r).changePct) },
    { k: "qty", l: "Quantité", v: (r) => r.qty, c: (r) => (hide() ? MASK : r.qty ? fmt(r.qty, Number.isInteger(r.qty) ? 0 : 4) : "–"), m: 1 },
    { k: "avgc", l: "Prix moyen", v: (r) => r.avgCost, c: (r) => (r.qty ? fmtPrice(r.avgCost) : "–"), m: 1 },
    { k: "cost", l: `Coût (${curSym(base())})`, v: (r) => r.costBase, c: (r) => (r.qty ? money(r.costBase) : "–"), m: 1 },
    { k: "value", l: `Valeur (${curSym(base())})`, v: (r) => r.value, c: (r) => (r.qty ? money(r.value) : "–") },
    { k: "dayg", l: "Gain du jour", v: (r) => r.dayGain, c: (r) => (r.qty ? money(r.dayGain, { signed: true, color: true }) : "–"), m: 1 },
    { k: "gain", l: "Gain total", v: (r) => r.gain, c: (r) => (r.qty ? money(r.gain, { signed: true, color: true }) : "–"), m: 1 },
    { k: "gainp", l: "Gain total %", v: (r) => r.gainPct, c: (r) => (r.qty ? pct(r.gainPct) : "–") },
    { k: "w", l: "Poids", v: (r) => r.weight, c: (r) => (r.weight != null ? `${fmt(r.weight, 1)} %` : "–"), m: 1 },
  ];
}

function renderTable(lists, rows, tot) {
  const isPf = ui.section === "portfolio";
  const tabs = isPf ? [["summary", "Sommaire"], ["holdings", "Avoirs"]] : [];
  if (!isPf) ui.tab = "summary";
  $("#viewTabs").innerHTML = tabs.map(([k, l]) => `<button class="${ui.tab === k ? "on" : ""}" data-act="tab" data-tab="${k}">${l}</button>`).join("");
  const cur = currentList();
  $("#listTitle").textContent = isPf ? (ui.list === "all" && portfolios().length > 1 ? "Tous les portefeuilles" : cur?.name || portfolios()[0]?.name || "") : cur?.name || "";
  $("#listMenuBtn").hidden = !(cur || (isPf && portfolios().length === 1));

  const empty = $("#empty");
  const table = $("#table");
  if (!lists.length || !rows.length) {
    table.innerHTML = "";
    empty.hidden = false;
    empty.innerHTML = !lists.length
      ? `<p>${isPf ? "Aucun portefeuille pour l'instant." : "Aucune liste de suivi pour l'instant."}</p>
         <button class="btn primary" data-act="import">⇪ Importer depuis Yahoo Finance</button>
         <button class="btn" data-act="newList" data-kind="${ui.section}">+ Créer ${isPf ? "un portefeuille" : "une liste"}</button>`
      : `<p>Cette liste est vide. Ajoutez une valeur avec la barre de recherche en haut.</p>`;
    return;
  }
  empty.hidden = true;
  const holdings = isPf && ui.tab === "holdings";
  for (const r of rows) r.weight = r.value && tot.value ? (r.value / tot.value) * 100 : null;
  const cols = columns(holdings);
  let shown = rows;
  if (holdings) shown = rows.filter((r) => r.qty);
  const sc = cols.find((c) => c.k === ui.sort && c.v);
  if (sc) {
    shown = [...shown].sort((a, b) => {
      const x = sc.v(a);
      const y = sc.v(b);
      if (x == null) return 1;
      if (y == null) return -1;
      const r = typeof x === "string" ? x.localeCompare(y) : x - y;
      return ui.asc ? r : -r;
    });
  }
  const head = cols
    .map((c) => `<th class="${c.m ? "hide-m" : ""} ${c.ns ? "nosort" : ""} ${ui.sort === c.k ? `sorted ${ui.asc ? "asc" : ""}` : ""}" ${c.ns ? "" : `data-act="sort" data-k="${c.k}"`}>${c.l}</th>`)
    .join("");
  const body = shown
    .map(
      (r) =>
        `<tr data-act="open" data-sym="${esc(r.symbol)}" class="${r.quote?.stale || !r.quote ? "stale" : ""}">${cols
          .map((c) => `<td class="${c.m ? "hide-m" : ""}">${c.c(r)}</td>`)
          .join("")}<td><button class="row-menu" data-act="rowMenu" data-sym="${esc(r.symbol)}" title="Actions">⋮</button></td></tr>`,
    )
    .join("");
  let foot = "";
  if (holdings) {
    const cell = { value: money(tot.value), cost: money(tot.cost), dayg: money(tot.day, { signed: true, color: true }), gain: money(tot.gain, { signed: true, color: true }), gainp: pct(tot.gainPct), w: "100 %" };
    foot = `<tfoot><tr>${cols.map((c, i) => `<td class="${c.m ? "hide-m" : ""}">${i === 0 ? "Total" : cell[c.k] || ""}</td>`).join("")}<td></td></tr></tfoot>`;
  }
  table.innerHTML = `<thead><tr>${head}<th class="nosort"></th></tr></thead><tbody>${body}</tbody>${foot}`;
  if (holdings && !shown.length) {
    empty.hidden = false;
    empty.innerHTML = `<p>Aucune transaction saisie. Cliquez sur une valeur puis « Ajouter un achat ».</p>`;
  }
}

function stackCard(title, data) {
  if (!data.length) return "";
  const top = data.slice(0, 9);
  if (data.length > 9) top.push({ label: "Autres", value: data.slice(9).reduce((a, b) => a + b.value, 0), pct: data.slice(9).reduce((a, b) => a + b.pct, 0) });
  return `<div class="card"><h4>${title}</h4><div class="stack">${top
    .map((d, i) => `<span style="width:${d.pct}%;background:${COLORS[i % COLORS.length]}" title="${esc(d.label)}"></span>`)
    .join("")}</div><ul class="legend">${top
    .map((d, i) => `<li><i style="background:${COLORS[i % COLORS.length]}"></i><span class="grow">${esc(d.label)}</span><span>${hide() ? "" : `${money(d.value)} · `}${fmt(d.pct, 1)} %</span></li>`)
    .join("")}</ul></div>`;
}

let lastRows = [];
let lastTot = null;
function renderCards(rows = lastRows, tot = lastTot) {
  lastRows = rows;
  lastTot = tot;
  const el = $("#cards");
  if (ui.section !== "portfolio" || !tot || !tot.value) return (el.innerHTML = "");
  const held = rows.filter((r) => r.value > 0);
  const max = Math.max(tot.cost, tot.value) || 1;
  const gainCard = `<div class="card"><h4>Total des gains/pertes</h4>
    <div class="hbar"><span>Coût</span><div class="b" style="width:${(tot.cost / max) * 100}%;background:var(--muted)"></div><span class="num">${money(tot.cost)}</span></div>
    <div class="hbar"><span>Valeur</span><div class="b" style="width:${(tot.value / max) * 100}%"></div><span class="num">${money(tot.value)}</span></div>
    <p>${money(tot.gain, { signed: true, color: true })} ${pct(tot.gainPct)}</p></div>`;
  const perf = [...held].sort((a, b) => (b.gainPct ?? 0) - (a.gainPct ?? 0));
  const mx = Math.max(...perf.map((r) => Math.abs(r.gainPct || 0)), 1);
  const perfCard = `<div class="card"><h4>Performance par position</h4>${perf
    .map(
      (r) =>
        `<div class="hbar"><span>${esc(r.symbol)}</span><div class="b" style="width:${(Math.abs(r.gainPct || 0) / mx) * 100}%;background:${(r.gainPct || 0) >= 0 ? "var(--up)" : "var(--down)"}"></div><span class="num">${pct(r.gainPct)}</span></div>`,
    )
    .join("")}</div>`;
  const sectorOf = (r) => {
    const p = profiles[r.symbol]?.sectors;
    if (p && Object.keys(p).length) return p;
    return r.quote?.type === "ETF" ? "ETF (secteurs inconnus)" : "Inconnu";
  };
  el.innerHTML =
    gainCard +
    stackCard("Allocation d'actifs", allocation(held, (r) => typeLabel(r.quote?.type))) +
    stackCard("Répartition sectorielle", allocation(held, sectorOf)) +
    stackCard("Par position", allocation(held, (r) => r.symbol)) +
    stackCard("Par devise", allocation(held, (r) => r.cur)) +
    perfCard;
}

// ---------- performance chart ----------
const BENCH = [
  ["^FCHI", "CAC 40", "#e67e22"],
  ["^STOXX50E", "Euro Stoxx 50", "#8e44ad"],
  ["^GDAXI", "DAX", "#c8102e"],
  ["IWDA.AS", "MSCI World", "#16a085"],
  ["^GSPC", "S&P 500", "#d4a106"],
  ["^NDX", "Nasdaq 100", "#e84393"],
  ["^IXIC", "Nasdaq Composite", "#7f8c8d"],
  ["^DJI", "Dow Jones", "#5d6d7e"],
];
const benchName = (b) => BENCH.find((x) => x[0] === b)?.[1] || b;
const benchColor = (b) => BENCH.find((x) => x[0] === b)?.[2] || "#888";
const RANGES = [["1d", "1J"], ["5d", "1S"], ["1mo", "1M"], ["3mo", "3M"], ["6mo", "6M"], ["ytd", "YTD"], ["1y", "1A"], ["5y", "5A"], ["max", "Max"]];
const perfCache = {};
const perfPending = new Set();

function perfKey(range, symbols) {
  return `${range}|${[...symbols].sort().join(",")}`;
}
async function loadPerf(range, symbols) {
  const key = perfKey(range, symbols);
  if (perfPending.has(key)) return;
  perfPending.add(key);
  try {
    const j = await api(`/api/histories?range=${range}&symbols=${symbols.map(encodeURIComponent).join(",")}`);
    perfCache[key] = { at: Date.now(), ...j };
  } catch (e) {
    perfCache[key] = { at: Date.now(), error: e.message, histories: {} };
  } finally {
    perfPending.delete(key);
  }
  renderPerf();
}
let benchQuoteAsked = 0;

function renderPerf() {
  const box = $("#perf");
  const lists = ui.section === "portfolio" ? currentLists() : [];
  const lots = lists.flatMap((l) => l.lots);
  if (!lots.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const range = ui.perfRange;
  const pctMode = ui.perfMode !== "eur";
  const bench = ui.bench.filter((b) => BENCH.some((x) => x[0] === b));
  const held = [...new Set(lots.map((l) => l.symbol))];
  const fxNow = Object.fromEntries(Object.entries(fx).map(([k, q]) => [k, q.price]));
  let result = null;
  let note = "";
  if (range === "1d") {
    const need = bench.filter((b) => !quotes[b]);
    if (need.length && Date.now() - benchQuoteAsked > 30e3) {
      benchQuoteAsked = Date.now();
      fetchQuotes(need).then(({ out }) => {
        Object.assign(quotes, out);
        renderPerf();
      });
    }
    const series = {};
    const anchors = {};
    for (const s of [...held, ...bench]) {
      const q = quotes[s];
      if (q?.line?.length) {
        series[s] = { currency: q.currency, points: q.line };
        if (q.prevClose != null) anchors[s] = q.prevClose;
      }
    }
    result = perfCalc(lots, series, { base: base(), interval: "5m", benchmarks: bench, anchors, fxNow });
    note = "Depuis la clôture précédente de chaque place.";
  } else {
    const pairs = fxNeeded(Object.fromEntries(held.filter((s) => quotes[s]).map((s) => [s, quotes[s]])), base());
    const symbols = [...held, ...pairs, ...bench];
    const c = perfCache[perfKey(range, symbols)];
    // A failed load is retried after 20 s (e.g. the server was restarting); good data is kept longer.
    const ttl = c?.error ? 20e3 : range === "5d" ? 5 * 60e3 : 30 * 60e3;
    if (!c || Date.now() - c.at > ttl) loadPerf(range, symbols);
    if (c?.error) note = `Historique indisponible : ${c.error}`;
    if (c && !c.error) {
      const interval = Object.values(c.histories)[0]?.interval || "1d";
      const dated = lots.map((l) => l.date).filter(Boolean).sort();
      const start = range === "max" && dated.length ? Date.parse(`${dated[0]}T00:00:00Z`) / 1000 : undefined;
      result = perfCalc(lots, c.histories, { base: base(), interval, benchmarks: bench, fxNow, start });
    }
  }

  const n = result?.t.length || 0;
  const last = (a) => (a?.length ? a[a.length - 1] : null);
  const perfPct = n > 1 ? last(result.perf) : null;
  const gainEur = n > 1 ? last(result.value) - result.value[0] - (last(result.invested) - result.invested[0]) : null;
  const head = `<div class="perf-head">
      <h3>Performance</h3>
      <span class="big">${pct(perfPct)}</span><span>${n > 1 ? money(gainEur, { signed: true, color: true }) : ""}</span>
      <span class="spacer"></span>
      <div class="seg">${RANGES.map(([r, l]) => `<button data-act="perfRange" data-r="${r}" class="${r === range ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="seg"><button data-act="perfMode" data-m="pct" class="${pctMode ? "on" : ""}">%</button><button data-act="perfMode" data-m="eur" class="${pctMode ? "" : "on"}">${curSym(base())}</button></div>
    </div>
    <div class="bench">${
      pctMode
        ? `<span class="hint">Comparer :</span>${BENCH.map(([b, l, col]) => `<button data-act="bench" data-b="${esc(b)}" class="${bench.includes(b) ? "on" : ""}" style="${bench.includes(b) ? `color:${col}` : ""}"><i style="${bench.includes(b) ? `background:${col}` : ""}"></i>${esc(l)}</button>`).join("")}`
        : `<span class="hint">Valeur du portefeuille et montant net investi (achats − ventes).</span>`
    }</div>
    <div id="perfChart"></div>
    <div class="perf-legend" id="perfLegend"></div>
    ${note || result?.missing?.length ? `<p class="hint">${esc(note)}${result?.missing?.length ? ` Sans historique : ${esc(result.missing.join(", "))}.` : ""}</p>` : ""}`;
  box.innerHTML = head;
  const chartBox = $("#perfChart");
  if (!result) {
    chartBox.innerHTML = `<p class="hint">${note ? "" : "Chargement de l'historique…"}</p>`;
    return;
  }
  const intraday = range === "1d" || range === "5d";
  const fmtX = (t) =>
    new Intl.DateTimeFormat("fr-FR", intraday ? (range === "1d" ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" }) : range === "5y" || range === "max" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" }).format(t * 1000);
  const fmtTip = (t) => new Intl.DateTimeFormat("fr-FR", intraday ? { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "long", year: "numeric" }).format(t * 1000);
  const name = lists.length > 1 ? "Mes portefeuilles" : lists[0].name;
  let series;
  let fmtY;
  if (pctMode) {
    series = [{ label: name, color: "var(--bar)", values: result.perf, width: 2.4 }, ...bench.filter((b) => result.bench[b]).map((b) => ({ label: benchName(b), color: benchColor(b), values: result.bench[b], width: 1.4 }))];
    fmtY = (v, tip) => `${sign(v)}${fmt(v, tip ? 2 : Math.abs(v) < 10 ? 1 : 0)} %`;
  } else {
    series = [
      { label: "Valeur", color: "var(--bar)", values: result.value, width: 2.4 },
      { label: "Net investi", color: "var(--muted)", values: result.invested, dash: "5 4", width: 1.4 },
    ];
    fmtY = (v, tip) => (hide() ? MASK : tip ? `${fmt(v)} ${curSym(base())}` : Math.abs(v) >= 1e4 ? `${fmt(v / 1e3, 1)} k` : fmt(v, 0));
  }
  drawChart(chartBox, { t: result.t, series, fmtY, fmtX, fmtTip, zero: pctMode });
  $("#perfLegend").innerHTML = series
    .map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)} ${pctMode ? pct(last(s.values)) : `<b>${fmtY(last(s.values), true)}</b>`}</span>`)
    .join("");
}
let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderPerf, 150);
});

// ---------- popups ----------
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 4500);
}
function popup(anchor, items) {
  const m = $("#menu");
  m.innerHTML = items.map((it) => (it === "-" ? "<hr>" : `<button data-i="${items.indexOf(it)}" class="${it.danger ? "danger" : ""}">${esc(it.label)}</button>`)).join("");
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  m.style.top = `${r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
  m.onclick = (e) => {
    const b = e.target.closest("button[data-i]");
    if (!b) return;
    m.hidden = true;
    items[+b.dataset.i].run();
  };
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu") && !e.target.closest("[data-act=menu],[data-act=listMenu],[data-act=rowMenu]")) $("#menu").hidden = true;
  if (!e.target.closest(".search")) $("#searchResults").hidden = true;
});

const dlg = $("#dlg");
function openDialog(html, onSubmit) {
  const f = $("#dlgBody");
  f.innerHTML = html;
  f.onsubmit = (e) => {
    const btn = e.submitter;
    if (btn?.value === "cancel") return;
    if (onSubmit && onSubmit(btn?.value, f) === false) e.preventDefault();
  };
  dlg.showModal();
  return f;
}
function ask(title, label, value = "") {
  return new Promise((resolve) => {
    openDialog(
      `<h3>${esc(title)}</h3><label>${esc(label)}</label><input type="text" name="v" value="${esc(value)}" maxlength="60" required autofocus>
       <div class="actions"><button class="btn" value="cancel" formnovalidate>Annuler</button><button class="btn primary" value="ok">OK</button></div>`,
      (v, f) => resolve(v === "ok" ? f.v.value.trim() : null),
    );
    dlg.addEventListener("close", () => resolve(null), { once: true });
  });
}
function confirmBox(title, text, okLabel = "Supprimer") {
  return new Promise((resolve) => {
    openDialog(
      `<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="actions"><button class="btn" value="cancel">Annuler</button><button class="btn danger" value="ok">${esc(okLabel)}</button></div>`,
      (v) => resolve(v === "ok"),
    );
    dlg.addEventListener("close", () => resolve(false), { once: true });
  });
}

// ---------- list actions ----------
async function newList(kind) {
  const name = await ask(kind === "portfolio" ? "Nouveau portefeuille" : "Nouvelle liste de suivi", "Nom");
  if (!name) return;
  const l = { id: uid(), name, kind, symbols: [], lots: [], notes: {} };
  D().lists.push(l);
  if (kind === "portfolio") ui.list = l.id;
  else ui.watch = l.id;
  ui.section = kind;
  saveUi();
  commit();
}
function listMenu(anchor) {
  const l = currentList() || (ui.section === "portfolio" && portfolios().length === 1 ? portfolios()[0] : null);
  if (!l) return;
  const same = D().lists.filter((x) => x.kind === l.kind);
  const i = same.indexOf(l);
  popup(anchor, [
    { label: "Renommer", run: async () => { const n = await ask("Renommer", "Nom", l.name); if (n) { l.name = n; commit(); } } },
    { label: "Coller une liste de symboles…", run: () => pasteSymbols(l) },
    { label: "Exporter en CSV (format Yahoo)", run: () => exportCSV(l) },
    ...(i > 0 ? [{ label: "Déplacer à gauche", run: () => moveList(l, same[i - 1]) }] : []),
    ...(i < same.length - 1 ? [{ label: "Déplacer à droite", run: () => moveList(l, same[i + 1]) }] : []),
    "-",
    {
      label: l.kind === "portfolio" ? "Supprimer le portefeuille" : "Supprimer la liste",
      danger: true,
      run: async () => {
        if (!(await confirmBox(`Supprimer « ${l.name} » ?`, `Les ${l.symbols.length} valeurs et ${l.lots.length} transactions de cette liste seront effacées (une sauvegarde du jour reste dans data/backups).`))) return;
        D().lists = D().lists.filter((x) => x !== l);
        commit();
      },
    },
  ]);
}
function moveList(a, b) {
  const L = D().lists;
  const i = L.indexOf(a);
  const j = L.indexOf(b);
  [L[i], L[j]] = [L[j], L[i]];
  commit();
}
function pasteSymbols(l) {
  openDialog(
    `<h3>Ajouter des symboles à « ${esc(l.name)} »</h3><div class="sub">Séparés par des espaces, virgules ou retours à la ligne (symboles Yahoo : AAPL, PUST.PA, IWMO.L…).</div>
     <textarea name="t" placeholder="RKLB, IONQ, PUST.PA"></textarea>
     <div class="actions"><button class="btn" value="cancel">Annuler</button><button class="btn primary" value="ok">Ajouter</button></div>`,
    (v, f) => {
      if (v !== "ok") return;
      const syms = parseSymbolList(f.t.value);
      for (const s of syms) if (!l.symbols.includes(s)) l.symbols.push(s);
      toast(`${syms.length} symbole(s) ajouté(s)`);
      commit();
      refresh();
    },
  );
}
function download(name, text, type = "text/csv") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportCSV(l) {
  const head = "Symbol,Current Price,Date,Time,Change,Open,High,Low,Volume,Trade Date,Purchase Price,Quantity,Commission,High Limit,Low Limit,Comment";
  const lines = [head];
  const q = (s) => quotes[s] || {};
  const row = (s, lot) =>
    [s, q(s).price ?? "", "", "", q(s).change ?? "", "", q(s).dayHigh ?? "", q(s).dayLow ?? "", q(s).volume ?? "",
      lot ? (lot.date || "").replace(/-/g, "") : "", lot ? lot.price : "", lot ? lot.qty : "", lot ? lot.fees || "" : "", "", "",
      lot?.note ? `"${lot.note.replace(/"/g, '""')}"` : ""].join(",");
  const withLots = new Set(l.lots.map((x) => x.symbol));
  for (const s of l.symbols) if (!withLots.has(s)) lines.push(row(s));
  for (const lot of l.lots) lines.push(row(lot.symbol, lot));
  download(`${l.name.replace(/[^\w-]+/g, "_")}.csv`, lines.join("\n") + "\n");
}
function removeSymbol(l, sym) {
  l.symbols = l.symbols.filter((s) => s !== sym);
  l.lots = l.lots.filter((x) => x.symbol !== sym);
  commit();
}
function rowMenu(anchor, sym) {
  const l = currentList();
  const isPf = ui.section === "portfolio";
  const targets = D().lists.filter((x) => x !== l);
  const items = [{ label: "Ouvrir / transactions", run: () => openSymbol(sym) }];
  if (isPf) items.push({ label: "Ajouter un achat", run: () => editLot(sym, null) });
  for (const t of targets.slice(0, 8))
    items.push({ label: `Copier vers « ${t.name} »`, run: () => { if (!t.symbols.includes(sym)) t.symbols.push(sym); toast(`${sym} ajouté à ${t.name}`); commit(); } });
  items.push({ label: "Voir sur Yahoo Finance", run: () => window.open(`https://fr.finance.yahoo.com/quote/${encodeURIComponent(sym)}`, "_blank", "noopener") });
  if (l) {
    items.push("-");
    items.push({
      label: `Retirer de « ${l.name} »`,
      danger: true,
      run: async () => {
        const n = l.lots.filter((x) => x.symbol === sym).length;
        if (n && !(await confirmBox(`Retirer ${sym} ?`, `Ses ${n} transaction(s) seront aussi effacées.`, "Retirer"))) return;
        removeSymbol(l, sym);
      },
    });
  }
  popup(anchor, items);
}

// ---------- symbol detail ----------
let chartRange = "1y";
function lotOwners(sym) {
  return portfolios().filter((p) => p.lots.some((x) => x.symbol === sym) || p.symbols.includes(sym));
}
function openSymbol(sym) {
  const q = quotes[sym] || {};
  const isPf = ui.section === "portfolio";
  const owners = isPf ? (ui.list === "all" ? lotOwners(sym) : currentLists()) : [];
  const lotRows = owners.flatMap((p) => p.lots.filter((x) => x.symbol === sym).map((lot) => ({ p, lot })));
  const agg = aggregateLots(lotRows.map((x) => x.lot));
  const { factor } = unit(q.currency);
  const lotsHtml = isPf
    ? `<h4 style="margin:16px 0 4px">Transactions ${owners.length > 1 ? "(tous portefeuilles)" : ""}</h4>
       ${lotRows.length ? `<table class="lots"><thead><tr><th>Date</th>${owners.length > 1 ? "<th>Portefeuille</th>" : ""}<th>Quantité</th><th>Prix</th><th>Frais</th><th>Gain</th><th>Note</th><th></th></tr></thead><tbody>${lotRows
         .map(({ p, lot }) => {
           const g = q.price != null && lot.qty > 0 ? (q.price - lot.price) * lot.qty * factor - (lot.fees || 0) * factor : null;
           return `<tr><td>${esc(lot.date || "–")}</td>${owners.length > 1 ? `<td>${esc(p.name)}</td>` : ""}<td>${hide() ? MASK : fmt(lot.qty, Number.isInteger(lot.qty) ? 0 : 4)}</td><td>${fmtPrice(lot.price)}</td><td>${fmt(lot.fees)}</td><td>${g == null ? "–" : hide() ? MASK : chg(g, 2)}</td><td class="left">${esc(lot.note)}</td>
             <td><button class="btn small" type="button" data-lot="${lot.id}" data-pid="${p.id}">Modifier</button></td></tr>`;
         })
         .join("")}</tbody></table>
         <p class="hint">Position : ${hide() ? MASK : fmt(agg.qty, 4).replace(/,?0+$/, "")} · prix moyen ${fmtPrice(agg.avgCost)} ${esc(q.currency || "")}${agg.realized ? ` · gain réalisé ${hide() ? MASK : chg(agg.realized * factor, 2)}` : ""}</p>`
         : `<p class="hint">Aucune transaction : cette valeur est seulement suivie.</p>`}`
    : "";
  const f = openDialog(
    `<div class="quote-head"><h3>${esc(sym)}</h3><span class="muted">${esc(q.name || "")}</span></div>
     <div class="sub">${esc(q.exchange || "")} · ${esc(q.currency || "")} · ${esc(typeLabel(q.type))}</div>
     <div class="quote-head"><span class="price">${fmtPrice(q.price)}</span>${chg(q.change, priceDigits(q.price))} ${pct(q.changePct)}<span class="muted">${fmtTime(q)}</span></div>
     <div class="ranges">${["1mo", "3mo", "6mo", "ytd", "1y", "5y", "max"].map((r) => `<button type="button" data-range="${r}" class="${r === chartRange ? "on" : ""}">${{ "1mo": "1 M", "3mo": "3 M", "6mo": "6 M", ytd: "YTD", "1y": "1 A", "5y": "5 A", max: "Max" }[r]}</button>`).join("")}</div>
     <div class="chartbox" id="chartbox"><p class="hint">Chargement du graphique…</p></div>
     <div class="grid4 hint">
       <div>Plage du jour<br><b>${fmtPrice(q.dayLow)} – ${fmtPrice(q.dayHigh)}</b></div>
       <div>Plage 52 sem.<br><b>${fmtPrice(q.low52)} – ${fmtPrice(q.high52)}</b></div>
       <div>Volume<br><b>${fmtVol(q.volume)}</b></div>
       <div>Vol. moy. 3 m<br><b>${fmtVol(q.avgVol3m)}</b></div>
     </div>
     ${lotsHtml}
     <div class="actions">
       <a class="btn" href="https://fr.finance.yahoo.com/quote/${encodeURIComponent(sym)}" target="_blank" rel="noopener">Yahoo Finance ↗</a>
       ${isPf ? `<button class="btn" type="button" data-addlot>+ Ajouter un achat / une vente</button>` : ""}
       <button class="btn primary" value="cancel">Fermer</button>
     </div>`,
  );
  f.querySelectorAll("[data-range]").forEach((b) =>
    b.addEventListener("click", () => {
      chartRange = b.dataset.range;
      f.querySelectorAll("[data-range]").forEach((x) => x.classList.toggle("on", x === b));
      drawHistory(sym);
    }),
  );
  f.querySelector("[data-addlot]")?.addEventListener("click", () => editLot(sym, null));
  f.querySelectorAll("[data-lot]").forEach((b) =>
    b.addEventListener("click", () => {
      const p = listById(b.dataset.pid);
      editLot(sym, p.lots.find((x) => x.id === b.dataset.lot), p);
    }),
  );
  drawHistory(sym);
}
async function drawHistory(sym) {
  const box = $("#chartbox");
  try {
    const h = await api(`/api/history?symbol=${encodeURIComponent(sym)}&range=${chartRange}`);
    if (!box.isConnected) return;
    const pts = h.points;
    if (pts.length < 2) return (box.innerHTML = `<p class="hint">Pas d'historique.</p>`);
    const W = 700;
    const H = 180;
    const vals = pts.map((p) => p[1]);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const x = (i) => (i / (pts.length - 1)) * W;
    const y = (v) => H - 14 - ((v - lo) / (hi - lo || 1)) * (H - 28);
    const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const up = vals.at(-1) >= vals[0];
    const c = up ? "var(--up)" : "var(--down)";
    const perf = ((vals.at(-1) / vals[0] - 1) * 100);
    const d0 = new Date(pts[0][0] * 1000).toLocaleDateString("fr-FR");
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${d}L${W},${H}L0,${H}Z" fill="${c}" opacity=".1"/><path d="${d}" fill="none" stroke="${c}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>
      <div class="hint" style="display:flex;justify-content:space-between"><span>${d0}</span><span>min ${fmtPrice(lo)} · max ${fmtPrice(hi)} · ${pct(perf)} sur la période</span></div>`;
  } catch (e) {
    if (box.isConnected) box.innerHTML = `<p class="hint">Graphique indisponible : ${esc(e.message)}</p>`;
  }
}

function editLot(sym, lot, owner) {
  const pfs = portfolios();
  let p = owner || currentList();
  if (!p || p.kind !== "portfolio") p = lotOwners(sym)[0] || pfs[0];
  if (!p) return toast("Créez d'abord un portefeuille.");
  const q = quotes[sym] || {};
  const isSell = lot && lot.qty < 0;
  openDialog(
    `<h3>${lot ? "Modifier la transaction" : "Nouvelle transaction"} — ${esc(sym)}</h3>
     <div class="sub">Prix dans la devise de cotation (${esc(q.currency || "?")}${q.currency === "GBp" ? ", en pence" : ""}).</div>
     <div class="grid4">
       <div><label>Sens</label><select name="side"><option value="buy">Achat</option><option value="sell" ${isSell ? "selected" : ""}>Vente</option></select></div>
       <div><label>Date</label><input type="date" name="date" value="${esc(lot?.date || new Date().toISOString().slice(0, 10))}"></div>
       <div><label>Quantité</label><input type="text" inputmode="decimal" name="qty" value="${lot ? Math.abs(lot.qty) : ""}" required></div>
       <div><label>Prix unitaire</label><input type="text" inputmode="decimal" name="price" value="${lot ? lot.price : q.price ?? ""}" required></div>
       <div><label>Frais</label><input type="text" inputmode="decimal" name="fees" value="${lot?.fees || ""}"></div>
       <div style="grid-column: span 3"><label>Portefeuille</label><select name="pf">${pfs.map((x) => `<option value="${x.id}" ${x === p ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>
     </div>
     <label>Note</label><input type="text" name="note" maxlength="200" value="${esc(lot?.note || "")}">
     <div class="actions">
       ${lot ? `<button class="btn danger" value="delete" formnovalidate>Supprimer</button><span class="spacer"></span>` : ""}
       <button class="btn" value="cancel" formnovalidate>Annuler</button><button class="btn primary" value="ok">Enregistrer</button>
     </div>`,
    (v, f) => {
      if (v === "delete") {
        p.lots = p.lots.filter((x) => x !== lot);
        commit();
        return;
      }
      if (v !== "ok") return;
      const qty = parseNum(f.qty.value);
      const price = parseNum(f.price.value);
      if (!qty || qty <= 0 || price == null || price < 0) {
        toast("Quantité et prix doivent être des nombres positifs.");
        return false;
      }
      const target = listById(f.pf.value) || p;
      const rec = { id: lot?.id || uid(), symbol: sym, date: f.date.value, qty: f.side.value === "sell" ? -qty : qty, price, fees: parseNum(f.fees.value) || 0, note: f.note.value.trim() };
      if (lot) p.lots = p.lots.filter((x) => x !== lot);
      target.lots.push(rec);
      if (!target.symbols.includes(sym)) target.symbols.push(sym);
      commit();
    },
  );
}

// ---------- search / add ----------
let searchTimer;
let searchSel = -1;
const searchInput = $("#search");
const results = $("#searchResults");
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const v = searchInput.value.trim();
  if (!v) return (results.hidden = true);
  searchTimer = setTimeout(async () => {
    try {
      const list = await api(`/api/search?q=${encodeURIComponent(v)}`);
      if (searchInput.value.trim() !== v) return;
      const exact = /^[A-Za-z0-9.\-^=]{1,24}$/.test(v) && !list.some((x) => x.symbol === v.toUpperCase());
      const items = [...list, ...(exact ? [{ symbol: v.toUpperCase(), name: "Ajouter ce symbole tel quel", type: "", exchange: "" }] : [])];
      searchSel = -1;
      results.innerHTML = items
        .map((x) => `<div class="res" data-sym="${esc(x.symbol)}"><b>${esc(x.symbol)}</b><span class="grow">${esc(x.name)}</span><span class="muted">${esc(x.type)} ${esc(x.exchange)}</span></div>`)
        .join("") || `<div class="res muted">Aucun résultat</div>`;
      results.hidden = false;
    } catch (e) {
      results.innerHTML = `<div class="res muted">${esc(e.message)}</div>`;
      results.hidden = false;
    }
  }, 250);
});
searchInput.addEventListener("keydown", (e) => {
  const items = [...results.querySelectorAll(".res[data-sym]")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    searchSel = Math.max(0, Math.min(items.length - 1, searchSel + (e.key === "ArrowDown" ? 1 : -1)));
    items.forEach((x, i) => x.classList.toggle("sel", i === searchSel));
  } else if (e.key === "Enter" && items.length) {
    addSymbol(items[Math.max(0, searchSel)].dataset.sym);
  } else if (e.key === "Escape") results.hidden = true;
});
results.addEventListener("click", (e) => {
  const r = e.target.closest(".res[data-sym]");
  if (r) addSymbol(r.dataset.sym);
});
async function addSymbol(sym) {
  results.hidden = true;
  searchInput.value = "";
  let l = currentList();
  if (!l && ui.section === "portfolio" && portfolios().length === 1) l = portfolios()[0];
  if (!l) {
    const kind = ui.section;
    const ofKind = D().lists.filter((x) => x.kind === kind);
    if (!ofKind.length) {
      const name = await ask(kind === "portfolio" ? "Nouveau portefeuille" : "Nouvelle liste de suivi", "Nom de la liste où ajouter " + sym, kind === "portfolio" ? "Mon portefeuille" : "Ma liste");
      if (!name) return;
      l = { id: uid(), name, kind, symbols: [], lots: [], notes: {} };
      D().lists.push(l);
      if (kind === "portfolio") ui.list = l.id;
      else ui.watch = l.id;
    } else {
      return toast("Choisissez d'abord un portefeuille précis (pas « Tout ») pour y ajouter une valeur.");
    }
  }
  if (l.symbols.includes(sym)) return toast(`${sym} est déjà dans « ${l.name} »`);
  l.symbols.push(sym);
  toast(`${sym} ajouté à « ${l.name} »`);
  commit();
  refresh();
}

// ---------- import ----------
$("#fileInput").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  const parsed = [];
  for (const f of files) {
    try {
      parsed.push({ file: f.name, ...parseYahooExport(await f.text()) });
    } catch (err) {
      toast(`${f.name} : ${err.message}`);
    }
  }
  if (parsed.length) importDialog(parsed);
});
function importStart() {
  openDialog(
    `<h3>Importer depuis Yahoo Finance</h3>
     <div class="sub">Sur <b>fr.finance.yahoo.com</b> → Mon Portefeuille → ouvrez un portefeuille (ou une liste) → bouton <b>« Télécharger »</b>. Yahoo donne un fichier <code>quotes.csv</code> par liste. Faites-le pour chaque portefeuille et chaque liste de suivi, puis choisissez tous les fichiers ici (ils peuvent porter le même nom : renommez-les ou importez-les un par un).</div>
     <p class="hint">Les lignes avec une quantité deviennent des transactions ; les autres sont des valeurs suivies. Rien n'est envoyé à Yahoo : le fichier est lu dans cette page.</p>
     <label>Ou collez directement des symboles (pour une liste de suivi)</label>
     <textarea name="t" placeholder="RKLB, IONQ, PUST.PA, IWMO.L"></textarea>
     <div class="actions"><button class="btn" value="cancel" formnovalidate>Annuler</button><button class="btn" value="paste">Utiliser le texte collé</button><button class="btn primary" value="file">Choisir les fichiers CSV…</button></div>`,
    (v, f) => {
      if (v === "file") setTimeout(() => $("#fileInput").click(), 50);
      if (v === "paste") {
        const symbols = parseSymbolList(f.t.value);
        if (!symbols.length) return toast("Aucun symbole reconnu"), false;
        setTimeout(() => importDialog([{ file: "Texte collé", symbols, lots: [], skipped: [], hasLots: false }]), 50);
      }
    },
  );
}
function importDialog(parsed) {
  const opts = (kind) => D().lists.filter((l) => l.kind === kind).map((l) => `<option value="${l.id}">Fusionner dans « ${esc(l.name)} »</option><option value="replace:${l.id}">Remplacer « ${esc(l.name)} »</option>`).join("");
  openDialog(
    `<h3>Importer ${parsed.length} fichier(s)</h3>
     ${parsed
       .map((p, i) => {
         const kind = p.hasLots ? "portfolio" : "watchlist";
         const guess = p.file.replace(/\.(csv|txt)$/i, "").replace(/^quotes( ?\(\d+\))?$/i, "");
         return `<div class="import-file" data-i="${i}">
           <b>${esc(p.file)}</b> — ${p.symbols.length} valeur(s), ${p.lots.length} transaction(s)${p.skipped.length ? `, ignorés : ${esc(p.skipped.join(" "))}` : ""}
           <div class="hint">${esc(p.symbols.slice(0, 14).join(", "))}${p.symbols.length > 14 ? "…" : ""}</div>
           <div class="grid">
             <div><label>Type</label><select name="kind${i}"><option value="portfolio" ${kind === "portfolio" ? "selected" : ""}>Portefeuille</option><option value="watchlist" ${kind === "watchlist" ? "selected" : ""}>Liste de suivi</option></select></div>
             <div><label>Destination</label><select name="dest${i}"><option value="new">Nouvelle liste</option><optgroup label="Portefeuilles">${opts("portfolio")}</optgroup><optgroup label="Listes de suivi">${opts("watchlist")}</optgroup></select></div>
           </div>
           <label>Nom (si nouvelle liste)</label><input type="text" name="name${i}" maxlength="60" value="${esc(guess)}" placeholder="ex. JK, Cris, Tech US…">
         </div>`;
       })
       .join("")}
     <div class="actions"><button class="btn" value="cancel" formnovalidate>Annuler</button><button class="btn primary" value="ok">Importer</button></div>`,
    (v, f) => {
      if (v !== "ok") return;
      for (const [i, p] of parsed.entries()) {
        if (f[`dest${i}`].value === "new" && !f[`name${i}`].value.trim()) {
          toast("Donnez un nom à chaque nouvelle liste.");
          f[`name${i}`].focus();
          return false;
        }
      }
      let last;
      for (const [i, p] of parsed.entries()) {
        const kind = f[`kind${i}`].value;
        const dest = f[`dest${i}`].value;
        let l;
        if (dest === "new") {
          l = { id: uid(), name: f[`name${i}`].value.trim(), kind, symbols: [], lots: [], notes: {} };
          D().lists.push(l);
        } else {
          l = listById(dest.replace(/^replace:/, ""));
          if (dest.startsWith("replace:")) {
            l.symbols = [];
            l.lots = [];
          }
        }
        for (const s of p.symbols) if (!l.symbols.includes(s)) l.symbols.push(s);
        if (l.kind === "portfolio") for (const lot of p.lots) l.lots.push({ id: uid(), ...lot });
        last = l;
      }
      if (last) {
        ui.section = last.kind;
        if (last.kind === "portfolio") ui.list = portfolios().length > 1 ? "all" : last.id;
        else ui.watch = last.id;
        saveUi();
      }
      toast("Import terminé ✓");
      commit();
      refresh();
    },
  );
}

// ---------- main menu ----------
function mainMenu(anchor) {
  const s = D().settings;
  popup(anchor, [
    { label: "Importer depuis Yahoo Finance…", run: importStart },
    { label: "Sauvegarder toutes mes données (.json)", run: () => download(`portefeuille-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S.data, null, 1), "application/json") },
    { label: "Restaurer une sauvegarde…", run: () => $("#restoreInput").click() },
    "-",
    { label: `Devise de référence : ${s.base} (changer)`, run: async () => { const c = await ask("Devise de référence", "Code à 3 lettres (EUR, USD, CHF, GBP…)", s.base); if (c && /^[A-Za-z]{3}$/.test(c)) { s.base = c.toUpperCase(); fx = {}; commit(); refresh(); } } },
    { label: `Actualisation : toutes les ${s.refresh} s (changer)`, run: () => { const opts = [15, 30, 60, 120, 300]; s.refresh = opts[(opts.indexOf(s.refresh) + 1) % opts.length]; commit(); startTimer(); toast(`Actualisation toutes les ${s.refresh} s`); } },
    { label: hide() ? "Afficher les montants" : "Masquer les montants", run: toggleHide },
  ]);
}
$("#restoreInput").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data.lists)) throw new Error("ce n'est pas une sauvegarde de Mon Portefeuille");
    if (!(await confirmBox("Restaurer cette sauvegarde ?", `Elle contient ${data.lists.length} liste(s) et remplacera toutes les données actuelles.`, "Restaurer"))) return;
    S.data = data;
    commit();
    refresh();
  } catch (err) {
    toast(`Restauration impossible : ${err.message}`);
  }
});
function toggleHide() {
  D().settings.hide = !hide();
  commit();
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const a = el.dataset.act;
  if (a === "rowMenu") {
    e.stopPropagation();
    return rowMenu(el, el.dataset.sym);
  }
  if (a === "open") return openSymbol(el.dataset.sym);
  if (a === "section") {
    ui.section = el.dataset.section;
    ui.sort = null;
  } else if (a === "pick") {
    if (ui.section === "portfolio") ui.list = el.dataset.id;
    else ui.watch = el.dataset.id;
  } else if (a === "tab") ui.tab = el.dataset.tab;
  else if (a === "perfRange") ui.perfRange = el.dataset.r;
  else if (a === "perfMode") ui.perfMode = el.dataset.m;
  else if (a === "bench") {
    const b = el.dataset.b;
    ui.bench = ui.bench.includes(b) ? ui.bench.filter((x) => x !== b) : [...ui.bench, b];
  }
  else if (a === "sort") {
    if (ui.sort === el.dataset.k) ui.asc = !ui.asc;
    else {
      ui.sort = el.dataset.k;
      ui.asc = el.dataset.k === "symbol";
    }
  } else if (a === "newList") return newList(el.dataset.kind);
  else if (a === "import") return importStart();
  else if (a === "menu") return mainMenu(el);
  else if (a === "listMenu") return listMenu(el);
  else if (a === "refresh") return refresh();
  else if (a === "hide") return toggleHide();
  else return;
  saveUi();
  render();
});

let timer;
function startTimer() {
  clearInterval(timer);
  timer = setInterval(() => {
    if (!document.hidden) refresh();
  }, (D().settings.refresh || 60) * 1000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastUpdate > 20e3) {
    syncState().then(refresh);
  }
});
async function syncState() {
  try {
    const s = await api("/api/state");
    if (s.rev !== S.rev) {
      S = s;
      render();
    }
  } catch {
    /* offline */
  }
}

// ---------- start ----------
(async function start() {
  try {
    const cache = JSON.parse(localStorage.getItem("pf.quotes") || "{}");
    quotes = cache.quotes || {};
    fx = cache.fx || {};
  } catch {
    /* ignore */
  }
  try {
    S = await api("/api/state");
  } catch (e) {
    toast(`Serveur injoignable : ${e.message}`);
  }
  if (!D().lists.some((l) => l.kind === ui.section) && D().lists.length) ui.section = D().lists[0].kind;
  render();
  refresh();
  startTimer();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
