// Накладка «solar»: неподвижное сферическое зеркало-концентратор (гелиостанция «АРЕВ» Геруни)
// с приёмником на маятнике в центре кривизны. Солнце идёт по суточной дуге (широта, склонение,
// солнечное время); маятник смотрит от солнца; лучи отражаются от сферы точно (D7).
// Сегменты зеркала — треугольная сетка на сфере, выкладывается по порядку (сверху вниз).
import * as THREE from "three";
import { C, lineMat, Line2, LineGeometry } from "./parts.js";
import { clamp01, ease, lerp } from "./geom.js";

const DEG = Math.PI / 180;
const V = (a) => new THREE.Vector3(...a);

/** Направление на солнце в осях Sculta (X — восток, Y — север, Z — вверх). */
export function sunDir(lat, decl, hour) {
  const H = (hour - 12) * 15 * DEG, f = lat * DEG, d = decl * DEG;
  return V([-Math.cos(d) * Math.sin(H), Math.cos(f) * Math.sin(d) - Math.sin(f) * Math.cos(d) * Math.cos(H), Math.sin(f) * Math.sin(d) + Math.cos(f) * Math.cos(d) * Math.cos(H)]);
}

/**
 * cfg: {R, center, elev, phi, nodes, receiver: [r0, r1, rad], lat, decl, clock: [[t, час], …],
 *       rays, at, dur, facets: {size, at, dur, start}, sun_dist, readout}
 * Всё в осях и метрах Sculta; center — центр кривизны (шарнир маятника).
 */
