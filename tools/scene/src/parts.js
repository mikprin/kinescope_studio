// Параметрические корпуса. Мир three.js: X = x платы, Z = y платы (вниз на виде сверху = к зрителю), Y — вверх от платы.
import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
export { Line2 } from "three/addons/lines/Line2.js";
export { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const C = {}; // цвета из tokens.css, заполняет initColors()
export function initColors() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of ["bg", "bg-deep", "plate", "ink", "ink-2", "trace", "trace-dim", "accent", "alert"]) C[k] = cs.getPropertyValue(`--${k}`).trim();
  // производные тона для объёма (не новые цвета: смеси тех же токенов)
  C.body = "#232323"; C.board = "#3a3936"; C.boardEdge = "#4a4947"; C.metal = C["ink-2"];
}

const RES = new THREE.Vector2(1920, 1080);
export const lineMat = (color, width) => new LineMaterial({ color: new THREE.Color(color), linewidth: width, resolution: RES, transparent: true });

/** Контур меша толстой линией (toon + outline). */
export function outline(geom, color, width = 2, angle = 25) {
  const eg = new THREE.EdgesGeometry(geom, angle);
  const g = new LineSegmentsGeometry().setPositions(eg.attributes.position.array);
  const l = new LineSegments2(g, lineMat(color, width));
  l.renderOrder = 2;
  return l;
}

const lam = (color) => new THREE.MeshLambertMaterial({ color: new THREE.Color(color), polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: true });

function box(w, h, d, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y + h / 2, z);
  return g;
}

