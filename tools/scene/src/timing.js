// Модуль «timing»: сигналы считаются моделью канала, а не рисуются от руки (D7).
//   lanes — дорожки осциллографа: строб, сосед-агрессор, линия данных; чтение по стробу, ошибки.
//   eye   — глазковая диаграмма: сотни битовых интервалов наложены друг на друга.
// Единицы: время в UI (битовый интервал), напряжение нормировано: 0 — «ноль», 1 — «единица», Vref = 0.5.
import { clamp01, ease } from "./geom.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
const div = (cls, parent, text) => { const d = document.createElement("div"); d.className = cls; if (text != null) d.textContent = text; parent.appendChild(d); return d; };

// ---------- физика ----------
export function rng(seed = 1) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

/** Переходная характеристика канала: звено 2-го порядка (полоса bw в долях битовой частоты, затухание zeta). */
function step(t, ch) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * (ch.bw ?? 1.2), z = ch.zeta ?? .5, k = Math.sqrt(1 - z * z), wd = w * k;
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + z / k * Math.sin(wd * t));
}

/** Аналоговый сигнал битовой последовательности через канал. N отсчётов на UI, phase — сдвиг в UI. */
export function wave(bits, ch, N, phase = 0) {
  const n = bits.length * N, v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / N - phase;
    let s = bits[0];
    for (let k = 1; k < bits.length; k++) if (bits[k] !== bits[k - 1]) s += (bits[k] - bits[k - 1]) * step(t - k, ch);
    v[i] = s;
  }
  return v;
}

/** Наводка: пропорциональна скорости изменения напряжения у соседа (ёмкостная связь). */
function xtalk(agg, k, N) {
  const d = new Float64Array(agg.length);
  for (let i = 1; i < agg.length; i++) d[i] = (agg[i] - agg[i - 1]) * N;
  const m = Math.max(1e-9, ...d.map(Math.abs));
  return d.map((x) => -k * x / m);   // знак: фронт соседа «тянет» жертву в противоположную сторону
}

/** Шум: гаусс, сглаженный однополюсным фильтром, детерминирован seed. */
function noise(n, sigma, seed, N) {
  const r = rng(seed), out = new Float64Array(n), a = Math.exp(-2 * Math.PI * 3 / N);
  let y = 0;
  for (let i = 0; i < n; i++) { y = a * y + (1 - a) * gauss(r) * sigma * 4; out[i] = y; }
  return out;
}

/** Раскрытие глаза для каждой фазы чтения в [0, 2) UI от начала бита (у канала есть задержка). */
export function eyeScan(v, bits, N, from = 2, to = bits.length - 3) {
  const out = [];
  for (let ph = 0; ph < 2 * N; ph++) {
    let min1 = 9, max0 = -9;
    for (let k = from; k < to; k++) { const s = v[k * N + ph]; if (bits[k]) min1 = Math.min(min1, s); else max0 = Math.max(max0, s); }
    out.push({ ph, h: min1 - max0, min1, max0, open: min1 > .5 && max0 < .5 });
  }
  const best = out.reduce((a, b) => (b.h > a.h ? b : a));
  let a = best.ph, b = best.ph;
  if (best.open) { while (a > 0 && out[a - 1].open) a--; while (b < out.length - 1 && out[b + 1].open) b++; }
  return { best, width: best.open ? (b - a + 1) / N : 0, a, b, phases: out };
}

/** «Тренировка» чтения: лучшая фаза на чистом канале по случайной последовательности. */
export function trainedPhase(ch, N) {
  const bits = randomBits(200, 99);
  return eyeScan(wave(bits, ch, N), bits, N).best.ph / N;
}

const bitsOf = (s) => (Array.isArray(s) ? s : String(s).replace(/\s/g, "").split("").map(Number));
export const randomBits = (n, seed) => { const r = rng(seed); return Array.from({ length: n }, () => (r() < .5 ? 0 : 1)); };

