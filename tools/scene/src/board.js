// Скин «board»: three.js, ортографическая камера, плата + корпуса + дорожки.
import * as THREE from "three";
import { C, makePart, makeBoard, makeTrace, makePad, lineMat, Line2, LineGeometry } from "./parts.js";
import { chamfer, offset, resample, length, pointAt, lerp, clamp01, ease, hull, markRect, lidAnchor } from "./geom.js";

export function buildBoard(root, model, spec, T) {
  const W = 1920, H = 1080;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(spec.quality ?? 2);
  renderer.setSize(W, H);
  renderer.domElement.className = "layer";
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(-40, 100, 60);
  scene.add(sun);

  const b = model.board;
  const ctr = new THREE.Vector3(b.w / 2, 0, b.h / 2);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 2000);
  const el = (spec.camera?.elev ?? 38) * Math.PI / 180, az = (spec.camera?.azim ?? -16) * Math.PI / 180;
  cam.position.copy(ctr).add(new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(500));
  cam.up.set(0, 1, 0);
  cam.lookAt(ctr);
  cam.updateMatrixWorld();

  // ---- плата
  const board = makeBoard(b);
  scene.add(board);
  T.at(0, .35, (p) => board.traverse((o) => o.material && ([].concat(o.material).forEach((m) => (m.opacity = p)))));

  // ---- дорожки
  const build = spec.build ?? { at: .2, dur: 2.6 };
  const traceObjs = [];
  const groups = [...new Set(model.traces.map((t) => t.group))];
  for (const t of model.traces) {
    const lanes = t.lanes ?? 1, gap = t.gap ?? .9, width = t.width ?? (t.kind === "main" ? .42 : .32);
    const color = t.kind === "accent" ? C.accent : t.kind === "main" ? C["ink-2"] : C.trace;
    for (let k = 0; k < lanes; k++) {
      const base = chamfer(lanes > 1 ? offset(t.pts, (k - (lanes - 1) / 2) * gap) : t.pts, 1.4);
      const pts = resample(base, .4);
      const mesh = makeTrace(pts, width, color);
      const pads = [makePad(...base[0], width * 1.25, color), makePad(...base[base.length - 1], width * 1.25, color)];
      scene.add(mesh, ...pads);
      const gi = groups.indexOf(t.group) / Math.max(1, groups.length);
      const t0 = build.at + .25 + gi * build.dur * .25, d = build.dur * .35;
      T.at(t0, d, (p) => {
        mesh.geometry.setDrawRange(0, Math.floor(mesh.userData.tris * p / 3) * 3);
        mesh.visible = p > 0;
        pads[0].visible = p > 0; pads[1].visible = p >= 1;
      }, "linear");
      traceObjs.push({ t, pts: base, len: length(base), color });
    }
  }

  // ---- корпуса
  const order = spec.build?.order ?? [];
  const rank = (p) => { const i = order.findIndex((o) => o === p.id || o === p.group); return i < 0 ? order.length : i; };
  const sorted = [...model.parts].sort((a, c) => rank(a) - rank(c) || a.x - c.x);
  const partObjs = {};
  sorted.forEach((p, i) => {
    const g = makePart(p);
    g.position.set(p.x, 0, p.y);
    scene.add(g);
    partObjs[p.id] = g;
    const t0 = build.at + build.dur * (.3 + .55 * i / sorted.length);
    p.appear = t0 + .3;
    T.at(t0, .3, (q) => {
      g.visible = q > 0;
      g.position.y = (1 - q) * 6;
      g.traverse((o) => o.material && (o.material.opacity = q));
    }, "out");
  });

  // ---- сигнал из ngspice: «стенка» напряжения V(s) над дорожкой
  let signalTick = null;
  if (spec.signal && spec.__sim) {
    const sg = spec.signal, sim = spec.__sim, data = sim.cases[sg.case], tt = sim.t;
    const tr = traceObjs.find((o) => o.t.id === sg.trace);
    if (!tr) throw new Error(`signal: дорожка «${sg.trace}» не найдена`);
    const pts = resample(tr.pts, .5), L = tr.len, nX = data.x[0].length;
    // длина дуги каждой точки → доля линии → интерполяция между узлами ngspice
    const arc = [0]; for (let i = 1; i < pts.length; i++) arc.push(arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const hs = sg.height ?? 6;                       // мм на вольт
    const pos = new Float32Array(pts.length * 2 * 3), idx = [];
    pts.forEach(([x, z], i) => { pos.set([x, .06, z, x, .06, z], i * 6); if (i) { const k = 2 * i; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); } });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
    const wall = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(C.accent), transparent: true, opacity: sg.opacity ?? .22, side: THREE.DoubleSide, depthWrite: false }));
    wall.renderOrder = 3;
    const topPos = new Float32Array(pts.length * 3);
    const topGeom = new LineGeometry();
    const topLine = new Line2(topGeom, lineMat(C.accent, 4));
    topLine.renderOrder = 4;
    scene.add(wall, topLine);
    const play = sg.play ?? { at: build.at + build.dur + .3, dur: 6 };
    signalTick = (t) => {
      const q = clamp01((t - play.at) / play.dur), ts = tt[tt.length - 1] * q;
      let a = 0, b = tt.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (tt[m] <= ts) a = m; else b = m; }
      const row = data.x[a];
      for (let i = 0; i < pts.length; i++) {
        const f = arc[i] / L * (nX - 1), k = Math.min(nX - 2, Math.floor(f)), v = row[k] + (row[k + 1] - row[k]) * (f - k);
        pos[i * 6 + 1] = .06 + Math.max(0, v) * hs;
        topPos[i * 3] = pts[i][0]; topPos[i * 3 + 1] = .06 + Math.max(0, v) * hs; topPos[i * 3 + 2] = pts[i][1];
      }
      g.attributes.position.needsUpdate = true;
      topGeom.setPositions(topPos);
      const vis = t >= play.at - .2;
      wall.visible = topLine.visible = vis;
      return { ts, row, i: a, q };
    };
    signalTick.meta = { tt, data, play, sg };
  }

  // ---- поток данных по дорожкам
  for (const f of spec.flow ?? []) {
    const sel = traceObjs.filter((o) => [].concat(f.group).includes(o.t.group));
    const dots = [];
    for (const o of sel) {
      const n = Math.max(1, Math.floor(o.len / (f.spacing ?? 5)));
      for (let k = 0; k < n; k++) {
        const m = new THREE.Mesh(new THREE.CircleGeometry(f.size ?? .36, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(f.accent ? C.accent : C.ink), transparent: true }));
        m.rotation.x = -Math.PI / 2;
        scene.add(m);
        dots.push({ m, o, s0: k * o.len / n });
      }
    }
    T.at(f.at, f.dur, (p, t) => {
      const fade = clamp01(Math.min((t - f.at) / .3, (f.at + f.dur - t) / .3));
      for (const d of dots) {
        const s = (d.s0 + (t - f.at) * (f.speed ?? 18) * (f.reverse ? -1 : 1)) % d.o.len;
        const [x, z] = pointAt(d.o.pts, (s + d.o.len) % d.o.len);
        d.m.position.set(x, .08, z);
        d.m.visible = p > 0 && p < 1;
        d.m.material.opacity = fade;
      }
    }, "linear");
  }

  // ---- камера: «вписать рамку» в прямоугольник кадра
  const frame = spec.frame ?? [112, 240, 1696, 620];
  const inv = cam.matrixWorldInverse;
  const fit = (min, max, top, pad = 1) => {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const x of [min[0], max[0]]) for (const z of [min[1], max[1]]) for (const y of [0, top]) {
      const v = new THREE.Vector3(x, y, z).applyMatrix4(inv);
      x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
    }
    const s = Math.max((x1 - x0) / frame[2], (y1 - y0) / frame[3]) * pad;
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s };
  };
  const bboxOf = (ids) => {
    const ps = model.parts.filter((p) => ids.includes(p.id) || ids.includes(p.group));
    return [[Math.min(...ps.map((p) => p.x - p.w / 2)), Math.min(...ps.map((p) => p.y - p.h / 2))], [Math.max(...ps.map((p) => p.x + p.w / 2)), Math.max(...ps.map((p) => p.y + p.h / 2))]];
  };
  const base = fit([0, 0], [b.w, b.h], 1.5);
  const keys = [{ t: 0, v: base }];
  for (const mv of spec.moves ?? []) {
    const [mn, mx] = mv.to === "board" ? [[0, 0], [b.w, b.h]] : bboxOf([].concat(mv.to));
    keys.push({ t: mv.at, d: mv.dur ?? 1.5, v: fit(mn, mx, 1.5, mv.pad ?? 2.2) });
  }
  let camState = base;
  const applyCam = (v) => {
    const fx = frame[0] + frame[2] / 2, fy = frame[1] + frame[3] / 2;
    cam.left = v.cx - fx * v.s; cam.right = cam.left + W * v.s;
    cam.top = v.cy + fy * v.s; cam.bottom = cam.top - H * v.s;
    cam.updateProjectionMatrix();
  };
  T.at(0, 1e9, (_, t) => {
    let v = keys[0].v;
    for (let i = 1; i < keys.length; i++) {
      const k = keys[i];
      if (t >= k.t) {
        const p = ease.inOut(clamp01((t - k.t) / k.d));
        v = { cx: lerp(v.cx, k.v.cx, p), cy: lerp(v.cy, k.v.cy, p), s: Math.exp(lerp(Math.log(v.s), Math.log(k.v.s), p)) };
      }
    }
    camState = v;
    applyCam(v);
  }, "linear", -1);

  const project = (x, y, z = 0) => {
    const v = new THREE.Vector3(x, z, y).project(cam);
    return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H];
  };
  // экранный прямоугольник корпуса (по 8 углам)
  const screenBox = (p) => {
    const top = partObjs[p.id]?.userData.top ?? 1;
    const xs = [], ys = [];
    for (const x of [p.x - p.w / 2, p.x + p.w / 2]) for (const y of [p.y - p.h / 2, p.y + p.h / 2]) for (const z of [0, top]) { const [sx, sy] = project(x, y, z); xs.push(sx); ys.push(sy); }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const screenHull = (p) => {
    const top = partObjs[p.id]?.userData.top ?? 1, q = [];
    for (const x of [p.x - p.w / 2, p.x + p.w / 2]) for (const y of [p.y - p.h / 2, p.y + p.h / 2]) for (const z of [0, top]) q.push(project(x, y, z));
    return hull(q);
  };
  const topCenter = (p) => project(p.x, p.y, partObjs[p.id]?.userData.top ?? 1);
  // экранная оболочка платы (8 углов бруска толщиной 1.6 мм)
  const boardHull = () => {
    const q = [];
    for (const x of [0, b.w]) for (const y of [0, b.h]) for (const z of [0, -1.6]) q.push(project(x, y, z));
    return hull(q);
  };
  const lidZ = (p) => partObjs[p.id]?.userData.top ?? 1;
  // маркировка на крышке: прямоугольник текста в мм (как в parts.js → marking), null если её нет
  const markMM = (p) => markRect(p);
  const markHull = (p) => {
    const m = markMM(p); if (!m) return null;
    const z = lidZ(p);
    return hull([[m[0], m[1]], [m[2], m[1]], [m[2], m[3]], [m[0], m[3]]].map(([x, y]) => project(x, y, z)));
  };
  // якорь выноски: точка на крышке между маркировкой и краем, обращённым к выноске
  const anchor = (p, side, u = 0) => lidAnchor(p, side, lidZ(p), project, u);
  // выполнить fn в каждом ключевом положении камеры (база + конец каждого наезда) и вернуть камеру на место
  const atCams = (fn) => { const r = keys.map((k) => (applyCam(k.v), fn())); applyCam(camState); return r; };
  // во сколько раз камера сейчас ближе базовой (1 — без наезда)
  const zoom = () => base.s / camState.s;
  model.warnings ??= [];
  for (const k of keys.slice(1)) if (k.v.s / base.s > .7) model.warnings.push({ rule: "move-weak-zoom", at: k.t, ratio: +(base.s / k.v.s).toFixed(2), hint: "уменьшите pad: цель занимает 1/pad рамки кадра" });
  if (signalTick) T.at(0, 1e9, (_, t) => signalTick(t), "linear", -.5);
  return { signal: signalTick, render: () => renderer.render(scene, cam), project, screenBox, screenHull, topCenter, boardHull, markHull, anchor, atCams, zoom, info: () => renderer.info.render };
}
