// KS scene runtime: spec → модель (рецепт или граф+ELK) → скин → детерминированный таймлайн.
import { initColors } from "./parts.js";
import { buildBoard } from "./board.js";
import { buildFlat } from "./flat.js";
import { layoutGraph } from "./layout.js";
import { dimm } from "./recipes/dimm.js";
import { link } from "./recipes/link.js";
import { flyby } from "./recipes/flyby.js";
import { buildShmoo, buildEcc, buildArray } from "./memory.js";
import { buildExperts } from "./experts.js";
import { buildAnalog } from "./analog.js";
import { buildModel } from "./model.js";
import { makeScope } from "./spice.js";
import { buildLanes, buildEye } from "./timing.js";
import { buildLine, buildCompare } from "./spice.js";
import { clamp01, ease, resample, overlap, rectPoly, coverage, segX, segRect, segPoly } from "./geom.js";

const RECIPES = { dimm, link, flyby };
const DATA_SCENES = { shmoo: buildShmoo, ecc: buildEcc, array: buildArray, experts: buildExperts };

function timeline() {
  const tracks = [];
  return {
    tracks,
    at(t0, d, fn, e = "out", prio = 0) { tracks.push({ t0, d, fn, e: ease[e] ?? ease.out, prio }); },
    seek(t) {
      for (const k of [...tracks].sort((a, b) => a.prio - b.prio)) k.fn(k.e(clamp01((t - k.t0) / k.d)), t);
    },
  };
}