export function buildSolar(ctx, cfg) {
  const { scene, nodes, T, S2T, stats, cam } = ctx;
  const R = cfg.R, Cs = V(cfg.center), e = cfg.elev * DEG, phi = cfg.phi * DEG;
  const axis = V([0, -Math.cos(e), Math.sin(e)]);            // ось чаши: на юг и вверх (в небо)
  const cosPhi = Math.cos(phi);
  const [r0, r1, rad] = cfg.receiver ?? [R / 2 - .4, R / (2 * Math.cos(phi)) + .2, .8];
  const lat = cfg.lat ?? 40.3, decl = cfg.decl ?? 0;
  const acc = C[cfg.color ?? "accent"];

  // ---- часы: кусочно-линейно по ключам [t, час]
  const keys = cfg.clock ?? [[0, 9], [10, 15]];
  const hourAt = (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) if (t <= keys[i][0]) return lerp(keys[i - 1][1], keys[i][1], ease.inOut((t - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0])));
    return keys[keys.length - 1][1];
  };

  // ---- трассировка одного луча (Sculta): вход p0, направление d → {pts, use}
  const trace = (p0, d) => {
    const q = p0.clone().sub(Cs);
    const b = q.dot(d), c = q.lengthSq() - R * R, disc = b * b - c;
    if (disc < 0) return { pts: [p0, groundHit(p0, d)], use: false, hit: false };
    const p1 = q.clone().addScaledVector(d, -b + Math.sqrt(disc));                 // дальняя точка сферы (от центра)
    if (-p1.dot(axis) / R < cosPhi) return { pts: [p0, groundHit(p0, d)], use: false, hit: false };
    const n = p1.clone().divideScalar(R);
    const r = d.clone().addScaledVector(n, -2 * d.dot(n));
    // ближайшая точка отражённого луча к оси приёмника (прямая через центр вдоль d)
    const w = p1.clone(), a = r.dot(r), bb = r.dot(d), cc = d.dot(d), dd = r.dot(w), ee = d.dot(w);
    const den = a * cc - bb * bb;
    const s = den > 1e-9 ? (bb * ee - cc * dd) / den : 0, tau = den > 1e-9 ? (a * ee - bb * dd) / den : 0;
    const pa = w.clone().addScaledVector(r, s), dist = pa.distanceTo(d.clone().multiplyScalar(tau));
    const use = s > 0 && tau >= r0 && tau <= r1 && dist <= rad;
    const end = use ? pa : w.clone().addScaledVector(r, Math.max(6, Math.min(s > 0 ? s : 10, 1.2 * R)));
    return { pts: [p0, p1.add(Cs), end.add(Cs)], use, hit: true };
  };
  const groundHit = (p0, d) => p0.clone().addScaledVector(d, d.z < -1e-3 ? Math.min(-p0.z / d.z, 4 * R) : 3 * R);

  // ---- рабочая площадь зеркала: сетка лучей поперёк пучка, шаг g м
  const g = cfg.grid ?? .5;
  const usefulArea = (d) => {
    const u = new THREE.Vector3(1, 0, 0).cross(d).normalize(), v = d.clone().cross(u).normalize();
    let n = 0;
    for (let i = -R; i <= R; i += g) for (let j = -R; j <= R; j += g) {
      const p0 = Cs.clone().addScaledVector(d, -2 * R).addScaledVector(u, i).addScaledVector(v, j);
      if (trace(p0, d).use) n++;
    }
    return n * g * g;
  };
  const dAt = (h) => sunDir(lat, decl, h).negate();
  const aper = Math.PI * (R * Math.sin(phi)) ** 2;
  stats.aperture_m2 = Math.round(aper);
  stats.sun_noon_elev_deg = +(Math.asin(sunDir(lat, decl, 12).z) / DEG).toFixed(1);
  stats.paraxial_focus_m = R / 2;
  stats.edge_ray_cross_m = +(R / (2 * Math.cos(phi))).toFixed(2);
  const table = {};
  for (let h = keys[0][1]; h <= keys[keys.length - 1][1] + 1e-9; h += .5) table[h] = Math.round(usefulArea(dAt(h)));
  stats.useful_m2_by_hour = table;

  // ---- сегменты зеркала: треугольная сетка в плоскости апертуры → на сферу (чуть перед ней)
  const fc = cfg.facets ?? {};
  if (fc !== false) {
    const s = fc.size ?? 2.2, rho = R * Math.sin(phi) * .985, rs = R - .06, k = fc.inset ?? .07;
    const u = new THREE.Vector3(1, 0, 0), v = axis.clone().cross(u).normalize();   // v — «вверх» по чаше
    const onSphere = (x, y) => { const z = Math.sqrt(rs * rs - x * x - y * y); return Cs.clone().addScaledVector(u, x).addScaledVector(v, y).addScaledVector(axis, -z); };
    const tris = [], hgt = s * Math.sqrt(3) / 2;
    for (let j = -Math.ceil(rho / hgt) - 1; j <= Math.ceil(rho / hgt) + 1; j++) for (let i = -Math.ceil(rho / s) - 2; i <= Math.ceil(rho / s) + 2; i++) {
      const x0 = i * s + (j & 1 ? s / 2 : 0), y0 = j * hgt;
      for (const t of [[[x0, y0], [x0 + s, y0], [x0 + s / 2, y0 + hgt]], [[x0 + s, y0], [x0 + 1.5 * s, y0 + hgt], [x0 + s / 2, y0 + hgt]]]) {
        let cx = (t[0][0] + t[1][0] + t[2][0]) / 3, cy = (t[0][1] + t[1][1] + t[2][1]) / 3;
        if (cx * cx + cy * cy > rho * rho) continue;
        // вершины за кромкой — на окружность кромки (крайние сегменты обрезаны по чаше)
        for (const v of t) { const r = Math.hypot(v[0], v[1]); if (r > rho) { v[0] *= rho / r; v[1] *= rho / r; } }
        cx = (t[0][0] + t[1][0] + t[2][0]) / 3; cy = (t[0][1] + t[1][1] + t[2][1]) / 3;
        tris.push({ c: [cx, cy], p: t.map(([x, y]) => onSphere(lerp(x, cx, k), lerp(y, cy, k))) });
      }
    }
    // порядок укладки: сверху вниз по чаше (как реально начали — верхний пояс), с лёгким разбросом
    const jit = (i) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;
    tris.forEach((t, i) => (t.key = -t.c[1] + jit(i) * s * 1.5));
    tris.sort((a, b) => a.key - b.key);
    const pos = new Float32Array(tris.length * 9);
    tris.forEach((t, i) => t.p.forEach((p, j) => S2T(p.toArray()).toArray(pos, i * 9 + j * 3)));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: new THREE.Color(C[fc.fill ?? "trace"]), side: THREE.DoubleSide }));
    mesh.renderOrder = 1; scene.add(mesh);
    stats.facets = tris.length;
    const f0 = fc.start ?? 0, fat = fc.at ?? 0, fdur = fc.dur ?? 2;
    T.at(0, 1e9, (_, t) => {
      const q = lerp(f0, 1, ease.inOut(clamp01((t - fat) / fdur)));
      geo.setDrawRange(0, 3 * Math.round(q * tris.length));
      mesh.visible = q > 0;
    }, "linear", -1.4);
  }

  // ---- солнце и его дуга по небу
  const Ls = cfg.sun_dist ?? 2.4 * R;
  const sunM = new THREE.Mesh(new THREE.CircleGeometry(cfg.sun_r ?? 1.6, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(acc), transparent: true, depthWrite: false }));
  sunM.renderOrder = 7; scene.add(sunM);
  const arc = [];
  for (let h = 5; h <= 19; h += .1) { const s = sunDir(lat, decl, h); if (s.z > -.02) arc.push(...S2T(Cs.clone().addScaledVector(s, Ls).toArray()).toArray()); }
  const ag = new LineGeometry(); ag.setPositions(arc);
  const arcL = new Line2(ag, lineMat(C["trace-dim"], 2)); arcL.renderOrder = 1; scene.add(arcL);

  // ---- лучи: веер в плоскости (солнце, ось чаши) через центр кривизны
  const n = cfg.rays ?? 13, W = R * Math.sin(phi) * (cfg.spread ?? 1.25);
  const rays = Array.from({ length: n }, (_, i) => {
    const g2 = new LineGeometry(), l = new Line2(g2, lineMat(acc, 2.5));
    l.renderOrder = 5; scene.add(l);
    return { g: g2, l, h: -W + 2 * W * i / (n - 1) };
  });

  const bnodes = [].concat(cfg.nodes ?? ["boom", "receiver"]).map((k) => nodes[k]).filter(Boolean);
  const d0 = S2T(axis.clone().negate().toArray()).normalize();                       // маятник в покое — вдоль оси, в чашу
  const recv = nodes[cfg.receiver_node ?? "receiver"];
  const recvMats = []; recv?.traverse((o) => o.isMesh && recvMats.push(o.material));
  const recvBase = recvMats[0]?.color.clone();
  const at = cfg.at ?? 1, dur = cfg.dur ?? 2.5, sunAt = cfg.sun_at ?? at - .6;

  // ---- табло: солнечное время и рабочая площадь
  let ro = null;
  if (cfg.readout !== false) {
    ro = document.createElement("div"); ro.className = "lbl callout";
    ro.style.background = "var(--bg)"; ro.style.padding = "10px 16px"; ro.style.margin = "-10px -16px";
    ro.style.transform = `translate(${cfg.readout?.x ?? 112}px, ${cfg.readout?.y ?? 84}px)`;
    const b = document.createElement("b"); b.style.fontFamily = "var(--mono)"; b.style.fontSize = "48px";
    const sp = document.createElement("span"); sp.style.fontSize = "30px";
    ro.append(b, sp); ctx.ovl.appendChild(ro); ro._b = b; ro._s = sp;
  }

  T.at(0, 1e9, (_, t) => {
    const hour = hourAt(t), s = sunDir(lat, decl, hour), d = s.clone().negate();
    // маятник: от солнца
    const q = new THREE.Quaternion().setFromUnitVectors(d0, S2T(d.toArray()).normalize());
    for (const nd of bnodes) { nd.quaternion.copy(q); nd.updateMatrixWorld(true); }
    // солнце
    const fs = clamp01((t - sunAt) / .6);
    sunM.position.copy(S2T(Cs.clone().addScaledVector(s, Ls).toArray()));
    sunM.quaternion.copy(cam.quaternion);
    sunM.material.opacity = fs; sunM.visible = fs > 0 && s.z > 0;
    arcL.material.opacity = fs; arcL.visible = fs > 0;
    // лучи
    const qr = ease.inOut(clamp01((t - at) / dur));
    let perp = axis.clone().addScaledVector(d, -axis.dot(d));
    if (perp.lengthSq() < 1e-6) perp = new THREE.Vector3(1, 0, 0);
    perp.normalize();
    let used = 0;
    for (const r of rays) {
      const p0 = Cs.clone().addScaledVector(d, -Ls * .92).addScaledVector(perp, r.h);
      const tr = trace(p0, d);
      if (tr.use) used++;
      const pts = tr.pts.map((p) => S2T(p.toArray()));
      const segs = pts.slice(1).map((p, k) => p.distanceTo(pts[k]));
      let left = segs.reduce((x, y) => x + y, 0) * qr;
      const out = [pts[0]];
      for (let k = 0; k < segs.length && left > 0; k++) { out.push(pts[k].clone().lerp(pts[k + 1], Math.min(1, left / segs[k]))); left -= segs[k]; }
      if (out.length < 2) out.push(pts[0].clone());
      r.g.setPositions(out.flatMap((p) => [p.x, p.y, p.z])); r.l.computeLineDistances();
      r.l.material.color.set(tr.use ? acc : C.trace);
      r.l.material.linewidth = tr.use ? 2.5 : 1.6;
      r.l.material.opacity = tr.use ? 1 : .7;
      r.l.visible = qr > 0;
    }
    // приёмник нагревается, когда лучи дошли
    const heat = clamp01((t - at - dur * .85) / .6);
    for (const m of recvMats) m.color.copy(recvBase).lerp(new THREE.Color(acc), heat);
    if (ro) {
      const hh = Math.floor(hour), mm = Math.floor((hour - hh) * 60 / 5) * 5;
      ro._b.textContent = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      ro._s.textContent = `работает ${Math.round(usefulArea(d) / 10) * 10} из ${Math.round(aper / 10) * 10} м² зеркала`;
      ro.style.opacity = clamp01((t - sunAt) / .6);
    }
  }, "linear", -1.5);
}
