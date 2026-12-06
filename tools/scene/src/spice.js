// Сцены по данным ngspice (sim/ngspice.py кладёт результат в spec.__sim).
//   line    — фронт бежит по дорожке V(x, t) + осциллограмма ближнего и дальнего конца с курсором
//   compare — дальний конец для нескольких вариантов согласования, числа из симуляции
import { clamp01, ease } from "./geom.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
const div = (cls, parent, html) => { const d = document.createElement("div"); d.className = cls; if (html != null) d.innerHTML = html; parent.appendChild(d); return d; };
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const pos = (e, x, y) => (e.style.transform = `translate(${x}px, ${y}px)`);
const ns = (t) => (t * 1e9).toFixed(2);
/** «2p» + «Ф» → «2 пФ»: единицы СПАЙСа в русские приставки. */
const unit = (x, u) => {
  const m = String(x).match(/^([-+0-9.eE]+)\s*(meg|[fpnumkg])?$/);
  if (!m) return `${x} ${u}`;
  const pre = { f: "ф", p: "п", n: "н", u: "мк", m: "м", k: "к", meg: "М", g: "Г" }[m[2]] ?? "";
  return `${m[1]} ${pre}${u}`;
};

/** Индекс отсчёта для времени симуляции ts. */
const idxAt = (tt, ts) => { let a = 0, b = tt.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (tt[m] <= ts) a = m; else b = m; } return a; };

function polyline(tt, vals, X, Y, upto) {
  const n = Math.max(2, upto + 1), out = [];
  for (let i = 0; i < n && i < tt.length; i++) out.push(`${X(tt[i]).toFixed(1)},${Y(vals[i]).toFixed(1)}`);
  return "M" + out.join(" L");
}