function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** Подписи: внутри корпуса, выноски сверху/снизу кадра, подписи шин. */
function buildLabels(root, model, spec, skin, T) {
  const ovl = el("div", "layer ovl", root);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "layer"); svg.setAttribute("width", 1920); svg.setAttribute("height", 1080);
  ovl.appendChild(svg);
  const items = [];
  const byId = Object.fromEntries(model.parts.map((p) => [p.id, p]));
  const targets = (t) => model.parts.filter((p) => [].concat(t).some((k) => k === p.id || k === p.group));

  for (const p of model.parts) if (p.label) {
    const d = el("div", "lbl inside" + (p.accent ? " acc" : ""), ovl);
    el("b", "", d, p.label);
    if (p.sub) el("span", "", d, p.sub);
    items.push({ kind: "inside", d, p, appear: () => p.appear });
  }
  for (const L of spec.labels ?? []) {
    const ps = targets(L.target);
    if (!ps.length) throw new Error(`labels: цель «${L.target}» не найдена`);
    const d = el("div", "lbl callout" + (L.accent ? " acc" : ""), ovl);
    el("b", "", d, L.text);
    if (L.sub) el("span", "", d, L.sub);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", "leader" + (L.accent ? " acc" : ""));
    svg.appendChild(path);
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("class", "leader-pad" + (L.accent ? " acc" : "")); ring.setAttribute("r", 8);
    svg.appendChild(ring);
    items.push({ kind: "callout", d, L, ps, path, ring, appear: () => L.at ?? Math.max(...ps.map((p) => p.appear ?? 0)) });
  }
  for (const t of model.traces) if (t.label) {
    const d = el("div", "lbl edge", ovl, t.label);
    items.push({ kind: "edge", d, t, appear: () => Math.max(byId[t.from]?.appear ?? 0, byId[t.to]?.appear ?? 0) + .3 });
  }

  const bands = { top: spec.bands?.top ?? (spec.title ? 236 : 96), bottom: spec.bands?.bottom ?? 1080 - 84 };
  const shown = (p, t) => t >= (p.appear ?? 0) - .3;
  // препятствия кадра: плата + появившиеся корпуса (экранные оболочки)
  const obstacles = (t, hulls) => {
    const out = model.parts.flatMap((p, i) => (shown(p, t) ? [hulls[i]] : []));
    const bh = skin.boardHull?.();
    if (bh) out.push(bh);
    return out;
  };
  // корпус-якорь выноски: для группы — ближайший к её центру, в ряду со стороны выноски
  const anchorPart = (it, side) => {
    if (it.ps.length === 1) return it.ps[0];
    const bx = it.ps.map(skin.screenBox), cx = (Math.min(...bx.map((b) => b[0])) + Math.max(...bx.map((b) => b[2]))) / 2;
    let best = 0, bs = Infinity;
    bx.forEach((b, i) => {
      const s = Math.abs((b[0] + b[2]) / 2 - cx) + (side === "top" ? b[1] : -b[3]) * .25;
      if (s < bs) { bs = s; best = i; }
    });
    return it.ps[best];
  };
  let tNow = 0, perfMax = 0, calls = 0;
  const callouts = items.filter((i) => i.kind === "callout");
  // Якорь выбирается один раз, по спеке: корпус группы и точка на краю крышки, откуда линия до полосы
  // не пересекает чужие корпуса ни в базовом кадре, ни в конце наездов. Дальше якорь только проецируется,
  // поэтому он непрерывен по t и не зависит от порядка кадров.
  const US = [0, -.25, .25, -.5, .5, -.75, .75, -1, 1];
  const atCams = skin.atCams ?? ((fn) => [fn()]);
  for (const it of callouts) {
    it.side = it.L.side ?? "top";
    it.part = atCams(() => anchorPart(it, it.side))[0];
    const own = new Set(it.ps.map((p) => p.id));
    const foreign = model.parts.filter((p) => !own.has(p.id));
    const h = it.d.offsetHeight;
    const scores = atCams(() => {
      const hulls = foreign.map(skin.screenHull);
      const bandY = it.side === "top" ? bands.top + h + 10 : bands.bottom - h - 10;
      return US.map((u) => {
        const [ax, ay] = skin.anchor(it.part, it.side, u);
        return hulls.filter((H) => segPoly([ax, ay], [ax, bandY], H)).length;
      });
    });
    const cost = US.map((u, k) => scores.reduce((s, sc) => s + sc[k], 0) * 1000 + Math.abs(u));
    it.u = US[cost.indexOf(Math.min(...cost))];
  }
  T.at(0, 1e9, (_, t) => {
    const t0 = performance.now();
    tNow = t;
    const hulls = model.parts.map(skin.screenHull);
    const obs = obstacles(t, hulls);
    const place = { top: [], bottom: [] };
    for (const it of items) {
      const a = it.appear(), until = it.L?.until;
      const q = ease.out(clamp01((t - a) / .35)) * (until == null ? 1 : 1 - clamp01((t - until) / .35));
      it.d.style.opacity = q;
      it.vis = q > 0;
      const w = it.w ??= it.d.offsetWidth, h = it.h ??= it.d.offsetHeight;
      if (it.kind === "inside") {
        const [x, y] = skin.topCenter(it.p);
        it.d.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px)`;
      } else if (it.kind === "edge") {
        let best = null, bs = -1;
        for (const [px, py] of resample(it.t.pts, 1)) {
          const [x, y] = skin.project(px, py);
          const r = rectPoly(x - w / 2, y - h / 2, x + w / 2, y + h / 2);
          // свободное место: сколько пикселей зазора до ближайшего корпуса (грубо, шагами)
          let g = 0;
          while (g < 40 && !hulls.some((H) => overlap(r, H, g))) g += 4;
          if (g > bs) { bs = g; best = [x, y]; }
        }
        const [x, y] = best;
        it.d.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px)`;
      } else {
        const side = it.side;
        [it.ax, it.ay, it.r] = skin.anchor(it.part, side, it.u);
        place[side].push(it);
        it.q = q;
      }
    }
    // разнести выноски по горизонтали внутри полосы; порядок подписей = порядок якорей → линии не перехлёстываются
    for (const [side, list] of Object.entries(place)) {
      // спрятанные выноски не занимают места в полосе
      for (const it of list.filter((i) => !i.vis)) { it.path.style.opacity = 0; it.ring.style.opacity = 0; }
      list.splice(0, list.length, ...list.filter((i) => i.vis));
      list.sort((a, b) => a.ax - b.ax);
      let right = 112;
      for (const it of list) { it.x = Math.max(it.ax - it.w / 2, right); right = it.x + it.w + 36; }
      let over = right - 36 - (1920 - 112);
      for (let i = list.length - 1; i >= 0 && over > 0; i--) {
        const it = list[i], lim = i ? list[i - 1].x + list[i - 1].w + 36 : 112;
        const sh = Math.min(over, it.x - lim); it.x -= sh; over -= sh;
        for (let j = i + 1; j < list.length; j++) list[j].x = Math.max(list[j].x, list[j - 1].x + list[j - 1].w + 36);
      }
      for (const it of list) {
        const y = side === "top" ? bands.top : bands.bottom - it.h;
        it.y = y;
        it.d.style.transform = `translate(${it.x}px, ${y}px)`;
        // подложка: непрерывная функция доли текста, лежащей на геометрии (без памяти о прошлых кадрах)
        it.cover = coverage([it.x, y, it.x + it.w, y + it.h], obs);
        it.plate = clamp01(it.cover / .02);
        const bg = it.plate > 0 ? `color-mix(in srgb, var(--bg) ${(it.plate * 100).toFixed(1)}%, transparent)` : "";
        it.d.style.background = bg; it.d.style.outlineColor = bg || "transparent";
        const lx = Math.min(Math.max(it.ax, it.x + 16), it.x + it.w - 16), ly = side === "top" ? y + it.h + 10 : y - 10;
        const dx = it.ax - lx, sg = Math.sign(it.ay - ly) || 1;
        const ay = it.ay - sg * it.r;                                  // линия заканчивается на кольце
        const ky = ay - sg * Math.abs(dx);   // излом 45° перед целью
        const midY = sg * (ky - ly) > 0 ? ky : ly;
        it.seg = [[lx, ly], [lx, midY], [it.ax, midY + sg * Math.abs(dx)], [it.ax, ay]];
        it.path.setAttribute("d", "M" + it.seg.map((p) => p.join(",")).join(" L"));
        it.ring.setAttribute("cx", it.ax); it.ring.setAttribute("cy", it.ay); it.ring.setAttribute("r", it.r);
        it.path.style.opacity = it.q; it.ring.style.opacity = it.q;
      }
    }
    if (calls++) perfMax = Math.max(perfMax, performance.now() - t0);   // первый кадр — замер ширин подписей (reflow), не раскладка
  }, "linear", 1);

  return {
    perf: () => +perfMax.toFixed(2),
    lint() {
      const out = [...(model.warnings ?? []), ...textLint(root)];
      const vis = items.filter((i) => i.vis);
      const R = (i) => i.d.getBoundingClientRect();
      for (const i of vis) {
        const A = R(i);
        if (i.kind === "inside") {
          const b = skin.screenBox(i.p);
          if (A.width > b[2] - b[0] - 6 || A.height > b[3] - b[1] - 6) out.push({ rule: "label-wider-than-part", label: i.d.textContent, part: i.p.id, label_w: Math.round(A.width), part_w: Math.round(b[2] - b[0]) });
        }
        if (i.kind === "edge") for (const p of model.parts) {
          if (overlap(rectPoly(A.left, A.top, A.right, A.bottom), skin.screenHull(p))) { out.push({ rule: "edge-label-over-part", label: i.d.textContent, part: p.id }); break; }
        }
      }
      // выноски: геометрия, перехлёст линий, кольцо на маркировке
      const vc = callouts.filter((i) => i.vis);
      const zoomed = (skin.zoom?.() ?? 1) > 1.05;
      const others = [...vis.filter((i) => i.kind !== "callout"), ...vc].map((i) => ({ i, r: (({ left, top, right, bottom }) => [left, top, right, bottom])(R(i)) }));
      const title = root.querySelector(".scene-title");
      if (title) { const r = title.getBoundingClientRect(); others.push({ i: { d: title }, r: [r.left, r.top, r.right, r.bottom] }); }
      for (const c of vc) {
        if (c.cover > .005 && !(zoomed && c.plate >= 1)) out.push({ rule: "callout-over-geometry", label: c.d.textContent, cover: +c.cover.toFixed(3), zoom: +(skin.zoom?.() ?? 1).toFixed(2), hint: "подпись на плате/корпусах при базовой камере: сдвиньте frame или bands, смените side" });
        const segs = c.seg.slice(1).map((p, k) => [c.seg[k], p]);
        for (const d of vc) if (d !== c && vc.indexOf(d) > vc.indexOf(c)) {
          const hit = segs.some(([a, b]) => d.seg.slice(1).some((p, k) => segX(a, b, d.seg[k], p)));
          if (hit) out.push({ rule: "leader-crossing", a: c.d.textContent, b: d.d.textContent });
        }
        for (const o of others) if (o.i !== c && segs.some(([a, b]) => segRect(a, b, o.r))) out.push({ rule: "leader-crossing", a: c.d.textContent, b: o.i.d.textContent, what: "label" });
        const own = new Set(c.ps.map((p) => p.id));
        for (const p of model.parts) if (!own.has(p.id) && shown(p, tNow)) {
          const H = skin.screenHull(p);
          if (segs.some(([a, b]) => segPoly(a, b, H))) { out.push({ rule: "leader-over-part", label: c.d.textContent, part: p.id }); break; }
        }
        const ring = rectPoly(c.ax - c.r, c.ay - c.r, c.ax + c.r, c.ay + c.r);
        for (const p of model.parts) {
          const M = shown(p, tNow) && skin.markHull?.(p);
          if (M && overlap(ring, M)) { out.push({ rule: "anchor-on-marking", label: c.d.textContent, part: p.id }); break; }
        }
      }
      return out;
    },
  };
}

