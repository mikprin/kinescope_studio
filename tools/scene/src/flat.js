// Скин «flat»: вид сверху в SVG. Та же модель, что у board.
import { chamfer, offset, length, ringBetween } from "./geom.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};

export function buildFlat(root, model, spec, T) {
  const b = model.board;
  const frame = spec.frame ?? [112, 200, 1696, 700];
  const s = Math.min(frame[2] / b.w, frame[3] / b.h);
  const ox = frame[0] + (frame[2] - b.w * s) / 2, oy = frame[1] + (frame[3] - b.h * s) / 2;
  const P = (x, y) => [ox + x * s, oy + y * s];
  const svg = sv("svg", { class: "layer", width: 1920, height: 1080, viewBox: "0 0 1920 1080" }, root);
  const build = spec.build ?? { at: .2, dur: 2.6 };

  if (b.form !== "plain") {
    const [x, y] = P(0, 0);
    const r = sv("rect", { x, y, width: b.w * s, height: b.h * s, rx: 10, fill: "var(--bg-deep)", stroke: "var(--trace)", "stroke-width": 3 }, svg);
    T.at(0, .35, (p) => r.setAttribute("opacity", p));
  }
  const groups = [...new Set(model.traces.map((t) => t.group))];
  for (const t of model.traces) {
    const lanes = t.lanes ?? 1;
    for (let k = 0; k < lanes; k++) {
      const pts = chamfer(lanes > 1 ? offset(t.pts, (k - (lanes - 1) / 2) * (t.gap ?? .9)) : t.pts, 1.4).map(([x, y]) => P(x, y));
      const cls = t.kind === "main" ? "var(--ink-2)" : t.kind === "accent" ? "var(--accent)" : "var(--trace)";
      const path = sv("path", { d: "M" + pts.map((p) => p.join(",")).join(" L"), fill: "none", stroke: cls, "stroke-width": Math.max(3, (t.kind === "main" ? .42 : .32) * s), "stroke-linejoin": "round" }, svg);
      const L = length(pts);
      path.style.strokeDasharray = `${L} ${L}`;
      const ends = [pts[0], pts[pts.length - 1]].map(([x, y]) => sv("circle", { cx: x, cy: y, r: 7, fill: "var(--bg)", stroke: cls, "stroke-width": 3 }, svg));
      const gi = groups.indexOf(t.group) / Math.max(1, groups.length);
      T.at(build.at + .25 + gi * build.dur * .25, build.dur * .35, (p) => {
        path.style.strokeDashoffset = L * (1 - p);
        ends[0].style.opacity = p > 0 ? 1 : 0; ends[1].style.opacity = p >= 1 ? 1 : 0;
      }, "linear");
    }
  }
  const parts = [...model.parts].sort((a, c) => a.x - c.x);
  parts.forEach((p, i) => {
    const [x, y] = P(p.x - p.w / 2, p.y - p.h / 2);
    const g = sv("g", {}, svg);
    const col = p.accent ? "var(--accent)" : "var(--ink)";
    if (p.pkg === "passive") sv("rect", { x, y, width: p.w * s, height: p.h * s, fill: "var(--trace)" }, g);
    else {
      // ножки по сторонам — мотив логотипа
      const n = Math.max(2, Math.min(9, Math.round(p.w * s / 34)));
      for (let k = 0; k < n; k++) for (const yy of [y - 12, y + p.h * s]) {
        const xx = x + (k + .5) * p.w * s / n;
        if (p.pkg !== "dfn") sv("line", { x1: xx, y1: yy, x2: xx, y2: yy + 12, stroke: "var(--trace)", "stroke-width": 3 }, g);
      }
      sv("rect", { x, y, width: p.w * s, height: p.h * s, rx: 6, fill: "var(--bg)", stroke: col, "stroke-width": p.accent ? 5 : 4 }, g);
      if (p.mark && !p.label) {
        const fs = Math.min(p.h * s * .45, p.w * s / Math.max(2.2, p.mark.length * .7));
        if (fs >= 14) sv("text", { x: x + p.w * s / 2, y: y + p.h * s / 2 + fs * .35, "text-anchor": "middle", "font-family": "var(--mono)", "font-weight": 600, "font-size": fs, fill: p.accent ? "var(--accent)" : "var(--ink-2)" }, g).textContent = p.mark;
      }
    }
    const t0 = build.at + build.dur * (.3 + .55 * i / parts.length);
    p.appear = t0 + .25;
    T.at(t0, .25, (q) => g.setAttribute("opacity", q), "out");
  });
  const project = (x, y) => P(x, y);
  const screenBox = (p) => { const [x0, y0] = P(p.x - p.w / 2, p.y - p.h / 2); return [x0, y0, x0 + p.w * s, y0 + p.h * s]; };
  const screenHull = (p) => { const [a, b, c, d] = screenBox(p); return [[a, b], [c, b], [c, d], [a, d]]; };
  const rectH = ([a, b, c, d]) => [[a, b], [c, b], [c, d], [a, d]];
  const boardHull = () => (b.form === "plain" ? null : rectH([...P(0, 0), ...P(b.w, b.h)]));
  // маркировка — как в цикле выше: SVG-текст по центру корпуса, если он поместился
  const markPx = (p) => {
    if (!p.mark || p.label || p.pkg === "passive") return null;
    const fs = Math.min(p.h * s * .45, p.w * s / Math.max(2.2, p.mark.length * .7));
    if (fs < 14) return null;
    const [cx, cy] = P(p.x, p.y), hw = p.mark.length * .62 * fs / 2 + 4;
    return [cx - hw, cy - fs * .45, cx + hw, cy + fs * .45];
  };
  const markHull = (p) => { const m = markPx(p); return m && rectH(m); };
  const anchor = (p, side, u = 0) => {
    const [x0, y0, x1, y1] = screenBox(p), m = markPx(p), cx = (x0 + x1) / 2 + u * (x1 - x0) * .35;
    if (!m) return [cx, (y0 + y1) / 2, 8];
    const [e, i] = side === "top" ? [y0, m[1]] : [y1, m[3]];
    return [cx, ...ringBetween(e, i)];
  };
  return { render: () => {}, project, screenBox, screenHull, topCenter: (p) => P(p.x, p.y), boardHull, markHull, anchor, atCams: (fn) => [fn()], zoom: () => 1 };
}