export function buildLine(root, spec, T) {
  const sim = spec.__sim, S = spec.line_scene ?? {};
  const cs = spec.spice.cases.find((c) => c.id === (S.case ?? spec.spice.cases[0].id));
  const data = sim.cases[cs.id], tt = sim.t, meta = data.meta, nX = data.x[0].length;
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root);
  const ovl = div("layer ovl", root);
  const play = S.play ?? { at: .8, dur: 7 };
  const simT = (t) => tt[tt.length - 1] * ease.linear(clamp01((t - play.at) / play.dur));
  const vmax = Math.max(1.2, meta.peak * 1.05), v = meta.v;

  // ---- дорожка: драйвер → линия → приёмник, над ней V(x)
  const LX0 = 360, LX1 = 1560, base = S.trace_y ?? 560, vs = 170 / vmax;
  const XL = (i) => LX0 + (LX1 - LX0) * i / (nX - 1), YL = (val) => base - val * vs;
  const chip = (x, w, title, sub) => {
    sv("rect", { x, y: base - 60, width: w, height: 120, rx: 6, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4 }, svg);
    for (let k = 0; k < 4; k++) for (const yy of [base - 72, base + 60]) sv("line", { x1: x + 22 + k * (w - 44) / 3, y1: yy, x2: x + 22 + k * (w - 44) / 3, y2: yy + 12, stroke: "var(--trace)", "stroke-width": 3 }, svg);
    const l = div("tlabel", ovl, `<b>${esc(title)}</b><span>${esc(sub)}</span>`);
    pos(l, x, base + 90);
  };
  chip(LX0 - 248, 220, S.driver ?? "Драйвер", S.driver_sub ?? `R вых ${cs.rs} Ом`);
  chip(LX1 + 28, 220, S.receiver ?? "Приёмник", S.receiver_sub ?? (cs.rload != null ? `терминатор ${cs.rload} Ом` : `вход ${unit(cs.cload ?? "0", "Ф")}`));
  sv("line", { x1: LX0 - 28, y1: base, x2: LX1 + 28, y2: base, stroke: "var(--trace)", "stroke-width": 6 }, svg);
  for (const lv of [v, meta.final].filter((a, i, A) => A.indexOf(a) === i)) {
    sv("line", { x1: LX0, y1: YL(lv), x2: LX1, y2: YL(lv), stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "10 8" }, svg);
  }
  const lvl = div("tref", ovl, `${v} В`); pos(lvl, LX0 - 100, YL(v) - 14);
  const zl = div("tref", ovl, `Z0 = ${spec.spice.line?.z0 ?? 50} Ом · задержка ${unit(spec.spice.line?.td ?? "2n", "с")}`); pos(zl, LX0 + 8, base + 18);
  const area = sv("path", { fill: "var(--trace-dim)", opacity: .55 }, svg);
  const curve = sv("path", { fill: "none", stroke: "var(--ink)", "stroke-width": 5, "stroke-linejoin": "round" }, svg);

  // ---- осциллограмма: ближний и дальний конец
  const PX0 = LX0, PX1 = LX1, PY0 = S.scope_y ?? 760, PH = 230;
  const X = (ts) => PX0 + (PX1 - PX0) * ts / tt[tt.length - 1];
  const vlo = Math.min(0, meta.undershoot) - .1;
  const Y = (val) => PY0 + PH * (1 - (val - vlo) / (vmax - vlo));
  sv("rect", { x: PX0, y: PY0, width: PX1 - PX0, height: PH, fill: "none", stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);
  sv("line", { x1: PX0, y1: Y(meta.final), x2: PX1, y2: Y(meta.final), stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "10 8" }, svg);
  for (let k = 0; k <= Math.floor(tt[tt.length - 1] * 1e9); k += 2) { const a = div("tref", ovl, `${k}`); pos(a, X(k * 1e-9) - 8, PY0 + PH + 10); }
  const ax = div("tref", ovl, "нс"); pos(ax, PX1 + 40, PY0 + PH + 10);
  const near = data.x.map((r) => r[0]), far = data.x.map((r) => r[nX - 1]);
  const pNear = sv("path", { fill: "none", stroke: "var(--trace)", "stroke-width": 3 }, svg);
  const pFar = sv("path", { fill: "none", stroke: "var(--ink)", "stroke-width": 4 }, svg);
  const ln = div("tlabel dim", ovl, "<b>ближний</b><span>у драйвера</span>"); pos(ln, 112, PY0 + 20);
  const lf = div("tlabel", ovl, "<b>дальний</b><span>у приёмника</span>"); pos(lf, 112, PY0 + 120);
  const cur = sv("line", { y1: PY0 - 6, y2: PY0 + PH + 6, stroke: "var(--ink-2)", "stroke-width": 2 }, svg);
  const dot = sv("circle", { r: 9, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4 }, svg);
  const clock = div("tclock", ovl); pos(clock, 1808 - 330, 96);

  // ---- главная цифра: выброс на дальнем конце (из симуляции)
  const ipk = far.indexOf(Math.max(...far));
  const big = div("tresult acc", ovl, meta.overshoot_pct > .5
    ? `<b>+${Math.round(meta.overshoot_pct)}%</b><span>выброс на приёмнике</span>`
    : `<b>0%</b><span>выброса нет</span>`);
  pos(big, Math.min(X(tt[ipk]) + 24, 1808 - 560), PY0 - 74);
  const pk = sv("circle", { cx: X(tt[ipk]), cy: Y(far[ipk]), r: 11, fill: "var(--bg)", stroke: "var(--accent)", "stroke-width": 4, opacity: 0 }, svg);

  T.at(0, 1e9, (_, t) => {
    const ts = simT(t), i = idxAt(tt, ts), row = data.x[i];
    const pts = row.map((val, k) => `${XL(k).toFixed(1)},${YL(val).toFixed(1)}`);
    curve.setAttribute("d", "M" + pts.join(" L"));
    area.setAttribute("d", `M${XL(0)},${base} L` + pts.join(" L") + ` L${XL(nX - 1)},${base} Z`);
    pNear.setAttribute("d", polyline(tt, near, X, Y, i));
    pFar.setAttribute("d", polyline(tt, far, X, Y, i));
    cur.setAttribute("x1", X(ts)); cur.setAttribute("x2", X(ts));
    dot.setAttribute("cx", X(ts)); dot.setAttribute("cy", Y(far[i]));
    clock.textContent = `t = ${ns(ts)} нс`;
    const q = clamp01((i - ipk) / 25);
    big.style.opacity = q; pk.setAttribute("opacity", q);
  }, "linear", 1);
  return { stats: { case: cs.id, ...meta } };
}