/** Сигнал жертвы с помехами. imp: {xtalk: {k, bits|seed, phase}, noise: {sigma, seed}} */
export function impaired(bits, ch, N, imp = {}) {
  let v = wave(bits, ch, N);
  if (imp.xtalk) {
    const ab = imp.xtalk.bits ? bitsOf(imp.xtalk.bits) : randomBits(bits.length, imp.xtalk.seed ?? 3);
    const x = xtalk(wave(ab, ch, N, imp.xtalk.phase ?? .45), imp.xtalk.k ?? .3, N);
    v = v.map((s, i) => s + x[i]);
  }
  if (imp.dfe) {
    // DFE: из входа вычитаются «хвосты» уже принятых битов; веса — отсчёты импульсной характеристики
    // канала в момент чтения. Решения считаются верными (идеальная обратная связь, без размножения ошибок).
    const c0 = trainedPhase(ch, N), w = Array.from({ length: imp.dfe }, (_, j) => step(c0 + j + 1, ch) - step(c0 + j, ch));
    v = v.map((s, i) => {
      const k = Math.floor(i / N - c0 + .5);
      w.forEach((wj, j) => { const b = bits[k - j - 1]; if (b != null) s -= (b - .5) * wj; });
      return s;
    });
  }
  if (imp.noise) { const z = noise(v.length, imp.noise.sigma ?? .03, imp.noise.seed ?? 7, N); v = v.map((s, i) => s + z[i]); }
  return v;
}

