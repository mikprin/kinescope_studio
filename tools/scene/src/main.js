// KS scene runtime: spec → модель (рецепт или граф+ELK) → скин → детерминированный таймлайн.
import { initColors } from "./parts.js";
import { buildBoard } from "./board.js";
import { buildFlat } from "./flat.js";
import { layoutGraph } from "./layout.js";
import { dimm } from "./recipes/dimm.js";
import { link } from "./recipes/link.js";
import { makeScope } from "./spice.js";
import { buildLanes, buildEye } from "./timing.js";
import { buildLine, buildCompare } from "./spice.js";
import { clamp01, ease, resample, overlap, rectPoly } from "./geom.js";

const RECIPES = { dimm, link };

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
    items.push({ kind: "callout", d, L, ps, path, ring, appear: () => Math.max(...ps.map((p) => p.appear ?? 0)) });
  }
  for (const t of model.traces) if (t.label) {
    const d = el("div", "lbl edge", ovl, t.label);
    items.push({ kind: "edge", d, t, appear: () => Math.max(byId[t.from]?.appear ?? 0, byId[t.to]?.appear ?? 0) + .3 });
  }

  const bands = { top: spec.bands?.top ?? (spec.title ? 236 : 96), bottom: spec.bands?.bottom ?? 1080 - 84 };
  T.at(0, 1e9, (_, t) => {
    const place = { top: [], bottom: [] };
    for (const it of items) {
      const a = it.appear(), q = ease.out(clamp01((t - a) / .35));
      it.d.style.opacity = q;
      it.vis = q > 0;
      const w = it.d.offsetWidth, h = it.d.offsetHeight;
      if (it.kind === "inside") {
        const [x, y] = skin.topCenter(it.p);
        it.d.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px)`;
      } else if (it.kind === "edge") {
        const hulls = model.parts.map(skin.screenHull);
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
        const boxes = it.ps.map(skin.screenBox);
        it.ax = (Math.min(...boxes.map((b) => b[0])) + Math.max(...boxes.map((b) => b[2]))) / 2;
        it.ay = (Math.min(...boxes.map((b) => b[1])) + Math.max(...boxes.map((b) => b[3]))) / 2;
        it.w = w; it.h = h;
        place[it.L.side ?? "top"].push(it);
        it.path.style.opacity = q; it.ring.style.opacity = q;
      }
    }
    // разнести выноски по горизонтали внутри полосы
    for (const [side, list] of Object.entries(place)) {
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
        it.d.style.transform = `translate(${it.x}px, ${y}px)`;
        const lx = Math.min(Math.max(it.ax, it.x + 16), it.x + it.w - 16), ly = side === "top" ? y + it.h + 10 : y - 10;
        const dx = it.ax - lx, sg = Math.sign(it.ay - ly);
        const ky = it.ay - sg * Math.abs(dx);   // излом 45° перед целью
        const midY = sg * (ky - ly) > 0 ? ky : ly;
        it.path.setAttribute("d", `M${lx},${ly} L${lx},${midY} L${it.ax},${midY + sg * Math.abs(dx)} L${it.ax},${it.ay}`);
        it.ring.setAttribute("cx", it.ax); it.ring.setAttribute("cy", it.ay);
      }
    }
  }, "linear", 1);

  return {
    lint() {
      const out = [];
      const vis = items.filter((i) => i.vis);
      const title = root.querySelector(".scene-title");
      if (title) vis.push({ kind: "title", d: title });
      out.push(...(model.warnings ?? []));
      const R = (i) => i.d.getBoundingClientRect();
      for (let a = 0; a < vis.length; a++) for (let b = a + 1; b < vis.length; b++) {
        const A = R(vis[a]), B = R(vis[b]);
        if (A.left < B.right && B.left < A.right && A.top < B.bottom && B.top < A.bottom) out.push({ rule: "label-overlap", a: vis[a].d.textContent, b: vis[b].d.textContent });
      }
      for (const i of vis) {
        const A = R(i);
        if (A.left < 40 || A.right > 1880 || A.top < 30 || A.bottom > 1050) out.push({ rule: "label-offframe", label: i.d.textContent });
        if (i.kind === "inside") {
          const b = skin.screenBox(i.p);
          if (A.width > b[2] - b[0] - 6 || A.height > b[3] - b[1] - 6) out.push({ rule: "label-wider-than-part", label: i.d.textContent, part: i.p.id, label_w: Math.round(A.width), part_w: Math.round(b[2] - b[0]) });
        }
        if (i.kind === "edge") for (const p of model.parts) {
          if (overlap(rectPoly(A.left, A.top, A.right, A.bottom), skin.screenHull(p))) { out.push({ rule: "edge-label-over-part", label: i.d.textContent, part: p.id }); break; }
        }
      }
      return out;
    },
  };
}

const KS = {
  duration: 4,
  async load(spec) {
    await document.fonts.load('600 40px "KS Mono"');
    await document.fonts.load('700 40px "KS Sans"');
    initColors();
    const stage = document.getElementById("stage");
    stage.innerHTML = "";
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
    if (spec.timing || spec.eye || (spec.spice && !spec.recipe && !spec.graph)) {
      if (spec.spice && !spec.__sim) throw new Error("spice: нет данных симуляции — запускайте через render.py");
      const r = spec.spice ? (spec.scene === "compare" ? buildCompare(stage, spec, T) : buildLine(stage, spec, T))
        : spec.timing ? buildLanes(stage, spec, T) : buildEye(stage, spec, T);
      this._skin = { render: () => {} };
      this._labels = { lint: () => [] };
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
  seek(t) { this._T.seek(t); this._skin.render(); },
  lint() { return this._labels.lint(); },
  inspect() {
    if (!this._model) return { stats: this._stats };
    return { board: this._model.board, parts: this._model.parts.map((p) => ({ id: p.id, mm: [p.x, p.y, p.w, p.h].map((v) => +v.toFixed(2)), px: this._skin.screenBox(p).map(Math.round) })) };
  },
};
window.KS = KS;
