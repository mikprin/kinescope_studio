// Жанр «model»: 3D-модель из Sculta (GLB) в стиле канала + перспективная камера по ключам,
// анимация узлов, подписи на 3D-точках и физические накладки (src/optics.js).
// Координаты в спеке — как в Sculta: Z вверх, метры. В three.js: (x, y, z)_sculta → (x, z, −y).
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { C, outline } from "./parts.js";
import { clamp01, ease, lerp } from "./geom.js";
import { buildOptics } from "./optics.js";
import { buildDeform } from "./deform.js";
import { buildSolar } from "./solar.js";

export const S2T = ([x, y, z]) => new THREE.Vector3(x, z, -y);
export const T2S = (v) => [v.x, -v.z, v.y];
const col = (c) => new THREE.Color(C[c] ?? c);
const DEG = Math.PI / 180;

function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.setAttribute("class", cls);
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** Ключи камеры: орбита вокруг target. Между ключами — плавная интерполяция каждого параметра. */
function cameraTrack(keys) {
  const k0 = { azim: -60, elev: 20, dist: 90, target: [0, 0, 0], fov: 35, ...keys[0] };
  const ks = [{ ...k0, at: 0, dur: 0 }];
  for (const k of keys.slice(1)) ks.push({ ...ks[ks.length - 1], ...k, dur: k.dur ?? 2 });
  return (t) => {
    let v = { ...ks[0] };
    for (let i = 1; i < ks.length; i++) {
      const k = ks[i];
      if (t < k.at) break;
      const p = ease.inOut(clamp01((t - k.at) / k.dur));
      v = { azim: lerp(v.azim, k.azim, p), elev: lerp(v.elev, k.elev, p), dist: Math.exp(lerp(Math.log(v.dist), Math.log(k.dist), p)), fov: lerp(v.fov, k.fov, p), target: v.target.map((a, j) => lerp(a, k.target[j], p)) };
    }
    return v;
  };
}

