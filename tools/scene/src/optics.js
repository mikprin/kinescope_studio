// Физические накладки к 3D-модели. Пока одна: «sphere» — неподвижное сферическое зеркало
// (РОТ-54, Аресибо) с подвижным облучателем на маятнике. Лучи считаются точно (отражение от сферы),
// никаких подгонок: где лучи соберутся и сколько промахнутся — результат расчёта (D7).
import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { C, lineMat, Line2, LineGeometry } from "./parts.js";
import { clamp01, ease } from "./geom.js";

/**
 * cfg: {R, rim_z, aperture, mouth, receiver, node, rays, stray, at, dur, seams, patch}
 *  R — радиус сферы, центр = опорная точка узла `node` (маятника), начало координат модели;
 *  rim_z — высота кромки чаши (Sculta Z); aperture — диаметр рабочей апертуры, м;
 *  mouth — расстояние от центра до раскрыва вторичного зеркала, м; receiver — до приёмника, м;
 *  rays — число лучей в веере апертуры; stray — показать лучи вне апертуры (промах).
 */
export function buildOptics(ctx, cfg) {
  const { scene, nodes, T, S2T, stats, clip } = ctx;
  const clipped = (o) => { o.material.clippingPlanes = clip; o.material.clipping = true; return o; };
  const R = cfg.R, A = cfg.aperture / 2, s = cfg.mouth;
  const node = nodes[cfg.node ?? "pendulum"];
  const L0 = cfg.start ?? 2.2 * R;   // откуда «приходит» фронт волны
  const cosRim = -(cfg.rim_z ?? 0) / R;

  // ---- швы панелей на чаше: кольца и меридианы (декор, ~1 линия на 3 панели)
  if (cfg.seams !== false) {
    const sm = cfg.seams ?? {}, step = (sm.step ?? 3) / R, nm = sm.meridians ?? 48, rS = R - .04, pos = [];
    const phiRim = Math.acos(cosRim);
    const P = (phi, th) => [rS * Math.sin(phi) * Math.cos(th), -rS * Math.cos(phi), rS * Math.sin(phi) * Math.sin(th)];
    for (let phi = step; phi < phiRim; phi += step) for (let k = 0; k < 128; k++) pos.push(...P(phi, k / 128 * 2 * Math.PI), ...P(phi, (k + 1) / 128 * 2 * Math.PI));
    for (let j = 0; j < nm; j++) {
      const th = j / nm * 2 * Math.PI, phi0 = j % 2 ? step * 2 : step;
      for (let k = 0; k < 24; k++) pos.push(...P(phi0 + (phiRim - phi0) * k / 24, th), ...P(phi0 + (phiRim - phi0) * (k + 1) / 24, th));
    }
    const g = new LineSegmentsGeometry().setPositions(pos);
    const l = new LineSegments2(g, lineMat(C[sm.color ?? "trace-dim"], sm.width ?? 1.2));
    l.renderOrder = 1; scene.add(clipped(l));
    const rimPts = []; for (let k = 0; k <= 160; k++) rimPts.push(...P(phiRim, k / 160 * 2 * Math.PI));
    const rg = new LineGeometry(); rg.setPositions(rimPts);
    const rl = new Line2(rg, lineMat(C.ink, 2.5)); rl.renderOrder = 2; scene.add(clipped(rl));
  }

  // ---- пятно рабочей апертуры на чаше
  const capAng = Math.asin(Math.min(1, A / R));
  const capGeom = new THREE.SphereGeometry(R - .1, 96, 16, 0, 2 * Math.PI, 0, capAng);
  capGeom.rotateX(Math.PI);   // полюс вниз (−Y): ось маятника в покое
  const cap = new THREE.Mesh(capGeom, new THREE.MeshBasicMaterial({ color: new THREE.Color(C[cfg.color ?? "accent"]), transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  cap.renderOrder = 3; scene.add(clipped(cap));
  const capRim = []; for (let k = 0; k <= 160; k++) { const th = k / 160 * 2 * Math.PI; capRim.push((R - .12) * Math.sin(capAng) * Math.cos(th), -(R - .12) * Math.cos(capAng), (R - .12) * Math.sin(capAng) * Math.sin(th)); }
  const crg = new LineGeometry(); crg.setPositions(capRim);
  const capLine = new Line2(crg, lineMat(C[cfg.color ?? "accent"], 3)); capLine.renderOrder = 4; scene.add(clipped(capLine));

  // ---- лучи: веер в плоскости наклона маятника
  const n = cfg.rays ?? 11;
  const hs = [];
  for (let i = 0; i < n; i++) hs.push({ h: -A + 2 * A * i / (n - 1), inA: true });
  if (cfg.stray) for (const h of cfg.stray) hs.push({ h, inA: false });
  const rays = hs.map((r) => {
    const g = new LineGeometry();
    const l = new Line2(g, lineMat(r.inA ? C[cfg.color ?? "accent"] : C.trace, r.inA ? 2.5 : 2));
    l.renderOrder = 5; scene.add(l);
    return { ...r, g, l };
  });
  const feedG = new LineGeometry();
  const feed = new Line2(feedG, lineMat(C[cfg.color ?? "accent"], 6)); feed.renderOrder = 6; scene.add(feed);

  const down = new THREE.Vector3(0, -1, 0), X = new THREE.Vector3(1, 0, 0);
  const trace = (d, u, h) => {
    // фронт приходит сверху вдоль d; точка входа смещена на h поперёк оси
    const p0 = d.clone().multiplyScalar(-L0).addScaledVector(u, h);
    const b = p0.dot(d), c = p0.lengthSq() - R * R, disc = b * b - c;
    if (disc < 0) return null;
    const p1 = p0.clone().addScaledVector(d, -b + Math.sqrt(disc));         // дальняя точка сферы
    if (-p1.y / R < cosRim) return { pts: [p0, p0.clone().addScaledVector(d, L0 + R)], miss: "over-rim" };
    const nrm = p1.clone().multiplyScalar(-1 / R);
    const r = d.clone().addScaledVector(nrm, -2 * d.dot(nrm));
    // до плоскости раскрыва вторичного (p·d = s) или, если луч туда не идёт, на 30 м
    const rd = r.dot(d), t2 = rd < -1e-6 ? (s - p1.dot(d)) / rd : 30;
    const p2 = p1.clone().addScaledVector(r, Math.max(0, t2));
    const off = p2.clone().sub(d.clone().multiplyScalar(s));                // промах мимо центра раскрыва
    return { pts: [p0, p1, p2], off: off.length() };
  };

  // аналитика для отчёта: каустика R/(2cosθ) и промах краевого луча на раскрыве
  const th = Math.asin(A / R);
  stats.paraxial_focus_m = +(R / 2).toFixed(2);
  stats.edge_ray_cross_m = +(R / (2 * Math.cos(th))).toFixed(2);
  stats.aperture_cap_deg = +(th * 180 / Math.PI).toFixed(1);

  const at = cfg.at ?? 1, dur = cfg.dur ?? 3;
  if (n === 0) { cap.visible = capLine.visible = feed.visible = false; return; }   // только швы чаши
  T.at(0, 1e9, (_, t) => {
    const q = ease.inOut(clamp01((t - at) / dur));
    const d = down.clone().applyQuaternion(node.getWorldQuaternion(new THREE.Quaternion())).normalize();
    const u = new THREE.Vector3().crossVectors(d, X).normalize();
    cap.quaternion.setFromUnitVectors(down, d); capLine.quaternion.copy(cap.quaternion);
    const fade = clamp01((t - at) / .6);
    cap.material.opacity = (cfg.patch ?? .2) * fade; capLine.material.opacity = fade;
    let maxOff = 0;
    for (const r of rays) {
      const tr = trace(d, u, r.h);
      if (!tr) { r.l.visible = false; continue; }
      if (r.inA) maxOff = Math.max(maxOff, tr.off ?? 0);
      // частичная отрисовка: доля q общей длины ломаной
      const segs = tr.pts.slice(1).map((p, k) => p.distanceTo(tr.pts[k]));
      let left = segs.reduce((a, b) => a + b, 0) * q;
      const out = [tr.pts[0]];
      for (let k = 0; k < segs.length && left > 0; k++) {
        const f = Math.min(1, left / segs[k]); left -= segs[k];
        out.push(tr.pts[k].clone().lerp(tr.pts[k + 1], f));
      }
      if (out.length < 2) out.push(tr.pts[0].clone());
      r.g.setPositions(out.flatMap((p) => [p.x, p.y, p.z]));
      r.l.computeLineDistances();
      r.l.visible = q > 0;
      r.l.material.opacity = r.inA ? 1 : .8;
    }
    // от раскрыва вторичного — по оси к приёмнику
    const qf = clamp01((t - at - dur) / .6);
    const a = d.clone().multiplyScalar(s), b = d.clone().multiplyScalar(s + (cfg.receiver - s) * qf);
    feedG.setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
    feed.visible = qf > 0;
    stats.mouth_max_offset_m = +maxOff.toFixed(2);
  }, "linear", -.5);

  if (cfg.optical) buildOptical(ctx, cfg.optical, node);
}

/** Частичная ломаная: доля q общей длины. */
function partial(pts, q) {
  const segs = pts.slice(1).map((p, k) => p.distanceTo(pts[k]));
  let left = segs.reduce((a, b) => a + b, 0) * q;
  const out = [pts[0]];
  for (let k = 0; k < segs.length && left > 0; k++) { out.push(pts[k].clone().lerp(pts[k + 1], Math.min(1, left / segs[k]))); left -= segs[k]; }
  if (out.length < 2) out.push(pts[0].clone());
  return out.flatMap((p) => [p.x, p.y, p.z]);
}

/**
 * Оптический тракт на маятнике: параболическое зеркало D на высоте z (система узла, Sculta Z),
 * фокус f над ним. Лучи параллельны оси маятника (та же точка неба, что у радиотракта).
 * opt: {z, D, f, rays, at, dur, color, start}
 */
function buildOptical(ctx, opt, node) {
  const { scene, T, stats } = ctx;
  const n = opt.rays ?? 7, a = opt.D / 2, z0 = opt.z, f = opt.f, top = z0 + f + (opt.start ?? 22);
  // в системе узла three: Sculta (x, y, z) → (x, z, −y); веер в той же плоскости, что радиолучи (three Z)
  const rays = [];
  for (let i = 0; i < n; i++) {
    const w = -a + 2 * a * i / (n - 1), zm = z0 + w * w / (4 * f);
    const g = new LineGeometry(), l = new Line2(g, lineMat(C[opt.color ?? "accent"], 2.5));
    l.renderOrder = 6; scene.add(l);
    rays.push({ g, l, loc: [new THREE.Vector3(0, top, w), new THREE.Vector3(0, zm, w), new THREE.Vector3(0, z0 + f, 0)] });
  }
  const fp = new THREE.Mesh(new THREE.SphereGeometry(.35, 16, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(C[opt.color ?? "accent"]), transparent: true }));
  fp.renderOrder = 7; scene.add(fp);
  stats.optical_focus_z_m = z0 + f;
  const at = opt.at ?? 1, dur = opt.dur ?? 2.5;
  T.at(0, 1e9, (_, t) => {
    const q = ease.inOut(clamp01((t - at) / dur));
    node.updateMatrixWorld(true);
    for (const r of rays) {
      const pts = r.loc.map((p) => p.clone().applyMatrix4(node.matrixWorld));
      r.g.setPositions(partial(pts, q)); r.l.computeLineDistances(); r.l.visible = q > 0;
    }
    fp.position.set(0, z0 + f, 0).applyMatrix4(node.matrixWorld);
    fp.visible = q > .98;
  }, "linear", -.4);
}
