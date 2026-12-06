// Геометрия ломаных на плоскости платы (мм, y вниз как на виде сверху).

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp01 = (x) => Math.max(0, Math.min(1, x));
export const ease = {
  linear: (p) => p,
  out: (p) => 1 - Math.pow(1 - p, 3),          // резкий старт, мягкая посадка
  inOut: (p) => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
};

/** Убрать повторы и точки на прямой. */
export function simplify(pts) {
  const a = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-3);
  return a.filter((p, i) => {
    if (i === 0 || i === a.length - 1) return true;
    const [px, py] = a[i - 1], [nx, ny] = a[i + 1];
    return Math.abs((p[0] - px) * (ny - py) - (p[1] - py) * (nx - px)) > 1e-4;
  });
}

/** Скосы 45° на изломах ортогональной ломаной (дорожка платы). */
export function chamfer(pts, c = 1.5) {
  const p = simplify(pts);
  if (p.length < 3) return p;
  const out = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const [px, py] = p[i - 1], [x, y] = p[i], [nx, ny] = p[i + 1];
    const l1 = Math.hypot(x - px, y - py), l2 = Math.hypot(nx - x, ny - y);
    const k = Math.min(c, l1 / 2, l2 / 2);
    out.push([x - (x - px) / l1 * k, y - (y - py) / l1 * k], [x + (nx - x) / l2 * k, y + (ny - y) / l2 * k]);
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Параллельная ломаная со смещением d (митровые стыки) — для шин из нескольких дорожек. */
export function offset(pts, d) {
  const p = simplify(pts);
  const n = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); return [-dy / l, dx / l]; };
  return p.map((q, i) => {
    if (i === 0) { const m = n(p[0], p[1]); return [q[0] + m[0] * d, q[1] + m[1] * d]; }
    if (i === p.length - 1) { const m = n(p[i - 1], p[i]); return [q[0] + m[0] * d, q[1] + m[1] * d]; }
    const a = n(p[i - 1], q), b = n(q, p[i + 1]);
    let mx = a[0] + b[0], my = a[1] + b[1];
    const ml = Math.hypot(mx, my); mx /= ml; my /= ml;
    const s = d / Math.max(.3, mx * a[0] + my * a[1]);
    return [q[0] + mx * s, q[1] + my * s];
  });
}

export const length = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

/** Точка на ломаной по длине дуги s. */
export function pointAt(pts, s) {
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (s <= l || i === pts.length - 1) {
      const t = l ? clamp01(s / l) : 0;
      return [lerp(pts[i - 1][0], pts[i][0], t), lerp(pts[i - 1][1], pts[i][1], t)];
    }
    s -= l;
  }
  return pts[pts.length - 1];
}

/** Нарезать ломаную на отрезки не длиннее step: нужно для прорисовки по drawRange. */
export function resample(pts, step = .5) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([lerp(ax, bx, k / n), lerp(ay, by, k / n)]);
  }
  return out;
}

/** Середина самого длинного отрезка — место для подписи ребра. */
export function longestMid(pts) {
  let best = null, bl = -1;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (l > bl) { bl = l; best = [(pts[i][0] + pts[i - 1][0]) / 2, (pts[i][1] + pts[i - 1][1]) / 2, pts[i][0] === pts[i - 1][0] ? "v" : "h"]; }
  }
  return best;
}

/** Выпуклая оболочка точек [[x,y]] (монотонная цепочка). */
export function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Пересекаются ли два выпуклых многоугольника (SAT). margin > 0 требует зазор. */
export function overlap(A, B, margin = 0) {
  for (const P of [A, B]) for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const nx = b[1] - a[1], ny = a[0] - b[0], l = Math.hypot(nx, ny) || 1;
    const pr = (Q) => Q.map((q) => (q[0] * nx + q[1] * ny) / l);
    const pa = pr(A), pb = pr(B);
    if (Math.max(...pa) + margin < Math.min(...pb) || Math.max(...pb) + margin < Math.min(...pa)) return false;
  }
  return true;
}
export const rectPoly = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Прямоугольник текста маркировки на крышке, мм [x0, y0, x1, y1] — повторяет parts.js → marking(). */
export function markRect(p) {
  if (!p.mark) return null;
  const W = p.pkg === "bga" ? p.w - .9 : p.w - .2, D = p.pkg === "bga" ? p.h - .9 : p.h - .2;
  const fs = Math.min(D * .42, W / Math.max(2.2, p.mark.length * .66));
  const hw = Math.min(W, p.mark.length * .62 * fs) / 2 + fs * .08, hh = fs * .40;
  return [p.x - hw, p.y - hh, p.x + hw, p.y + hh];
}

/**
 * Якорь выноски на крышке: середина полосы между маркировкой и краем крышки,
 * обращённым к выноске (top — дальний край, y меньше; bottom — ближний).
 * Возвращает [sx, sy, r] — экранную точку и радиус кольца, который помещается в полосу.
 */
export function lidAnchor(p, side, z, project, u = 0) {
  const m = markRect(p), x = p.x + u * p.w * .35;   // u ∈ [-1, 1] — сдвиг вдоль края крышки
  const [sx, sc] = project(x, p.y, z);
  if (!m) return [sx, sc, 8];
  const [, e] = project(x, side === "top" ? p.y - p.h / 2 : p.y + p.h / 2, z);
  const [, i] = project(x, side === "top" ? m[1] : m[3], z);
  return [sx, ...ringBetween(e, i)];
}

/**
 * Кольцо между краем крышки e и краем маркировки i (экранные y): по середине полосы,
 * а если полоса уже кольца — сдвинуто наружу за край ровно настолько, чтобы не задеть маркировку.
 */
export function ringBetween(e, i) {
  const gap = Math.abs(e - i), dir = Math.sign(i - e) || 1;
  if (gap >= 16) return [(e + i) / 2, Math.min(8, gap / 2 - 2)];
  const r = 5;
  return [e + dir * (gap - r - 2), r];
}

/** Точка внутри выпуклого многоугольника (любой обход). */
export function inPoly(P, x, y) {
  let s = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c !== 0) { if (s === 0) s = Math.sign(c); else if (Math.sign(c) !== s) return false; }
  }
  return true;
}

/** Доля прямоугольника, закрытая многоугольниками (выборка сеткой nx × ny). */
export function coverage(r, polys, nx = 16, ny = 5) {
  let hit = 0;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const x = r[0] + (i + .5) * (r[2] - r[0]) / nx, y = r[1] + (j + .5) * (r[3] - r[1]) / ny;
    if (polys.some((P) => inPoly(P, x, y))) hit++;
  }
  return hit / (nx * ny);
}

/** Пересекаются ли отрезки ab и cd (касание концами не считается). */
export function segX(a, b, c, d) {
  const cr = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Отрезок ab задевает прямоугольник r = [x0, y0, x1, y1]. */
export function segRect(a, b, r) {
  const inside = (p) => p[0] > r[0] && p[0] < r[2] && p[1] > r[1] && p[1] < r[3];
  if (inside(a) || inside(b)) return true;
  const c = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
  return c.some((p, i) => segX(a, b, p, c[(i + 1) % 4]));
}

/** Отрезок ab задевает выпуклый многоугольник P. */
export function segPoly(a, b, P) {
  if (inPoly(P, ...a) || inPoly(P, ...b)) return true;
  return P.some((p, i) => segX(a, b, p, P[(i + 1) % P.length]));
}