export function buildCompare(root, spec, T) {
  const sim = spec.__sim, S = spec.compare_scene ?? {}, tt = sim.t;
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root);
  const ovl = div("layer ovl", root);
  const rows = S.rows ?? spec.spice.cases.map((c) => ({ case: c.id, label: c.id }));
  const top = S.top ?? 280, rh = (S.h ?? 700) / rows.length, X0 = 560, X1 = 1380;
  const vmax = Math.max(...rows.map((r) => sim.cases[r.case].meta.peak)) * 1.05;
  const vlo = Math.min(0, ...rows.map((r) => sim.cases[r.case].meta.undershoot)) - .05;
  const X = (ts) => X0 + (X1 - X0) * ts / tt[tt.length - 1];
  const draw = S.draw ?? { at: .6, dur: 2.4 };
  const stats = [];
  rows.forEach((r, ri) => {
    const m = sim.cases[r.case].meta, far = sim.cases[r.case].x.map((x) => x[x.length - 1]);
    const y0 = top + ri * rh, h = rh - 44;
    const Y = (val) => y0 + h * (1 - (val - vlo) / (vmax - vlo));
    sv("line", { x1: X0, y1: Y(m.final), x2: X1, y2: Y(m.final), stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "10 8" }, svg);
    sv("line", { x1: X0, y1: y0 + h, x2: X1, y2: y0 + h, stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);
    const p = sv("path", { d: polyline(tt, far, X, Y, tt.length - 1), fill: "none", stroke: r.accent ? "var(--accent)" : "var(--ink)", "stroke-width": 4, "stroke-linejoin": "round" }, svg);
    const L = p.getTotalLength();
    p.style.strokeDasharray = `${L} ${L}`;
    const lab = div("tlabel" + (r.accent ? " acc" : ""), ovl, `<b>${esc(r.label)}</b><span>${esc(r.sub)}</span>`);
    pos(lab, 112, y0 + h / 2 - 40);
    const res = div("tresult small" + (r.accent ? " acc" : ""), ovl,
      `<b>${m.overshoot_pct > .5 ? "+" + Math.round(m.overshoot_pct) + "%" : "0%"}</b><span>выброс</span><br><b>${m.settled ? m.settle_ns.toFixed(1) : "&gt;" + Math.round(tt[tt.length - 1] * 1e9)}</b><span>нс до ±5%</span>`);
    pos(res, X1 + 48, y0 + h / 2 - 52);
    const t0 = draw.at + ri * .35;
    T.at(t0, draw.dur, (q) => { p.style.strokeDashoffset = L * (1 - q); }, "inOut");
    T.at(t0, .4, (q) => (lab.style.opacity = q));
    T.at(t0 + draw.dur, .5, (q) => (res.style.opacity = q));
    stats.push({ case: r.case, ...m });
  });
  for (let k = 0; k <= Math.floor(tt[tt.length - 1] * 1e9); k += 2) { const a = div("tref", ovl, `${k}`); pos(a, X(k * 1e-9) - 8, top + rows.length * rh - 34); }
  const ax = div("tref", ovl, "нс · дальний конец линии"); pos(ax, X0, top - 44);
  return { stats };
}

/** Маленький осциллограф поверх 3D-сцены: ближний и дальний конец, курсор, главная цифра. */
export function makeScope(root, T, { tt, data, play }, o = {}) {
  const [x, y, w, h] = o.rect ?? [1180, 760, 628, 236];
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root);
  svg.style.zIndex = 5;
  const ovl = div("layer ovl", root);
  ovl.style.zIndex = 6;
  ovl.dataset.panel = [x - 16, y - 64, x + w + 16, y + h + 72].join(",");   // текст осциллографа не выходит за рамку
  ovl.dataset.name = "scope";
  const m = data.meta, nX = data.x[0].length;
  const near = data.x.map((r) => r[0]), far = data.x.map((r) => r[nX - 1]);
  const vlo = Math.min(0, m.undershoot) - .1, vhi = Math.max(1.2, m.peak * 1.08);
  const X = (ts) => x + w * ts / tt[tt.length - 1], Y = (v) => y + h * (1 - (v - vlo) / (vhi - vlo));
  sv("rect", { x: x - 16, y: y - 64, width: w + 32, height: h + 136, rx: 8, fill: "var(--bg)", stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);
  sv("line", { x1: x, y1: Y(m.final), x2: x + w, y2: Y(m.final), stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "8 6" }, svg);
  const pn = sv("path", { fill: "none", stroke: "var(--trace)", "stroke-width": 3 }, svg);
  const pf = sv("path", { fill: "none", stroke: "var(--accent)", "stroke-width": 4 }, svg);
  const cur = sv("line", { y1: y - 4, y2: y + h + 4, stroke: "var(--ink-2)", "stroke-width": 2 }, svg);
  const head = div("tref", ovl, '<span style="color:var(--accent)">приёмник</span> · драйвер'); pos(head, x, y - 52);
  const clock = div("tref", ovl); pos(clock, x + w - 170, y - 52);
  const big = div("tresult acc small", ovl, m.overshoot_pct > .5 ? `<b>+${Math.round(m.overshoot_pct)}%</b><span>выброс</span>` : `<b>0%</b><span>выброса нет</span>`);
  pos(big, x, y + h + 8);
  const ipk = far.indexOf(Math.max(...far));
  T.at(0, 1e9, (_, t) => {
    const ts = tt[tt.length - 1] * clamp01((t - play.at) / play.dur), i = idxAt(tt, ts);
    pn.setAttribute("d", polyline(tt, near, X, Y, i)); pf.setAttribute("d", polyline(tt, far, X, Y, i));
    cur.setAttribute("x1", X(ts)); cur.setAttribute("x2", X(ts));
    clock.textContent = `t = ${ns(ts)} нс`;
    const vis = clamp01((t - play.at + .4) / .4);
    svg.style.opacity = vis; ovl.style.opacity = vis;
    big.style.opacity = clamp01((i - ipk) / 25);
  }, "linear", 2);
}
