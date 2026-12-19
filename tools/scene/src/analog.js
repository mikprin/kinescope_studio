// Сцена analog: одна и та же волна в воде и в проводе. Линейные уравнения мелкой воды совпадают
// с телеграфными (C = const, L ∝ 1/h), поэтому обе дорожки рисуются из одного расчёта ngspice
// (sim/ngspice.py, вариант с `profile`): вода — поверхность η(x, t) над дном глубины h(x),
// провод — напряжение V(x, t) над дорожкой, ширина которой ∝ 1/Z (мельче → уже → Z выше).
//
// analog:
//   play: {at: .4, rate: 5n}         # сколько нс симуляции проходит за секунду сцены
//   rows:
//     - {case: gentle, view: water, label: "Вода", sub: "глубина h", metric: gain, metric_at: 6,
//        notes: [{at: 12, sub: "мельче → медленнее"}]}
//     - {case: gentle, view: wire,  label: "Провод", sub: "волновое сопротивление Z", metric: refl}
import { clamp01 } from "./geom.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, a, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) if (v != null) e.setAttribute(k, v); parent?.appendChild(e); return e; };
const div = (cls, parent, html) => { const d = document.createElement("div"); d.className = cls; if (html != null) d.innerHTML = html; parent.appendChild(d); return d; };
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const pos = (e, x, y) => (e.style.transform = `translate(${x}px, ${y}px)`);
const UNITS = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3 };
const num = (x) => { const m = String(x).match(/^([-+0-9.eE]+)\s*([fpnum])?$/); return m ? +m[1] * (UNITS[m[2]] ?? 1) : +x; };
const idxAt = (tt, ts) => { let a = 0, b = tt.length - 1; if (ts <= tt[0]) return 0; while (b - a > 1) { const m = (a + b) >> 1; if (tt[m] <= ts) a = m; else b = m; } return a; };
const fmt = (x) => x.toFixed(2).replace(".", ",").replace(/0$/, "");
/** Гладкая кривая через точки (Catmull-Rom → кубические Безье): только вид, узлы расчёта не сдвигаются. */
function smooth(P) {
  let d = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[Math.max(0, i - 1)], b = P[i], c = P[i + 1], e = P[Math.min(P.length - 1, i + 2)];
    d += ` C${(b[0] + (c[0] - a[0]) / 6).toFixed(1)},${(b[1] + (c[1] - a[1]) / 6).toFixed(1)} ${(c[0] - (e[0] - b[0]) / 6).toFixed(1)},${(c[1] - (e[1] - b[1]) / 6).toFixed(1)} ${c[0].toFixed(1)},${c[1].toFixed(1)}`;
  }
  return d;
}
const lerpRow = (row, xs, x) => { let k = 0; while (k < xs.length - 2 && xs[k + 1] < x) k++; const q = (x - xs[k]) / (xs[k + 1] - xs[k] || 1); return [row[k] + (row[k + 1] - row[k]) * q, k, q]; };