export async function buildModel(root, spec, T, W = 1920, H = 1080) {
  if (!spec.__glb) throw new Error("model: нет GLB — запускайте через render.py (он собирает модель Sculta)");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(spec.quality ?? 2);
  renderer.setSize(W, H);
  renderer.localClippingEnabled = true;
  renderer.domElement.className = "layer";
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.copy(S2T(spec.light ?? [-40, -60, 90]));
  scene.add(sun);

  // ---- GLB от Sculta
  const bin = Uint8Array.from(atob(spec.__glb), (c) => c.charCodeAt(0)).buffer;
  const gltf = await new GLTFLoader().parseAsync(bin, "");
  const nodes = {};
  gltf.scene.traverse((o) => { if (o.name) nodes[o.name] ??= o; });
  scene.add(gltf.scene);

  // ---- стиль частей: заливка (токен), контур (токен, толщина, порог угла рёбер), скрыть
  const style = spec.model.parts ?? {};
  const styleOf = (name) => {
    for (const [k, v] of Object.entries(style)) if (k === name || (k.endsWith("*") && name.startsWith(k.slice(0, -1)))) return v;
    return {};
  };
  const meshes = [];
  const raw = []; gltf.scene.traverse((o) => o.isMesh && raw.push(o));
  raw.forEach((o) => {
    let part = o; while (part.parent && part.parent !== gltf.scene) part = part.parent;
    const st = styleOf(part.name || o.name);
    if (st.hide) { o.visible = false; return; }
    o.material = new THREE.MeshLambertMaterial({ color: col(st.fill ?? "body"), transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: st.double ? THREE.DoubleSide : THREE.FrontSide });
    if (st.line) o.add(outline(o.geometry, C[st.line] ?? st.line, st.lw ?? 2, st.angle ?? 30));
    meshes.push({ o, name: part.name });
  });

  // ---- анимация узлов: поворот вокруг их опорной точки (pivot в Sculta), градусы в осях Sculta
  const anims = spec.animate ?? [];
  const rotOf = {};
  for (const a of anims) for (const nm of [].concat(a.node)) {   // node — имя или список узлов, поворачиваемых вместе
    if (!nodes[nm]) throw new Error(`animate: узла «${nm}» нет в модели (есть: ${Object.keys(nodes).join(", ")})`);
    (rotOf[nm] ??= [{ at: 0, dur: 0, rot: a.from ?? [0, 0, 0] }]).push({ at: a.at, dur: a.dur ?? 2, rot: a.rot });
  }
  T.at(0, 1e9, (_, t) => {
    for (const [name, ks] of Object.entries(rotOf)) {
      let r = ks[0].rot;
      for (const k of ks.slice(1)) if (t >= k.at) { const p = ease.inOut(clamp01((t - k.at) / k.dur)); r = r.map((a, j) => lerp(a, k.rot[j], p)); }
      // оси Sculta → three: X→X, Y→−Z, Z→Y
      nodes[name].rotation.set(r[0] * DEG, r[2] * DEG, -r[1] * DEG, "XYZ");
      nodes[name].updateMatrixWorld(true);
    }
  }, "linear", -2);

  // ---- камера
  const cam = new THREE.PerspectiveCamera(35, W / H, .5, 2000);
  const track = cameraTrack(spec.camera ?? [{}]);
  T.at(0, 1e9, (_, t) => {
    const v = track(t), tg = S2T(v.target);
    const a = v.azim * DEG, e = v.elev * DEG;
    cam.position.copy(tg).add(S2T([Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)]).multiplyScalar(v.dist));
    cam.up.set(0, 1, 0); cam.fov = v.fov; cam.lookAt(tg);
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  }, "linear", -1);

  // ---- сборка: проявление частей по порядку
  const build = spec.build ?? { at: 0, dur: 0 };
  const order = build.order ?? [];
  for (const m of meshes) {
    const i = order.findIndex((k) => k === m.name || (k.endsWith("*") && m.name.startsWith(k.slice(0, -1))));
    const t0 = build.at + (i < 0 ? 0 : build.dur * i / Math.max(1, order.length));
    T.at(t0, .5, (q) => { m.o.material.opacity = q; m.o.children.forEach((c) => c.material && (c.material.opacity = q)); m.o.visible = q > 0; }, "out");
  }

  const project = (v) => { const p = v.clone().project(cam); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H, p.z]; };
  // разрез: накладки (швы, пятна) обрезаются той же плоскостью, что и модель. cutaway: [nx, ny, nz] — убранная сторона
  const clip = spec.cutaway ? [new THREE.Plane(S2T(spec.cutaway).multiplyScalar(-1).normalize(), 0)] : [];
  const ovl = el("div", "layer ovl", root);
  const ctx = { scene, cam, nodes, T, spec, project, S2T, T2S, clip, ovl, stats: {} };

  // ---- физические накладки
  if (spec.optics) buildOptics(ctx, spec.optics);
  if (spec.deform) buildDeform(ctx, spec.deform);
  if (spec.solar) buildSolar(ctx, spec.solar);

  // ---- подписи: точка в 3D (мировая или в системе узла) → выноска со смещением dx, dy
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "layer"); svg.setAttribute("width", W); svg.setAttribute("height", H);
  ovl.appendChild(svg);
  const items = (spec.labels ?? []).map((L) => {
    const d = el("div", "lbl callout" + (L.accent ? " acc" : ""), ovl);
    el("b", "", d, L.text);
    if (L.sub) el("span", "", d, L.sub);
    const NS = "http://www.w3.org/2000/svg";
    const path = document.createElementNS(NS, "path"); path.setAttribute("class", "leader" + (L.accent ? " acc" : "")); svg.appendChild(path);
    const ring = document.createElementNS(NS, "circle"); ring.setAttribute("class", "leader-pad" + (L.accent ? " acc" : "")); ring.setAttribute("r", 7); svg.appendChild(ring);
    return { L, d, path, ring };
  });
  T.at(0, 1e9, (_, t) => {
    for (const it of items) {
      const { L } = it;
      const q = ease.out(clamp01((t - (L.at ?? 0)) / .4)) * (L.until == null ? 1 : 1 - clamp01((t - L.until) / .4));
      const p = S2T(L.point);
      if (L.node) p.applyMatrix4(nodes[L.node].matrixWorld);
      const [ax, ay] = project(p);
      const w = it.w ??= it.d.offsetWidth, h = it.h ??= it.d.offsetHeight;
      const dx = L.dx ?? 0, dy = L.dy ?? -120;
      // подпись выровнена к линии: слева/справа от неё в зависимости от знака dx
      const lx = ax + dx, ly = ay + dy;
      const x = dx < 0 ? lx - w : dx > 0 ? lx : lx - w / 2, y = dy < 0 ? ly - h - 8 : ly + 8;
      it.d.style.transform = `translate(${x}px, ${y}px)`;
      it.d.style.opacity = q;
      const ex = dx === 0 ? lx : lx;
      it.path.setAttribute("d", `M${ax},${ay} L${ex},${ly}` + (dx !== 0 ? ` L${ex + (dx < 0 ? -Math.min(w, 60) : Math.min(w, 60))},${ly}` : ""));
      it.ring.setAttribute("cx", ax); it.ring.setAttribute("cy", ay);
      it.path.style.opacity = it.ring.style.opacity = q;
    }
  }, "linear", 1);

  return { render: () => renderer.render(scene, cam), stats: ctx.stats, nodes: Object.keys(nodes) };
}
