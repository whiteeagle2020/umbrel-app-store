// Small SVG line chart with axes and a hover read-out. No library.
// drawChart(box, { t: [unix s], series: [{label, color, values, dash, width}], fmtY, fmtX, fmtTip })

const NS = "http://www.w3.org/2000/svg";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function niceTicks(lo, hi, count = 5) {
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

export function drawChart(box, { t, series, fmtY, fmtX, fmtTip, zero = false }) {
  const W = Math.max(280, box.clientWidth || 600);
  const H = W < 500 ? 200 : 260;
  const L = 6;
  const R = 62;
  const T = 10;
  const B = 24;
  const n = t.length;
  const vals = series.flatMap((s) => s.values.filter((v) => v != null && Number.isFinite(v)));
  if (n < 2 || !vals.length) {
    box.innerHTML = `<p class="hint">Pas assez de données pour cette période.</p>`;
    return;
  }
  let lo = Math.min(...vals, ...(zero ? [0] : []));
  let hi = Math.max(...vals, ...(zero ? [0] : []));
  const pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.02 || 1;
  lo -= pad;
  hi += pad;
  const x = (i) => L + (i / (n - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);

  let svg = `<svg xmlns="${NS}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="pchart">`;
  for (const v of niceTicks(lo, hi, 5)) {
    const yy = y(v).toFixed(1);
    const axis = zero && Math.abs(v) < 1e-9;
    svg += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" style="stroke:${axis ? "var(--muted)" : "var(--line)"}" ${axis ? 'stroke-dasharray="3 3"' : ""}/>`;
    svg += `<text x="${W - R + 6}" y="${+yy + 4}" font-size="11" style="fill:var(--muted)">${esc(fmtY(v))}</text>`;
  }
  const xt = Math.min(6, Math.max(2, Math.floor((W - R) / 110)));
  for (let j = 0; j <= xt; j++) {
    const i = Math.round((j / xt) * (n - 1));
    const anchor = j === 0 ? "start" : j === xt ? "end" : "middle";
    svg += `<text x="${x(i).toFixed(1)}" y="${H - 6}" font-size="11" style="fill:var(--muted)" text-anchor="${anchor}">${esc(fmtX(t[i]))}</text>`;
  }
  for (const s of [...series].reverse()) {
    let d = "";
    let pen = false;
    s.values.forEach((v, i) => {
      if (v == null || !Number.isFinite(v)) return (pen = false);
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    svg += `<path d="${d}" fill="none" style="stroke:${s.color}" stroke-width="${s.width || 1.6}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} stroke-linejoin="round"/>`;
  }
  svg += `<line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" style="stroke:var(--muted)" stroke-width="1" visibility="hidden"/>`;
  svg += series.map((s, k) => `<circle class="dot" data-k="${k}" r="3.5" style="fill:${s.color}" visibility="hidden"/>`).join("");
  svg += `<rect class="hit" x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/></svg>`;
  box.innerHTML = `<div class="pchart-wrap">${svg}<div class="ptip" hidden></div></div>`;

  const el = box.querySelector("svg");
  const tip = box.querySelector(".ptip");
  const cross = el.querySelector(".cross");
  const dots = [...el.querySelectorAll(".dot")];
  const move = (ev) => {
    const r = el.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1))));
    const xx = x(i);
    cross.setAttribute("x1", xx);
    cross.setAttribute("x2", xx);
    cross.setAttribute("visibility", "visible");
    dots.forEach((d, k) => {
      const v = series[k].values[i];
      if (v == null) return d.setAttribute("visibility", "hidden");
      d.setAttribute("cx", xx);
      d.setAttribute("cy", y(v));
      d.setAttribute("visibility", "visible");
    });
    tip.innerHTML = `<b>${esc(fmtTip(t[i]))}</b>${series
      .map((s) => `<div><i style="background:${s.color}"></i>${esc(s.label)} <span>${s.values[i] == null ? "–" : esc(fmtY(s.values[i], true))}</span></div>`)
      .join("")}`;
    tip.hidden = false;
    const left = (xx / W) * r.width;
    tip.style.left = `${left > r.width / 2 ? left - tip.offsetWidth - 12 : left + 12}px`;
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerdown", move);
  el.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
    dots.forEach((d) => d.setAttribute("visibility", "hidden"));
  });
}