/**
 * Общая проверка текста для любой сцены: все видимые текстовые узлы в #stage
 * (подписи, заголовок, оси и цифры timing/spice, осциллограф). Рамки — по Range, т. е. по самим строкам.
 */
const OWNER = ".lbl,.tlabel,.tcallout,.tresult,.scene-title,.tref,.tbit,.tclock";
function textLint(root, W = 1920, H = 1080) {
  const op = new Map();
  const eff = (e) => {
    if (!e || e === root) return 1;
    if (op.has(e)) return op.get(e);
    const cs = getComputedStyle(e);
    const v = cs.display === "none" || cs.visibility === "hidden" ? 0 : parseFloat(cs.opacity) * eff(e.parentElement);
    op.set(e, v); return v;
  };
  const items = [], rg = document.createRange();
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode()); ) {
    const txt = n.textContent.trim(), e = n.parentElement;
    if (!txt || eff(e) < .05) continue;
    rg.selectNodeContents(n);
    const r = rg.getBoundingClientRect();
    if (r.width < 1) continue;
    // строка Range = ascent+descent шрифта; глифы занимают середину — срезаем по 15% сверху и снизу
    const k = r.height * .15;
    items.push({ txt, e, owner: e.closest(OWNER) ?? e, r: [r.left, r.top + k, r.right, r.bottom - k] });
  }
  const out = [], seen = new Set();
  const push = (o) => { const k = JSON.stringify(o); if (!seen.has(k)) { seen.add(k); out.push(o); } };
  for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
    const A = items[a].r, B = items[b].r;
    if (Math.min(A[2], B[2]) - Math.max(A[0], B[0]) > .5 && Math.min(A[3], B[3]) - Math.max(A[1], B[1]) > .5)
      push({ rule: "text-overlap", a: items[a].owner.textContent.trim(), b: items[b].owner.textContent.trim() });
  }
  for (const i of items) {
    const A = i.r;
    if (A[0] < 40 || A[2] > W - 40 || A[1] < 30 || A[3] > H - 30) push({ rule: "label-offframe", label: i.owner.textContent.trim() });
    const pn = i.e.closest("[data-panel]");
    if (pn) {
      const P = pn.dataset.panel.split(",").map(Number);
      if (A[0] < P[0] || A[1] < P[1] || A[2] > P[2] || A[3] > P[3]) push({ rule: "text-outside-panel", label: i.owner.textContent.trim(), panel: pn.dataset.name ?? "panel" });
    }
  }
  return out;
}

