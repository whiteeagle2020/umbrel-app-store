// Reads the CSV file that Yahoo Finance gives with "Télécharger" / "Download" on a portfolio
// or a watchlist. Pure functions: used by the page and by the tests (node --test).
//
// Yahoo's columns (English even on the French site, as of 2026):
//   Symbol,Current Price,Date,Time,Change,Open,High,Low,Volume,Trade Date,Purchase Price,
//   Quantity,Commission,High Limit,Low Limit,Comment[,Transaction Type]
// One row per lot. A symbol without Quantity is just "watched" (a watchlist, or a portfolio
// symbol with no transaction entered).

export function parseCSV(text) {
  text = String(text || "").replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const count = (ch) => first.split(ch).length - 1;
  const sep = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [];
  let field = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return { sep, rows: rows.filter((r) => r.some((f) => f.trim() !== "")) };
}

// "1 234,56" "1,234.56" "1234.5" "12,5" -> number; "" -> null
export function parseNum(s) {
  s = String(s ?? "")
    .trim()
    .replace(/[\s  €$£%]/g, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    // the later one is the decimal mark
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma > -1) {
    s = s.split(",").length > 2 ? s.replace(/,/g, "") : s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// "20240115", "2024/01/15", "2024-01-15", "15/01/2024" -> "2024-01-15"; otherwise ""
export function parseDate(s) {
  s = String(s ?? "").trim();
  let m;
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/))) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return "";
}

const norm = (h) =>
  String(h || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z]+/g, " ")
    .trim();

const COLS = {
  symbol: ["symbol", "symbole", "ticker", "telescripteur", "code"],
  date: ["trade date", "date de transaction", "date d achat", "date de la transaction", "date de negociation"],
  price: ["purchase price", "prix d achat", "cout unitaire", "prix", "cost", "cost basis per share"],
  qty: ["quantity", "quantite", "shares", "actions", "nombre"],
  fees: ["commission", "frais", "fees"],
  comment: ["comment", "commentaire", "note", "notes"],
  type: ["transaction type", "type de transaction", "type"],
};

export const SYMBOL_OK = /^[A-Za-z0-9.\-^=&]{1,24}$/;

export function parseYahooExport(text) {
  const { rows } = parseCSV(text);
  if (!rows.length) throw new Error("Fichier vide");
  const head = rows[0].map(norm);
  const idx = {};
  for (const [k, names] of Object.entries(COLS)) idx[k] = head.findIndex((h) => names.includes(h));
  if (idx.symbol < 0) {
    // No header we know: a plain list of symbols, one per line.
    const symbols = parseSymbolList(rows.map((r) => r[0]).join("\n"));
    if (!symbols.length) throw new Error("Aucune colonne « Symbol » trouvée");
    return { symbols, lots: [], skipped: [], hasLots: false };
  }
  const symbols = [];
  const lots = [];
  const skipped = [];
  for (const r of rows.slice(1)) {
    const symbol = String(r[idx.symbol] || "")
      .trim()
      .toUpperCase();
    if (!symbol) continue;
    if (!SYMBOL_OK.test(symbol)) {
      skipped.push(symbol);
      continue;
    }
    if (!symbols.includes(symbol)) symbols.push(symbol);
    let qty = idx.qty >= 0 ? parseNum(r[idx.qty]) : null;
    if (!qty) continue;
    const type = idx.type >= 0 ? String(r[idx.type] || "") : "";
    if (/sell|vente|vendre/i.test(type)) qty = -Math.abs(qty);
    lots.push({
      symbol,
      date: idx.date >= 0 ? parseDate(r[idx.date]) : "",
      qty,
      price: (idx.price >= 0 ? parseNum(r[idx.price]) : null) ?? 0,
      fees: (idx.fees >= 0 ? parseNum(r[idx.fees]) : null) ?? 0,
      note: idx.comment >= 0 ? String(r[idx.comment] || "").trim().slice(0, 200) : "",
    });
  }
  return { symbols, lots, skipped, hasLots: lots.length > 0 };
}

// Free text ("AAPL, MSFT\nPUST.PA") -> unique upper-case symbols
export function parseSymbolList(text) {
  const out = [];
  for (const raw of String(text || "").split(/[\s,;]+/)) {
    const s = raw.trim().replace(/^"|"$/g, "").toUpperCase();
    if (s && SYMBOL_OK.test(s) && !/^(SYMBOL|SYMBOLE)$/.test(s) && !out.includes(s)) out.push(s);
  }
  return out;
}