// ---------- сцена «lanes» ----------
export function buildLanes(root, spec, T) {
  const L = spec.timing, N = 48, ch = L.channel ?? {};
  const victim = L.lanes.find((l) => l.sample);
  const skew = trainedPhase(ch, N);        // момент чтения после тренировки, UI от начала бита
  let t50 = 0; while (step(t50, ch) < .5) t50 += .01;
  const nUI = bitsOf(victim.bits).length;
  const X0 = 300, X1 = 1808, ux = (X1 - X0) / nUI;
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root);
  const ovl = div("layer ovl", root);
  const sweep = L.sweep ?? { at: .5, dur: 3.2 };
  const sweepX = (t) => X0 + (X1 - X0) * ease.inOut(clamp01((t - sweep.at) / sweep.dur));
  const clip = sv("clipPath", { id: "sweep" }, sv("defs", {}, svg));
  const clipR = sv("rect", { x: 0, y: 0, width: 0, height: 1080 }, clip);

  // сетка UI
  const top = L.top ?? 250;
  let y = top;
  const lanes = L.lanes.map((l) => {
    const h = l.h ?? (l.sample ? 250 : 110);
    const o = { ...l, y, h };
    y += h + (l.gap ?? 34);
    return o;
  });
  const bottom = y - 34;
  for (let k = 0; k <= nUI; k++) sv("line", { x1: X0 + k * ux, y1: top - 14, x2: X0 + k * ux, y2: bottom, stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);

  const stats = { errors: [], sent: [], read: [] };
  const lanesG = sv("g", { "clip-path": "url(#sweep)" }, svg);
  for (const l of lanes) {
    let v, bits;
    if (l.kind === "strobe") { bits = Array.from({ length: nUI + 2 }, (_, k) => k % 2 ? 1 : 0); v = wave(bits, ch, N, l.phase ?? (skew - t50)).slice(0, nUI * N); }
    else { bits = bitsOf(l.bits); v = l.sample ? impaired(bits, ch, N, l) : wave(bits, l.channel ?? ch, N, l.phase ?? 0); }
    const lo = -.35, hi = 1.35;
    const Y = (s) => l.y + l.h * (1 - (s - lo) / (hi - lo));
    const d = "M" + Array.from(v, (s, i) => `${(X0 + i / N * ux).toFixed(1)},${Y(s).toFixed(1)}`).join(" L");
    const col = l.dim ? "var(--trace)" : "var(--ink)";
    sv("path", { d, fill: "none", stroke: col, "stroke-width": l.sample ? 4 : 3, "stroke-linejoin": "round" }, lanesG);
    const lab = div("tlabel" + (l.dim ? " dim" : ""), ovl);
    lab.innerHTML = `<b></b><span></span>`;
    lab.querySelector("b").textContent = l.label;
    lab.querySelector("span").textContent = l.sub ?? "";
    lab.style.transform = `translate(112px, ${l.y + l.h / 2 - 26}px)`;
    if (l.sample) {
      // порог и точки чтения
      sv("line", { x1: X0, y1: Y(.5), x2: X1, y2: Y(.5), stroke: "var(--trace)", "stroke-width": 2, "stroke-dasharray": "10 8" }, svg);
      const vr = div("tref", ovl, "Vref"); vr.style.transform = `translate(${X1 + 12}px, ${Y(.5) - 16}px)`;
      const rowY = bottom + 30;
      const rs = div("tlabel dim", ovl); rs.innerHTML = "<span>отправлено</span>"; rs.style.transform = `translate(112px, ${rowY}px)`;
      const rr = div("tlabel", ovl); rr.innerHTML = "<span>прочитано</span>"; rr.style.transform = `translate(112px, ${rowY + 52}px)`;
      for (let k = 0; k < nUI; k++) {
        if (k + (l.skew ?? skew) >= nUI) break;
        const ts = k + (l.skew ?? skew), i = Math.round(ts * N), s = v[Math.min(i, v.length - 1)], got = s > .5 ? 1 : 0, bad = got !== bits[k];
        stats.sent.push(bits[k]); stats.read.push(got);
        if (bad) stats.errors.push({ ui: k, v: +s.toFixed(3) });
        const x = X0 + ts * ux;
        const mk = sv("line", { x1: x, y1: top - 14, x2: x, y2: l.y + l.h, stroke: bad ? "var(--alert)" : "var(--trace)", "stroke-width": 2, "stroke-dasharray": "3 7" }, svg);
        const ring = sv("circle", { cx: x, cy: Y(s), r: 10, fill: "var(--bg)", stroke: bad ? "var(--alert)" : "var(--ink)", "stroke-width": 4 }, svg);
        const b1 = div("tbit dim", ovl, String(bits[k])), b2 = div("tbit" + (bad ? " bad" : ""), ovl, String(got));
        b1.style.transform = `translate(${x - 12}px, ${rowY}px)`; b2.style.transform = `translate(${x - 12}px, ${rowY + 52}px)`;
        T.at(0, 1e9, (_, t) => {
          const on = sweepX(t) >= x;
          const tp = on ? clamp01((t - (sweep.at + sweep.dur * passT(x))) / .25) : 0;
          for (const e of [mk, ring]) e.style.opacity = tp;
          b1.style.opacity = tp; b2.style.opacity = tp;
          ring.setAttribute("r", 10 * (1 + (bad ? .6 : .25) * Math.sin(Math.PI * tp)));
        }, "linear", 1);
        if (bad && l.callout !== false) {
          const c = div("tcallout", ovl);
          c.innerHTML = `<b></b><span></span>`;
          c.querySelector("b").textContent = l.error_text ?? `прочитан ${got} вместо ${bits[k]}`;
          c.querySelector("span").textContent = l.error_sub ?? "";
          const cy = l.y - 8;
          const cx = Math.min(x + 26, 1808 - 520);
          c.style.transform = `translate(${cx}px, ${top - 120}px)`;
          const ld = sv("path", { d: `M${x},${top - 20} L${x},${Y(s) - 14}`, stroke: "var(--alert)", "stroke-width": 3, fill: "none" }, svg);
          T.at(0, 1e9, (_, t) => { const q = clamp01((t - (sweep.at + sweep.dur * passT(x)) - .3) / .4); c.style.opacity = q; ld.style.opacity = q; }, "linear", 1);
        }
      }
    }
  }
  // сопоставить x → момент прохода развёртки (обратная к ease.inOut — численно)
  function passT(x) {
    const target = (x - X0) / (X1 - X0);
    let a = 0, b = 1;
    for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (ease.inOut(m) < target) a = m; else b = m; }
    return a;
  }
  // ось UI
  for (let k = 0; k < nUI; k += 2) { const a = div("tref", ovl, `${k}`); a.style.transform = `translate(${X0 + k * ux + 6}px, ${top - 44}px)`; }
  const ax = div("tref", ovl, "UI"); ax.style.transform = `translate(240px, ${top - 44}px)`;
  T.at(0, 1e9, (_, t) => clipR.setAttribute("width", sweepX(t)), "linear", 0);
  stats.ber = `${stats.errors.length}/${stats.read.length}`;
  stats.sample_phase_ui = +skew.toFixed(3);
  return { stats };
}