const KS = {
  duration: 4,
  async load(spec) {
    await document.fonts.load('600 40px "KS Mono"');
    await document.fonts.load('700 40px "KS Sans"');
    initColors();
    const stage = document.getElementById("stage");
    stage.innerHTML = "";
    // размер кадра: по умолчанию 1920×1080; `size: [w, h]` — например, панель шорта 1080×960
    [this.W, this.H] = spec.size ?? [1920, 1080];
    for (const e of [document.documentElement, document.body, stage]) { e.style.width = this.W + "px"; e.style.height = this.H + "px"; }
    stage.dataset.bg = spec.bg ?? "plate";
    const T = timeline();
    if (spec.title) {
      const h = el("div", "scene-title", stage);
      if (spec.ref) el("div", "ref", h, spec.ref);
      el("h1", "", h, spec.title);
      T.at(.1, .5, (p) => { h.style.opacity = p; h.style.clipPath = `inset(0 ${100 - p * 100}% 0 0)`; }, "out");
    }
    this.duration = spec.duration ?? 4;
    this._T = T;
    if (spec.analog) {
      if (!spec.__sim) throw new Error("analog: нет данных симуляции — запускайте через render.py");
      const r = buildAnalog(stage, spec, T, this.W, this.H);
      this._skin = { render: () => {} };
      this._labels = { lint: () => textLint(stage, this.W, this.H), perf: () => 0 };
      this._model = null; this._stats = r.stats;
      return { duration: this.duration, parts: 0, traces: 0, stats: r.stats };
    }
    if (spec.model) {
      const r = await buildModel(stage, spec, T, this.W, this.H);
      this._skin = r;
      this._labels = { lint: () => textLint(stage, this.W, this.H), perf: () => 0 };
      this._model = null; this._stats = r.stats;
      return { duration: this.duration, parts: r.nodes.length, traces: 0, stats: r.stats };
    }
    if (spec.timing || spec.eye || (spec.spice && !spec.recipe && !spec.graph)) {
      if (spec.spice && !spec.__sim) throw new Error("spice: нет данных симуляции — запускайте через render.py");
      const r = spec.spice ? (spec.scene === "compare" ? buildCompare(stage, spec, T) : buildLine(stage, spec, T))
        : spec.timing ? buildLanes(stage, spec, T) : buildEye(stage, spec, T);
      this._skin = { render: () => {} };
      this._labels = { lint: () => textLint(stage), perf: () => 0 };
      this._model = null; this._stats = r.stats;
      return { duration: this.duration, parts: 0, traces: 0, stats: r.stats };
    }
    const kind = Object.keys(DATA_SCENES).find((k) => spec[k]);
    if (kind) {
      const r = DATA_SCENES[kind](stage, spec, T);
      this._skin = { render: () => {} };
      this._labels = { lint: () => textLint(stage), perf: () => 0 };
      this._model = null; this._stats = r.stats;
      return { duration: this.duration, parts: 0, traces: 0, stats: r.stats };
    }
    let model;
    if (spec.recipe) model = RECIPES[spec.recipe](spec.params ?? {});
    else if (spec.graph) model = await layoutGraph(spec.graph);
    else throw new Error("нужен recipe или graph");
    const skin = (spec.skin ?? "board") === "flat" ? buildFlat(stage, model, spec, T) : buildBoard(stage, model, spec, T);
    const labels = buildLabels(stage, model, spec, skin, T);
    if (skin.signal && spec.signal.scope !== false) makeScope(stage, T, skin.signal.meta, spec.signal.scope ?? {});
    this._skin = skin; this._labels = labels; this._model = model;
    return { duration: this.duration, parts: model.parts.length, traces: model.traces.length };
  },
  seek(t) { this._t = t; this._T.seek(t); this._skin.render(); },
  lint() { return this._labels.lint().map((e) => ({ ...e, t: +(this._t ?? 0).toFixed(3) })); },
  perf() { return this._labels.perf?.() ?? 0; },
  inspect() {
    if (!this._model) return { stats: this._stats };
    return { board: this._model.board, parts: this._model.parts.map((p) => ({ id: p.id, mm: [p.x, p.y, p.w, p.h].map((v) => +v.toFixed(2)), px: this._skin.screenBox(p).map(Math.round) })) };
  },
};
window.KS = KS;
