// Сцена experts: сетка экспертов одного слоя MoE — маршрутизация токена, «горячие» эксперты,
// кэш видеокарты, смена темы, «кто под рукой». Всё, что видно, вычисляется из потока токенов,
// который строится по seed до первого кадра (D7, детерминизм seek(t)).
import { clamp01, ease } from "./geom.js";
import { rng } from "./timing.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, a, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); parent?.appendChild(e); return e; };
const div = (cls, parent, text, x, y) => { const d = document.createElement("div"); d.className = cls; if (text != null) d.textContent = text; parent.appendChild(d); if (x != null) d.style.transform = `translate(${x}px, ${y}px)`; return d; };
const two = (cls, parent, b, span, x, y) => { const d = div(cls, parent, null, x, y); d.innerHTML = "<b></b><span></span>"; d.querySelector("b").textContent = b; d.querySelector("span").textContent = span; return d; };
const show = (el, o) => (el.style.opacity = o);

/**
 * Популярность экспертов по темам. Тема 0 — случайная перестановка рангов (seed), вес ранга r — 1/(r+1)^skew.
 * Каждая следующая тема меняет местами долю `shift` рангов: часть горячих остаётся, часть уходит.
 */
function topicWeights(n, topics, skew, shift, rnd) {
  const rank = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rank[i], rank[j]] = [rank[j], rank[i]]; }
  const out = [];
  for (let k = 0; k < topics; k++) {
    if (k) {
      const m = Math.round(n * shift);
      for (let s = 0; s < m; s++) { const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n); [rank[a], rank[b]] = [rank[b], rank[a]]; }
    }
    out.push(Float64Array.from(rank, (r) => 1 / Math.pow(r + 1, skew)));
  }
  return out;
}

/** top-k без повторов пропорционально весам (Gumbel-top-k). */
function pick(w, k, rnd) {
  const key = Array.from(w, (x, i) => [Math.log(x) - Math.log(-Math.log(rnd() || 1e-12)), i]);
  key.sort((a, b) => b[0] - a[0]);
  return key.slice(0, k).map((e) => e[1]);
}