export function buildAnalog(root, spec, T, W, H) {
  const A = spec.analog, sim = spec.__sim, tt = sim.t;
  const layer = (cls, z) => { const e = cls === "svg" ? sv("svg", { class: "layer", width: W, height: H }, root) : div("layer ovl", root); e.style.width = W + "px"; e.style.height = H + "px"; if (z) e.style.zIndex = z; return e; };
  const svg = layer("svg"), ovl = layer("div");
  const rows = A.rows, n = rows.length;
  const top = A.top ?? 40, bottom = A.bottom ?? H - 40, gap = A.gap ?? 40;
  const rh = (bottom - top - gap * (n - 1)) / n;
  const X0 = A.x0 ?? 150, X1 = A.x1 ?? W - 110;
  const play = A.play ?? { at: .4, rate: "5n" }, rate = num(play.rate);
  const simT = (t) => Math.min(tt[tt.length - 1], Math.max(0, (t - (play.at ?? 0)) * rate));
  const fadeIn = (t) => clamp01((t - (A.appear ?? 0)) / .5);
  const stats = [];

  rows.forEach((r, ri) => {
    const c = sim.cases[r.case];
    if (!c) throw new Error(`analog.rows[${ri}].case: нет варианта «${r.case}» в spice.cases`);
    const m = c.meta, xs = m.xs, h = m.h, nX = xs.length;
    const X = (x) => X0 + (X1 - X0) * x;
    const y0 = top + ri * (rh + gap);
    const g = sv("g", {}, svg), lab = div("", ovl);
    const inc = m.incident || 1, vmax = Math.max(m.peak, inc) * 1.05;
    const hAt = (k) => h[Math.min(h.length - 1, Math.max(0, k === 0 ? 0 : k - 1))];
    let draw;

    if (r.view === "water") {
      // поверхность — в верхней трети ряда, дно — на глубине D·h; амплитуда волны в пикселях
      const ys = y0 + Math.round(rh * .5), D = y0 + rh - 16 - ys, amp = (ys - y0 - 84) / vmax;
      const bed = xs.map((x, k) => [X(x), ys + D * (k === 0 ? h[0] : k === nX - 1 ? h[h.length - 1] : (h[k - 1] + h[k]) / 2)]);
      const bedD = bed.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" L");
      sv("path", { d: `M${X0},${y0 + rh} L${bedD} L${X1},${y0 + rh} Z`, fill: "var(--bg-deep)" }, g);
      sv("path", { d: `M${bedD}`, fill: "none", stroke: "var(--trace)", "stroke-width": 3, "stroke-linejoin": "round" }, g);
      sv("line", { x1: X0, y1: ys, x2: X1, y2: ys, stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "10 8" }, g);
      const water = sv("path", { fill: "var(--trace-dim)", opacity: .6 }, g);
      const surf = sv("path", { fill: "none", stroke: "var(--accent)", "stroke-width": 5, "stroke-linejoin": "round" }, g);
      // лопатка генератора волн: наклон по напряжению на входе
      const pad = sv("rect", { x: X0 - 14, y: ys - 70, width: 12, height: D + 70, rx: 3, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 3 }, g);
      // частицы воды (линейная теория длинных волн): скорость u = η·√(g/h) одна по всей глубине,
      // подъём ζ = η·(доля высоты над дном). Смещение ξ = ∫u dt — накопленная сумма по отсчётам
      const hNode = xs.map((_, k) => (k === 0 ? h[0] : k === nX - 1 ? h[h.length - 1] : (h[k - 1] + h[k]) / 2));
      const cum = [new Float32Array(nX)];
      for (let i = 1; i < c.x.length; i++) {
        const prev = cum[i - 1], cur = new Float32Array(nX), dt = tt[i] - tt[i - 1];
        for (let k = 0; k < nX; k++) cur[k] = prev[k] + c.x[i][k] / Math.sqrt(hNode[k]) * dt;
        cum.push(cur);
      }
      // одиночные волны (как в симуляторе цунами) несут воду вперёд; между волнами она стекает
      // обратно — показываем ξ минус её среднее за период источника (обратное течение)
      const per = num(spec.spice.source?.period ?? "10n"), win = Math.max(1, Math.round(per / (tt[1] - tt[0])));
      const hp = cum.map((row, i) => {
        const a = cum[Math.max(0, i - win)], out = new Float32Array(nX);
        for (let k = 0; k < nX; k++) out[k] = row[k] - (row[k] + a[k]) / 2;
        return out;
      });
      const xiPx = (r.drift ?? 26) / per;   // px на единицу ∫η/√h dt
      const dots = [], cols = r.dots ?? 26, levels = [.22, .5, .78];
      for (let j = 0; j < cols; j++) for (const f of levels) {
        const x = (j + .5) / cols;
        dots.push({ x, f, e: sv("circle", { r: 3.2, fill: "var(--ink-2)", opacity: .55 }, g) });
      }
      draw = (row, i) => {
        const P = xs.map((x, k) => [X(x), ys - row[k] * amp]);
        const d = smooth(P);
        surf.setAttribute("d", d);
        water.setAttribute("d", d + " L" + [...bed].reverse().map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" L") + " Z");
        pad.setAttribute("transform", `rotate(${(-row[0] * 6).toFixed(2)} ${X0 - 8} ${ys + D})`);
        // смещение ξ считаем от среднего по времени — иначе медленный дрейф уводит частицы
        for (const p of dots) {
          const [eta, k, q] = lerpRow(row, xs, p.x);
          const hh = hNode[k] + (hNode[k + 1] - hNode[k]) * q;
          const xi = (hp[i][k] + (hp[i][k + 1] - hp[i][k]) * q) * xiPx;
          const yb = ys + D * hh, y = yb - (yb - ys) * (1 - p.f) - eta * amp * (1 - p.f);
          p.e.setAttribute("cx", (X(p.x) + xi).toFixed(1)); p.e.setAttribute("cy", y.toFixed(1));
        }
      };
    } else {
      // провод: вид сверху на дорожку переменной ширины (∝ 1/Z ∝ √h), над ней V(x, t)
      const yt = y0 + rh - 60, w0 = r.width ?? 30, amp = (yt - w0 / 2 - 14 - y0 - 84) / vmax;
      const halfW = xs.map((_, k) => w0 / 2 * Math.sqrt(k === 0 ? h[0] : k === nX - 1 ? h[h.length - 1] : (h[k - 1] + h[k]) / 2));
      const up = xs.map((x, k) => `${X(x).toFixed(1)},${(yt - halfW[k]).toFixed(1)}`), dn = xs.map((x, k) => `${X(x).toFixed(1)},${(yt + halfW[k]).toFixed(1)}`).reverse();
      sv("path", { d: "M" + up.join(" L") + " L" + dn.join(" L") + " Z", fill: "var(--trace)" }, g);
      // драйвер слева и согласованный резистор справа
      sv("rect", { x: X0 - 104, y: yt - 44, width: 92, height: 88, rx: 6, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4 }, g);
      for (let k = 0; k < 3; k++) for (const yy of [yt - 56, yt + 44]) sv("line", { x1: X0 - 84 + k * 26, y1: yy, x2: X0 - 84 + k * 26, y2: yy + 12, stroke: "var(--trace)", "stroke-width": 3 }, g);
      sv("line", { x1: X0 - 12, y1: yt, x2: X0, y2: yt, stroke: "var(--trace)", "stroke-width": w0 * Math.sqrt(h[0]) }, g);
      sv("rect", { x: X1 + 4, y: yt - 13, width: 54, height: 26, rx: 3, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 3 }, g);
      sv("line", { x1: X1, y1: yt, x2: X1 + 4, y2: yt, stroke: "var(--trace)", "stroke-width": 6 }, g);
      const base = yt - w0 / 2 - 14;
      sv("line", { x1: X0, y1: base - inc * amp, x2: X1, y2: base - inc * amp, stroke: "var(--trace-dim)", "stroke-width": 2, "stroke-dasharray": "10 8" }, g);
      const area = sv("path", { fill: "var(--trace-dim)", opacity: .6 }, g);
      const curve = sv("path", { fill: "none", stroke: "var(--accent)", "stroke-width": 5, "stroke-linejoin": "round" }, g);
      draw = (row) => {
        const d = smooth(xs.map((x, k) => [X(x), base - row[k] * amp]));
        curve.setAttribute("d", d);
        area.setAttribute("d", d + ` L${X1},${base} L${X0},${base} Z`);
      };
    }

    // подпись ряда (слева сверху), заметки по времени меняют её вторую строку
    const tl = div("tlabel" + (r.dim ? " dim" : ""), lab, `<b>${esc(r.label)}</b><span>${esc(r.sub)}</span>`);
    pos(tl, A.label_x ?? 48, y0);
    const subEl = tl.querySelector("span");
    const notes = [{ at: -1, sub: r.sub }, ...(r.notes ?? [])].sort((a, b) => a.at - b.at);
    // главная цифра ряда — из расчёта (D7)
    let big = null;
    if (r.metric) {
      const val = r.metric === "gain" ? `×${fmt(m.gain)}` : `${Math.round(Math.abs(m.refl_pct))}%`;
      const sub = r.metric_sub ?? (r.metric === "gain" ? "выше на мелком" : "отражается назад");
      big = div("tresult small" + (r.metric === "refl" && Math.abs(m.refl_pct) > 20 ? " bad" : " acc"), lab, `<b>${esc(val)}</b><span>${esc(sub)}</span>`);
      big.style.textAlign = "right";
      big.dataset.right = String(A.metric_right ?? W - 140);
    }
    T.at(0, 1e9, (_, t) => {
      const i = idxAt(tt, simT(t));
      draw(c.x[i], i);
      const o = fadeIn(t);
      g.style.opacity = o; tl.style.opacity = o;
      const nt = notes.filter((e) => t >= e.at).pop();
      if (subEl.textContent !== nt.sub) subEl.textContent = nt.sub;
      if (big) {
        big.style.opacity = clamp01((t - (r.metric_at ?? 0)) / .4);
        const bw = big.getBoundingClientRect().width;
        pos(big, +big.dataset.right - bw, y0 + 4);
      }
    }, "linear", 1);
    stats.push({ row: ri, case: r.case, view: r.view, gain: m.gain, refl_pct: m.refl_pct, z_ratio: m.z_ratio });
  });
  return { stats };
}
