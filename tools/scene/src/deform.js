// Деформация поворотной параболической антенны под весом при наклоне (иллюстративная модель)
// + лучи, отражённые от деформированного профиля в плоскости разреза. Где соберутся лучи — расчёт.
// Модель прогиба условная (см. ENGINE.md): δ = −amp·sinθ·(0.5ρ⁴ − 0.8·v·ρ²), ρ = r/R, v — координата
// вдоль плоскости наклона (−1 — нижняя кромка). В зените (θ = 0) поверхность идеальна.
import * as THREE from "three";
import { C, lineMat, Line2, LineGeometry } from "./parts.js";
import { clamp01, ease } from "./geom.js";

/**
 * cfg: {node, D, f, zv, amp, scale, lambda_mm, rays, at, dur, start}
 *  amp — прогиб нижней кромки в масштабе кадра (м) при θ = 90°; scale — во сколько раз увеличен
 *  (реальный прогиб = amp / scale); lambda_mm — длина волны для допуска λ/16.
 */
export function buildDeform(ctx, cfg) {
  const { scene, nodes, T, stats } = ctx;
  const node = nodes[cfg.node];
  if (!node) throw new Error(`deform: узла «${cfg.node}» нет`);
  const R = cfg.D / 2, f = cfg.f, zv = cfg.zv, amp = cfg.amp ?? 1;
  const pz = (r) => zv + r * r / (4 * f);
  const delta = (y, xx, th) => {          // y — вдоль плоскости наклона (Sculta), xx — поперёк
    const rho = Math.min(1, Math.hypot(xx, y) / R), v = y / R;
    return -amp * Math.sin(th) * (.5 * rho ** 4 - .8 * v * rho * rho);
  };
  // меши чаши: исходные координаты вершин (локальные three: Sculta (x, y, z) → (x, z, −y))
  const meshes = [];
  node.traverse((o) => { if (o.isMesh && o.geometry) meshes.push({ o, p0: o.geometry.attributes.position.array.slice() }); });
  const th = () => node.rotation.x;

  // профили в плоскости сечения (чуть перед срезом) и лучи
  const X = .08, N = 120;
  const toW = (y, z) => new THREE.Vector3(X, z, -y).applyMatrix4(node.matrixWorld);
  const mk = (color, w, dashed) => {
    const g = new LineGeometry(), m = lineMat(C[color] ?? color, w);
    if (dashed) { m.dashed = true; m.dashSize = 1.2; m.gapSize = .9; }
    const l = new Line2(g, m); l.renderOrder = 6; scene.add(l); return { g, l };
  };
  const ideal = mk("ink-2", 2, true), real = mk("accent", 4);
  const n = cfg.rays ?? 9;
  const rays = Array.from({ length: n }, () => mk("accent", 2));
  const focus = new THREE.Mesh(new THREE.RingGeometry(.7, 1.0, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(C.ink), side: THREE.DoubleSide, transparent: true }));
  focus.renderOrder = 7; scene.add(focus);

  const at = cfg.at ?? 1, dur = cfg.dur ?? 2.5, top = zv + f + (cfg.start ?? 18), zf = zv + f;
  stats.tolerance_mm = cfg.lambda_mm ? +(cfg.lambda_mm / 16).toFixed(3) : undefined;
  stats.real_edge_sag_mm_at_90 = +(1.3 * amp / (cfg.scale ?? 1) * 1000).toFixed(2);

  T.at(0, 1e9, (_, t) => {
    const a = th();
    node.updateMatrixWorld(true);
    // вершины чаши
    for (const m of meshes) {
      const pos = m.o.geometry.attributes.position, arr = pos.array, p0 = m.p0;
      for (let i = 0; i < arr.length; i += 3) arr[i + 1] = p0[i + 1] + delta(-p0[i + 2], p0[i], a);
      pos.needsUpdate = true; m.o.geometry.computeVertexNormals();
    }
    // профили
    const ip = [], rp = [];
    for (let k = 0; k <= N; k++) {
      const y = -R + 2 * R * k / N;
      ip.push(...toW(y, pz(y)).toArray()); rp.push(...toW(y, pz(y) + delta(y, 0, a)).toArray());
    }
    ideal.g.setPositions(ip); ideal.l.computeLineDistances(); real.g.setPositions(rp); real.l.computeLineDistances();
    // лучи: параллельно оси, отражение от деформированного профиля, до фокальной плоскости
    const q = ease.inOut(clamp01((t - at) / dur));
    let spread = 0;
    rays.forEach((r, i) => {
      const y = -R * .92 + 1.84 * R * i / (n - 1), h = 1e-3;
      const z = pz(y) + delta(y, 0, a);
      const s = ((pz(y + h) + delta(y + h, 0, a)) - (pz(y - h) + delta(y - h, 0, a))) / (2 * h);
      const nl = Math.hypot(s, 1), nx = -s / nl, nz = 1 / nl;              // нормаль к профилю
      const dot = -nz, ry = -2 * dot * nx, rz = -1 - 2 * dot * nz;          // d = (0, −1)
      const tt = (zf - z) / rz, yf = y + ry * tt;
      spread = Math.max(spread, Math.abs(yf));
      const pts = [toW(y, top), toW(y, z), toW(yf, zf)];
      const segs = [pts[0].distanceTo(pts[1]), pts[1].distanceTo(pts[2])];
      let left = (segs[0] + segs[1]) * q; const out = [pts[0]];
      for (let k = 0; k < 2 && left > 0; k++) { out.push(pts[k].clone().lerp(pts[k + 1], Math.min(1, left / segs[k]))); left -= segs[k]; }
      if (out.length < 2) out.push(pts[0].clone());
      r.g.setPositions(out.flatMap((p) => [p.x, p.y, p.z])); r.l.computeLineDistances(); r.l.visible = q > 0;
    });
    focus.position.copy(toW(0, zf));
    focus.quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(node.matrixWorld));
    focus.rotateY(Math.PI / 2);
    stats.focal_spread_m = +spread.toFixed(2);
    stats.tilt_deg = +(a * 180 / Math.PI).toFixed(1);
  }, "linear", -.4);
}