// ---------- сцена «eye» ----------
export function buildEye(root, spec, T) {
  const E = spec.eye, N = 48;
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root);
  const ovl = div("layer ovl", root);
  const panels = E.panels;
  const gap = 80, W = (1696 - gap * (panels.length - 1)) / panels.length, H = E.h ?? 560, top = E.top ?? 300;
  const stats = [];
  panels.forEach((P, pi) => {
    const x0 = 112 + pi * (W + gap);
    const n = P.n ?? 300, ch = { ...(E.channel ?? {}), ...(P.channel ?? {}) };
    const bits = randomBits(n + 4, P.seed ?? 11);
    const v = impaired(bits, ch, N, P);
    const lo = -.4, hi = 1.4;
    const c0 = trainedPhase(ch, N);
    const X = (u) => x0 + (u - c0 + 1) / 2 * W, Y = (s) => top + H * (1 - (s - lo) / (hi - lo));
    sv("rect", { x: x0, y: top, width: W, height: H, fill: "none", stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);
    for (const u of [c0 - .5, c0 + .5]) sv("line", { x1: X(u), y1: top, x2: X(u), y2: top + H, stroke: "var(--trace-dim)", "stroke-width": 2 }, svg);
    sv("line", { x1: x0, y1: Y(.5), x2: x0 + W, y2: Y(.5), stroke: "var(--trace)", "stroke-width": 2, "stroke-dasharray": "10 8" }, svg);
    const cp = sv("clipPath", { id: `eye${pi}` }, sv("defs", {}, svg));
    sv("rect", { x: x0, y: top, width: W, height: H }, cp);
    const g = sv("g", { "clip-path": `url(#eye${pi})` }, svg);
    const paths = [];
    for (let k = 2; k < n - 1; k++) {
      // окно [-0.5 .. 1.5] UI вокруг бита k
      const pts = [];
      for (let i = Math.round((k + c0 - 1) * N); i <= Math.round((k + c0 + 1) * N); i++) pts.push(`${X(i / N - k).toFixed(1)},${Y(v[i]).toFixed(1)}`);
      paths.push(sv("path", { d: "M" + pts.join(" L"), fill: "none", stroke: "var(--ink)", "stroke-width": 1.6, opacity: 0 }, g));
    }
    // раскрытие глаза: фазы чтения в [0, 2) UI; окно показа — ±1 UI вокруг лучшей фазы чистого канала
    const sc = eyeScan(v, bits, N, 2, n - 1), best = sc.best, eyeH = Math.max(0, best.h), eyeW = sc.width;
    stats.push({ panel: P.label, eye_height: +eyeH.toFixed(3), eye_width_ui: +eyeW.toFixed(3), best_phase_ui: +(best.ph / N).toFixed(3) });
    // подпись панели
    const lab = div("tlabel" + (P.accent ? " acc" : ""), ovl);
    lab.innerHTML = "<b></b><span></span>";
    lab.querySelector("b").textContent = P.label; lab.querySelector("span").textContent = P.sub ?? "";
    lab.style.transform = `translate(${x0}px, ${top - 96}px)`;
    // размерные линии: высота и ширина глаза
    const dimCol = P.accent ? "var(--accent)" : "var(--ink)";
    const dims = sv("g", { opacity: 0 }, svg);
    const res = div("tresult" + (P.accent ? " acc" : ""), ovl);
    if (eyeH > 0) {
      const xc = X(best.ph / N);
      sv("line", { x1: xc, y1: Y(best.min1), x2: xc, y2: Y(best.max0), stroke: dimCol, "stroke-width": 4 }, dims);
      for (const s of [best.min1, best.max0]) sv("path", { d: `M${xc - 12},${Y(s) + 12} L${xc + 12},${Y(s) - 12}`, stroke: dimCol, "stroke-width": 4 }, dims);
      const xa = X(sc.a / N), xb = X(sc.b / N);
      sv("line", { x1: xa, y1: Y(.5), x2: xb, y2: Y(.5), stroke: dimCol, "stroke-width": 4 }, dims);
      res.innerHTML = `<b>${Math.round(eyeH * 100)}%</b><span>высота · ширина ${eyeW.toFixed(2)} UI</span>`;
    } else {
      res.classList.add("bad");
      res.innerHTML = `<b>глаз закрыт</b><span>ошибки чтения неизбежны</span>`;
    }
    res.style.transform = `translate(${x0}px, ${top + H + 28}px)`;
    const fill = E.fill ?? { at: .6 + pi * .4, dur: 3 };
    T.at(fill.at, fill.dur, (p) => paths.forEach((e, i) => e.setAttribute("opacity", i < p * paths.length ? (P.alpha ?? .09) : 0)), "inOut");
    T.at(fill.at + fill.dur + .1, .5, (p) => { dims.setAttribute("opacity", p); res.style.opacity = p; }, "out");
    T.at(0, .4, (p) => (lab.style.opacity = p));
  });
  return { stats };
}