/** Маркировка на крышке корпуса: canvas-текстура (декор, не подпись). */
function marking(text, w, d, color) {
  const px = 64, cw = Math.round(w * px), ch = Math.round(d * px);
  const cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  const g = cv.getContext("2d");
  const fs = Math.min(ch * .42, cw / Math.max(2.2, text.length * .66));
  g.fillStyle = color; g.textAlign = "center"; g.textBaseline = "middle";
  g.font = `600 ${fs}px "KS Mono"`;
  g.fillText(text, cw / 2, ch / 2);
  g.beginPath(); g.arc(ch * .16, ch * .16, ch * .055, 0, 7); g.fill();   // ключ первого вывода
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

/**
 * Собрать корпус. p: {pkg, w, h(глубина по y платы), mark, accent, pins}
 * Возвращает THREE.Group с origin в центре основания; userData.top — высота крышки.
 */
export function makePart(p) {
  const grp = new THREE.Group();
  const ink = p.accent ? C.accent : C.ink;
  const W = p.w, D = p.h;
  const add = (geom, color, line = ink, lw = 2) => {
    const m = new THREE.Mesh(geom, lam(color));
    grp.add(m);
    if (line) grp.add(outline(geom, line, lw));
    return m;
  };
  let top = 1;
  switch (p.pkg) {
    case "bga": {
      add(box(W, .35, D, 0, .25, 0), C.boardEdge, C.trace, 1.5);                  // подложка
      add(box(W - .7, .75, D - .7, 0, .6, 0), C.body, ink, 2.5);                  // компаунд
      const balls = [];
      for (let i = 0; i < Math.floor(W / .8); i++) balls.push(box(.35, .25, .35, -W / 2 + .5 + i * .8, 0, D / 2 - .3));
      add(mergeGeometries(balls), C.metal, null);
      top = 1.35; break;
    }
    case "qfn": case "dfn": {
      add(box(W, .8, D, 0, .05, 0), C.body, ink, 2.5);
      const n = p.pins ?? Math.max(2, Math.round(Math.min(W, D) / .65)), pads = [];
      const sides = p.pkg === "dfn" ? ["l", "r"] : ["l", "r", "t", "b"];
      for (const s of sides) for (let i = 0; i < n; i++) {
        const along = (i - (n - 1) / 2) * ((s === "l" || s === "r" ? D : W) - .8) / Math.max(1, n - 1);
        const [x, z, w, d] = s === "l" ? [-W / 2, along, .35, .25] : s === "r" ? [W / 2, along, .35, .25] : s === "t" ? [along, -D / 2, .25, .35] : [along, D / 2, .25, .35];
        pads.push(box(w, .22, d, x, 0, z));
      }
      add(mergeGeometries(pads), C.metal, null);
      top = .85; break;
    }
    case "qfp": {
      add(box(W - 2, 1.2, D - 2, 0, .25, 0), C.body, ink, 2.5);
      const n = p.pins ?? 12, leads = [];
      for (const s of [-1, 1]) for (let i = 0; i < n; i++) {
        const a = (i - (n - 1) / 2) * (W - 3) / (n - 1);
        leads.push(box(1, .15, .22, s * (W / 2 - .5), 0, a), box(.22, .15, 1, a, 0, s * (D / 2 - .5)));
      }
      add(mergeGeometries(leads), C.metal, null);
      top = 1.45; break;
    }
    case "passive": {
      const e = W * .22;
      add(box(W - 2 * e, D * .9, D, 0, 0, 0), C.boardEdge, C.trace, 1.2);
      add(mergeGeometries([box(e, D * .92, D, -W / 2 + e / 2), box(e, D * .92, D, W / 2 - e / 2)]), C.metal, null);
      top = D * .9; break;
    }
    case "inductor": {
      add(box(W, 1.6, D, 0, 0, 0), C.body, C["ink-2"], 2);
      top = 1.6; break;
    }
    default: { // block: абстрактный блок для графа — «микросхема» с ножками, как в логотипе
      add(box(W, 1.6, D, 0, .3, 0), C.body, ink, 3);
      const legs = [], step = 4;
      for (const s of [-1, 1]) {
        for (let x = -W / 2 + step / 2; x < W / 2; x += step) legs.push(box(.9, .3, 1.6, x, 0, s * (D / 2 + .5)));
        for (let z = -D / 2 + step / 2; z < D / 2; z += step) legs.push(box(1.6, .3, .9, s * (W / 2 + .5), 0, z));
      }
      add(mergeGeometries(legs), C.metal, null);
      top = 1.9;
    }
  }
  if (p.mark) {
    const mk = marking(p.mark, p.pkg === "bga" ? W - .9 : W - .2, p.pkg === "bga" ? D - .9 : D - .2, p.accent ? C.accent : C["ink-2"]);
    mk.position.y = top + .01;
    grp.add(mk);
  }
  grp.userData.top = top;
  return grp;
}

/** Плата: контур (с ключом для DIMM) экструдируется вниз от y=0. */
export function makeBoard(b) {
  const s = new THREE.Shape();
  const r = 1.2;
  s.moveTo(r, 0); s.lineTo(b.w - r, 0); s.lineTo(b.w, r);
  if (b.form === "dimm") {
    const nx = b.w * b.fingers.notch;
    s.lineTo(b.w, b.h - 6); s.lineTo(b.w - 1.2, b.h - 6); s.lineTo(b.w - 1.2, b.h);   // боковые вырезы-защёлки
    s.lineTo(nx + .8, b.h); s.lineTo(nx + .8, b.h - 3); s.lineTo(nx - .8, b.h - 3); s.lineTo(nx - .8, b.h);
    s.lineTo(1.2, b.h); s.lineTo(1.2, b.h - 6); s.lineTo(0, b.h - 6);
  } else {
    s.lineTo(b.w, b.h - r); s.lineTo(b.w - r, b.h); s.lineTo(r, b.h); s.lineTo(0, b.h - r);
  }
  s.lineTo(0, r); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 1.6, bevelEnabled: false });
  g.rotateX(Math.PI / 2);                     // shape y → world z; глубина уходит вниз
  const grp = new THREE.Group();
  const mats = [lam(C.board), lam(C.boardEdge)];
  grp.add(new THREE.Mesh(g, mats));
  grp.add(outline(g, C.trace, 2));
  if (b.fingers) {
    const f = [], nx = b.w * b.fingers.notch;
    for (let x = 2.2; x < b.w - 2; x += b.fingers.pitch) if (Math.abs(x - nx) > 1.3) f.push(box(.55, .04, b.fingers.h - .4, x, 0, b.h - b.fingers.h / 2 - .2));
    grp.add(new THREE.Mesh(mergeGeometries(f), lam(C.metal)));
  }
  return grp;
}

/** Дорожка: лента на плате, нарезанная мелко — прорисовывается через drawRange. */
export function makeTrace(pts, width, color) {
  const pos = [], idx = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const nx = -dz * width / 2, nz = dx * width / 2;
    pos.push(pts[i][0] + nx, .03, pts[i][1] + nz, pts[i][0] - nx, .03, pts[i][1] - nz);
    if (i) { const k = 2 * i; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(color), side: THREE.DoubleSide, transparent: true }));
  m.userData.tris = idx.length;
  return m;
}

export function makePad(x, z, r, color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(r * .5, r, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(color), side: THREE.DoubleSide, transparent: true }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, .04, z);
  return m;
}