/** Самые горячие `m` клеток по вектору тепла → Set. */
const topSet = (h, m) => new Set(Array.from(h, (v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, m).map((e) => e[1]));

// experts: {rows, cols, cell, top, seed, top_k, shared, skew, shift, label, sub,
//   build: {at, dur}, topics: [{name, at}],
//   route: {at, tokens, every},                       — FIG.05: токен → маршрутизатор → top_k клеток + общий → Σ
//   heat:  {at, dur, tokens, warm, memory},           — поток токенов, яркость = частота вызовов (EMA)
//   cache: {at, share, every, fade, label, sub},      — обводка «на видеокарте» вокруг самых горячих
//   prior: {at, label, sub, miss, miss_sub}}          — «кто под рукой»: линия к нужной клетке ломается на соседнюю из кэша
export function buildExperts(root, spec, T) {
  const E = spec.experts;
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080 }, root), ovl = div("layer ovl", root);
  const rows = E.rows ?? 16, cols = E.cols ?? 32, n = rows * cols, cw = E.cell ?? 36;
  const W = cols * cw, H = rows * cw, top = E.top ?? 290;
  const rx = 112, rw = 110, x0 = E.x ?? rx + rw + 90, gx1 = x0 + W;
  const cy = top + H / 2, K = E.top_k ?? 10, rnd = rng(E.seed ?? 7);
  const topics = E.topics ?? [{ name: null, at: 0 }];
  const weights = topicWeights(n, topics.length, E.skew ?? 1.0, E.shift ?? .5, rnd);
  const cellXY = (i) => [x0 + (i % cols) * cw + cw / 2, top + Math.floor(i / cols) * cw + cw / 2];
  const topicAt = (t) => { let k = 0; topics.forEach((p, i) => { if (t >= (p.at ?? 0)) k = i; }); return k; };

  // ---- геометрия: маршрутизатор слева, сетка, справа общий эксперт и сумма ----
  const sx = gx1 + 80, sh = 76, sumX = sx + sh + 90;
  const router = sv("rect", { x: rx, y: cy - 90, width: rw, height: 180, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4, rx: 6 }, svg);
  const shared = E.shared === false ? null : sv("rect", { x: sx, y: cy - sh / 2, width: sh, height: sh, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4 }, svg);
  const sum = sv("circle", { cx: sumX, cy, r: 34, fill: "var(--bg)", stroke: "var(--ink)", "stroke-width": 4 }, svg);
  const sumT = sv("text", { x: sumX, y: cy + 13, "text-anchor": "middle", "font-family": "var(--sans)", "font-size": 38, "font-weight": 700, fill: "var(--ink)" }, svg);
  sumT.textContent = "Σ";
  sv("path", { d: `M${gx1 + 14},${cy} H${sx}` + (shared ? ` M${sx + sh},${cy} H${sumX - 34}` : ` M${sx},${cy} H${sumX - 34}`) + ` M${sumX + 34},${cy} H1808`, stroke: "var(--trace)", "stroke-width": 3, fill: "none" }, svg);
  sv("path", { d: `M1798,${cy - 9} L1810,${cy} L1798,${cy + 9}`, stroke: "var(--trace)", "stroke-width": 3, fill: "none" }, svg);
  div("tref", ovl, "маршрутизатор", rx, cy + 104);
  if (shared) div("tref", ovl, "общий", sx, cy - sh / 2 - 40);
  div("tref", ovl, "дальше →", sumX - 40, cy + 52);

  // ---- клетки: основа, тепло (ink с прозрачностью), обводка кэша, вспышка выбора ----
  const base = [], heatR = [], ring = [], hot = [];
  for (let i = 0; i < n; i++) {
    const x = x0 + (i % cols) * cw, y = top + Math.floor(i / cols) * cw;
    base.push(sv("rect", { x: x + 3, y: y + 3, width: cw - 6, height: cw - 6, fill: "var(--trace-dim)", opacity: 0 }, svg));
    heatR.push(sv("rect", { x: x + 3, y: y + 3, width: cw - 6, height: cw - 6, fill: "var(--ink)", opacity: 0 }, svg));
    hot.push(sv("rect", { x: x + 3, y: y + 3, width: cw - 6, height: cw - 6, fill: "var(--accent)", opacity: 0 }, svg));
  }
  const ringG = sv("g", {}, svg);
  for (let i = 0; i < n; i++) {
    const x = x0 + (i % cols) * cw, y = top + Math.floor(i / cols) * cw;
    ring.push(sv("rect", { x: x + 1.5, y: y + 1.5, width: cw - 3, height: cw - 3, fill: "none", stroke: "var(--accent)", "stroke-width": 3, opacity: 0 }, ringG));
  }
  const b = E.build ?? { at: .3, dur: 1.2 };
  const routerG = [router, ...(shared ? [shared] : []), sum];
  const labelX = x0, labelY = top + H + 30;
  const layerL = two("tlabel", ovl, E.label ?? `${n} экспертов`, E.sub ?? "один слой модели", labelX, labelY);

  const stats = { experts: n, top_k: K };

  // ---- поток токенов (heat): заранее, по seed ----
  const Hh = E.heat, C = E.cache;
  let heatAt = null, snap = null, Nt = 0, warm = 0, cacheSteps = null, hitStats = null;
  if (Hh) {
    Nt = Hh.tokens ?? 600; warm = Hh.warm ?? 0;
    const mem = Hh.memory ?? 120, decay = 1 - 1 / mem, dur = Hh.dur ?? 6, at0 = Hh.at ?? 1;
    const tokT = (k) => at0 + (k - warm) / Nt * dur;      // время токена k (warm — до начала сцены)
    const h = new Float64Array(n), picks = [];
    snap = warm ? [] : [Float32Array.from(h)];             // snap[k] — тепло после k токенов сцены
    for (let k = 0; k < warm + Nt; k++) {
      const ch = pick(weights[topicAt(tokT(k))], K, rnd);
      for (let i = 0; i < n; i++) h[i] *= decay;
      for (const i of ch) h[i] += 1;
      picks.push(ch);
      if (k >= warm - 1) snap.push(Float32Array.from(h));
    }
    heatAt = (t) => snap[Math.max(0, Math.min(Nt, Math.floor((t - at0) / dur * Nt) + 1))];
    // кэш: самые горячие share·n клеток, пересчёт каждые `every` токенов (после C.at, пока идёт поток)
    if (C) {
      const m = Math.round(n * (C.share ?? .16)), every = C.every ?? 40;
      cacheSteps = [];
      for (let k = 0; k <= Nt; k += every) cacheSteps.push({ t: tokT(warm + k), set: topSet(snap[k], m) });
      if (C.adapt === false) cacheSteps = [{ t: tokT(warm + Math.round(clamp01(((C.at ?? 0) - at0) / dur) * Nt)), set: topSet(heatAt(C.at ?? 0), m) }];
      // доля вызовов, попавших в кэш, по темам (в кадр не выводится — сверка с документацией)
      const hit = {}, all = {};
      for (let k = 0; k < Nt; k++) {
        const t = tokT(warm + k);
        if (t < (C.at ?? 0)) continue;
        const st = [...cacheSteps].reverse().find((s) => s.t <= t) ?? cacheSteps[0], tp = topics[topicAt(t)].name ?? "all";
        for (const i of picks[warm + k]) { all[tp] = (all[tp] ?? 0) + 1; hit[tp] = (hit[tp] ?? 0) + st.set.has(i); }
      }
      hitStats = Object.fromEntries(Object.keys(all).map((k) => [k, +(hit[k] / all[k]).toFixed(3)]));
      Object.assign(stats, { cache_cells: m, cache_share: +(m / n).toFixed(3), cache_hit: hitStats });
    }
  }
  const cacheOp = (i, t) => {
    if (!cacheSteps || t < C.at) return 0;
    const f = C.fade ?? .5;
    let j = 0; cacheSteps.forEach((s, k) => { if (s.t <= t) j = k; });
    const now = cacheSteps[j].set.has(i) ? 1 : 0;
    const prev = j ? (cacheSteps[j - 1].set.has(i) ? 1 : 0) : now;
    const p = clamp01((t - Math.max(cacheSteps[j].t, C.at)) / f);
    return (prev + (now - prev) * p) * clamp01((t - C.at) / .5);
  };

  // ---- маршрутизация отдельных токенов (route) ----
  const R = E.route, lines = [];
  let routes = [];
  if (R) {
    const every = R.every ?? 1.8;
    routes = [...Array(R.tokens ?? 3)].map((_, j) => ({ t0: (R.at ?? 1.5) + j * every, ch: pick(weights[topicAt((R.at ?? 1.5) + j * every)], K, rnd) }));
    for (let k = 0; k < K; k++) {
      const p = sv("path", { d: "", fill: "none", stroke: "var(--accent)", "stroke-width": 3, opacity: 0 }, svg);
      lines.push(p);
    }
    stats.route = routes.map((r) => r.ch);
  }
  const dot = sv("circle", { cx: 0, cy, r: 11, fill: "var(--accent)", opacity: 0 }, svg);
  if (R) fade0(T, (R.at ?? 1.5) + .8, two("tlabel acc", ovl, `${K} из ${n}`, shared ? "+ общий работает всегда" : "работают на этом токене", labelX + 640, labelY));

  // ---- «кто под рукой» (prior) ----
  const P = E.prior;
  let pr = null;
  if (P) {
    if (!cacheSteps) throw new Error("experts.prior: нужен cache (и heat) — без кэша нечего предпочитать");
    const st = [...cacheSteps].reverse().find((s) => s.t <= P.at) ?? cacheSteps.at(-1);
    const rc = (i) => [i % cols, Math.floor(i / cols)];
    const cands = [];
    for (let i = 0; i < n; i++) {
      if (st.set.has(i)) continue;
      const [c, r] = rc(i);
      let best = null, bd = 1e9;
      for (const j of st.set) { const [c2, r2] = rc(j); const d = Math.hypot(c - c2, r - r2); if (d < bd) { bd = d; best = j; } }
      const dr = best == null ? 0 : Math.abs(Math.floor(best / cols) - r);
      if (bd >= 1.4 && bd <= 2.3 && dr >= 1 && r >= 3 && r <= rows - 4 && c > cols * .35 && c < cols * .85) cands.push([i, best]);
    }
    const [miss, near] = cands[Math.floor(rnd() * cands.length)];
    const [ax, ay] = [rx + rw, cy], [mx, my] = cellXY(miss), [nx, ny] = cellXY(near);
    const kx = mx - (mx - ax) * .2, ky = my - (my - ay) * .2;        // точка излома — не доходя до нужной клетки
    const want = sv("path", { d: `M${ax},${ay} L${mx},${my}`, fill: "none", stroke: "var(--ink)", "stroke-width": 4, "stroke-dasharray": "0", opacity: 0 }, svg);
    const bend = sv("path", { d: `M${ax},${ay} L${kx},${ky} L${nx},${ny}`, fill: "none", stroke: "var(--accent)", "stroke-width": 5, "stroke-linejoin": "round", opacity: 0 }, svg);
    const missR = sv("rect", { x: mx - cw / 2 + 1, y: my - cw / 2 + 1, width: cw - 2, height: cw - 2, fill: "none", stroke: "var(--alert)", "stroke-width": 5, opacity: 0 }, svg);
    const missL = two("tcallout", ovl, P.miss ?? "нужный — не на карте", P.miss_sub ?? "его посчитал бы процессор", labelX + 640, labelY);
    const nearL = two("tlabel acc", ovl, P.label ?? "взят соседний", P.sub ?? "уже на видеокарте", labelX + 640 + 560, labelY);
    pr = { want, bend, missR, missL, nearL, wl: Math.hypot(mx - ax, my - ay), bl: Math.hypot(kx - ax, ky - ay) + Math.hypot(nx - kx, ny - ky) };
    want.setAttribute("stroke-dasharray", `${pr.wl} ${pr.wl}`); bend.setAttribute("stroke-dasharray", `${pr.bl} ${pr.bl}`);
    Object.assign(stats, { prior_miss: miss, prior_near: near });
  }

  // ---- сколько клеток кэша сменилось после смены темы (вычисляется) ----
  let churnL = null, churn = null;
  if (cacheSteps && topics.length > 1 && C.adapt !== false) {
    const t1 = topics[1].at, first = [...cacheSteps].reverse().find((s) => s.t <= t1) ?? cacheSteps[0];
    churn = (t) => { const st = [...cacheSteps].reverse().find((s) => s.t <= t) ?? cacheSteps[0]; let k = 0; for (const i of st.set) k += !first.set.has(i); return k; };
    churnL = two("tresult small acc", ovl, "0", "сменилось на карте", labelX + 1120, labelY + 6);
    stats.cache_churn = churn(1e9);
  }
  // ---- плашка темы ----
  const topicL = topics.some((p) => p.name) ? two("tlabel", ovl, "", "тема разговора", 1808 - 320, top - 92) : null;

  // ---- кадр ----
  T.at(0, 1e9, (_, t) => {
    const pb = clamp01((t - b.at) / b.dur);
    routerG.forEach((e) => e.setAttribute("opacity", pb));
    show(layerL, pb);
    const hv = heatAt ? (t >= (Hh.at ?? 1) || warm ? heatAt(t) : null) : null;
    // нормировка по 95-му перцентилю: верхние 5% — полная яркость, хвост — тусклый (по максимуму всё тонет в сером)
    const mx = hv ? Float32Array.from(hv).sort().at(-1 - Math.floor(n * .05)) : 0;
    const cur = routes.find((r) => t >= r.t0 && t < r.t0 + (R.every ?? 1.8));
    const curSet = cur ? new Set(cur.ch) : null;
    for (let i = 0; i < n; i++) {
      const c = i % cols, r = Math.floor(i / cols);
      base[i].setAttribute("opacity", clamp01((pb * (cols + rows + 4) - (c + r)) / 4));
      heatR[i].setAttribute("opacity", hv && mx > 0 ? .9 * Math.min(1, hv[i] / mx) : 0);
      ring[i].setAttribute("opacity", cacheOp(i, t));
      hot[i].setAttribute("opacity", curSet?.has(i) ? ease.out(clamp01((t - cur.t0 - .55) / .25)) * (1 - clamp01((t - cur.t0 - 1.35) / .3)) : 0);
    }
    // токен
    if (cur) {
      const u = t - cur.t0;
      const pin = ease.inOut(clamp01(u / .35)), pout = ease.inOut(clamp01((u - 1.2) / .45));
      dot.setAttribute("cx", u < 1.2 ? 60 + (rx + rw / 2 - 60) * pin : sumX + (1800 - sumX) * pout);
      dot.setAttribute("opacity", u < .4 || (u > 1.2 && u < 1.65) ? 1 : 0);
      router.setAttribute("stroke", u > .3 && u < 1.0 ? "var(--accent)" : "var(--ink)");
      shared?.setAttribute("fill", u > .55 && u < 1.35 ? "var(--accent)" : "var(--bg)");
      sum.setAttribute("stroke", u > 1.0 && u < 1.4 ? "var(--accent)" : "var(--ink)");
      const pl = ease.out(clamp01((u - .3) / .35)), fl = 1 - clamp01((u - 1.0) / .3);
      cur.ch.forEach((i, k) => {
        const [x, y] = cellXY(i), L = Math.hypot(x - rx - rw, y - cy);
        lines[k].setAttribute("d", `M${rx + rw},${cy} L${x},${y}`);
        lines[k].setAttribute("stroke-dasharray", `${L} ${L}`);
        lines[k].setAttribute("stroke-dashoffset", L * (1 - pl));
        lines[k].setAttribute("opacity", pl > 0 ? fl : 0);
      });
    } else {
      dot.setAttribute("opacity", 0); lines.forEach((l) => l.setAttribute("opacity", 0));
      router.setAttribute("stroke", "var(--ink)"); shared?.setAttribute("fill", "var(--bg)"); sum.setAttribute("stroke", "var(--ink)");
    }
    // тема
    if (topicL) {
      const k = topicAt(t), p = topics[k];
      topicL.querySelector("b").textContent = p.name ?? "";
      show(topicL, clamp01((t - (topics[0].at ?? 0)) / .4) * (k && t - p.at < .3 ? clamp01((t - p.at) / .3) : 1));
      topicL.classList.toggle("acc", k > 0 && t - p.at < 2.5);
    }
    if (churnL) { churnL.querySelector("b").textContent = churn(t); show(churnL, clamp01((t - topics[1].at) / .4)); }
    // «кто под рукой»
    if (pr) {
      const pw = ease.out(clamp01((t - P.at) / .6)), pk = clamp01((t - P.at - 1.2) / .3), pbd = ease.inOut(clamp01((t - P.at - 1.6) / .7));
      pr.want.setAttribute("opacity", pw > 0 ? 1 - .7 * pk : 0);
      pr.want.setAttribute("stroke-dashoffset", pr.wl * (1 - pw));
      pr.want.setAttribute("stroke", pk > 0 ? "var(--trace)" : "var(--ink)");
      pr.missR.setAttribute("opacity", pk);
      show(pr.missL, pk);
      pr.bend.setAttribute("opacity", pbd > 0 ? 1 : 0);
      pr.bend.setAttribute("stroke-dashoffset", pr.bl * (1 - pbd));
      show(pr.nearL, clamp01((t - P.at - 2.3) / .4));
    }
  }, "linear", 1);

  if (C) {
    const cl = two("tlabel acc", ovl, C.label ?? "на видеокарте", C.sub ?? `${Math.round((C.share ?? .16) * 100)}% самых горячих`, labelX + 640, labelY);
    T.at(0, 1e9, (_, t) => show(cl, P && t >= P.at ? 0 : clamp01((t - C.at) / .5)), "linear", 2);
  }
  return { stats };
}

function fade0(T, at, el) { T.at(0, 1e9, (_, t) => (el.style.opacity = clamp01((t - at) / .4)), "linear", 1); }
