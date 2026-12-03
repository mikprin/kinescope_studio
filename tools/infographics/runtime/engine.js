/* Движок инфографики «Мастерская».
 *
 * Детерминированная анимация: никаких CSS-transition и requestAnimationFrame.
 * Шаблон строит DOM и регистрирует «дорожки» (tracks) — функции от прогресса 0..1.
 * KS.seek(t) применяет все дорожки для момента t, поэтому любой кадр можно
 * отрендерить в любом порядке (render.py снимает скриншот на каждом кадре).
 */
(() => {
  "use strict";
  const W = 1920, H = 1080;
  const SVGNS = "http://www.w3.org/2000/svg";

  // ---------- easing ----------
  const E = {
    linear: p => p,
    out: p => 1 - Math.pow(1 - p, 3),
    inOut: p => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    // «механика»: быстрый старт и жёсткая посадка без отскока
    snap: p => 1 - Math.pow(1 - p, 5),
  };
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, p) => a + (b - a) * p;

  // ---------- состояние ----------
  const S = {
    W, H, E, clamp, lerp,
    tracks: [],
    end: 0,          // конец последней анимации появления
    duration: 0,
    spec: null,
    root: null, under: null, content: null, over: null,
  };

  /** Зарегистрировать дорожку. fn(p, tAbs) вызывается на каждом seek. */
  S.at = (start, dur, fn, ease = "out") => {
    const e = typeof ease === "function" ? ease : E[ease];
    S.tracks.push({ start, dur: Math.max(dur, 1e-6), fn, e });
    S.end = Math.max(S.end, start + dur);
    return start + dur;
  };

  /** Фоновая дорожка (мигание светодиода и т. п.): fn(t) на каждом кадре, длительность не продлевает. */
  S.always = (fn) => { S.tracks.push({ start: 0, dur: 1, fn: (_, t) => fn(t), e: E.linear }); };

  S.seek = (t) => {
    for (const tr of S.tracks) tr.fn(tr.e(clamp((t - tr.start) / tr.dur)), t);
  };

  // ---------- DOM ----------
  S.el = (tag, attrs = {}, parent = null, html = null) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === "class") n.className = v;
      else if (k === "style") n.style.cssText = v;
      else n.setAttribute(k, v);
    }
    if (html != null) n.innerHTML = html;
    if (parent) parent.appendChild(n);
    return n;
  };
  S.sv = (tag, attrs = {}, parent = null) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };

  /** Прямоугольник элемента в координатах кадра 1920×1080. */
  S.rect = (node) => {
    const r = node.getBoundingClientRect(), o = S.root.getBoundingClientRect();
    const k = W / o.width;
    const x = (r.left - o.left) * k, y = (r.top - o.top) * k, w = r.width * k, h = r.height * k;
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2, r: x + w, b: y + h };
  };

  // ---------- текст ----------
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  /** Мини-разметка: **акцент**, `моно`, перевод строки. */
  S.md = (s) => esc(s ?? "")
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<em>$1</em>')
    .replace(/\n/g, "<br>");

  /** Русский формат числа: 3 960 · 0,7 · 8,4 */
  S.fmt = (v, decimals = 0) => {
    const s = Math.abs(v).toFixed(decimals);
    let [i, f] = s.split(".");
    i = i.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    return (v < 0 ? "−" : "") + i + (f ? "," + f : "");
  };
  const decimalsOf = (v) => {
    const s = String(v).replace(",", ".");
    return s.includes(".") ? s.split(".")[1].length : 0;
  };
  /** «~670», «40–50», «0,7» → {prefix, a, b, suffix, dec}; null, если не число. */
  S.parseNum = (v) => {
    if (typeof v === "number") return { prefix: "", a: v, b: null, suffix: "", dec: decimalsOf(v) };
    const m = String(v).match(/^([^\d−-]*)([−-]?[\d\s ]*[.,]?\d+)(?:\s*[–-]\s*(\d+[.,]?\d*))?(.*)$/);
    if (!m) return null;
    const num = x => parseFloat(x.replace(/[\s ]/g, "").replace(",", ".").replace("−", "-"));
    return { prefix: m[1], a: num(m[2]), b: m[3] ? num(m[3]) : null, suffix: m[4], dec: decimalsOf(m[2].replace(/[\s ]/g, "")) };
  };

  // ---------- анимации ----------
  /** Появление снизу. */
  S.rise = (node, t, { dur = .55, dy = 28 } = {}) => S.at(t, dur, p => {
    node.style.opacity = p;
    node.style.transform = `translateY(${(1 - p) * dy}px)`;
  });
  S.fade = (node, t, { dur = .4 } = {}) => S.at(t, dur, p => { node.style.opacity = p; });

  /** Шторка слева направо (clip-path) — для заголовков. */
  S.wipe = (node, t, { dur = .6 } = {}) => S.at(t, dur, p => {
    node.style.clipPath = `inset(-20% ${(1 - p) * 100}% -20% 0)`;
  }, "snap");

  /** Печать по символам, моноширинный «терминал». */
  S.type = (node, t, { cps = 38 } = {}) => {
    const full = node.textContent;
    node.textContent = "";
    const ghost = S.el("span", { class: "ghost" }, null, esc(full)); // держит ширину
    const live = S.el("span");
    node.append(live, ghost);
    return S.at(t, Math.max(full.length / cps, .05), p => {
      const n = Math.round(full.length * p);
      live.textContent = full.slice(0, n);
      ghost.textContent = full.slice(n);
    }, "linear");
  };

  /** Счётчик: «~670», «40–50 ток/с». Возвращает время окончания. */
  S.count = (node, t, value, { dur = 1.1 } = {}) => {
    const n = S.parseNum(value);
    if (!n || !isFinite(n.a)) { node.innerHTML = S.md(String(value)); return S.fade(node, t); }
    const render = p => {
      const a = S.fmt(n.a * p, n.dec);
      const b = n.b != null ? "–" + S.fmt(n.b * p, decimalsOf(n.b)) : "";
      node.textContent = n.prefix + a + b + n.suffix;
    };
    render(1);
    node.style.minWidth = node.getBoundingClientRect().width + "px"; // без «дрожания» ширины
    return S.at(t, dur, p => { render(p); node.style.opacity = p > 0 ? 1 : 0; }, "out");
  };

  /** Прорисовка линии с постоянной скоростью (px/с). */
  S.draw = (path, t, { speed = 1700, dur = null, ease = "out" } = {}) => {
    const len = path.getTotalLength();
    const d = dur ?? Math.max(.25, len / speed);
    path.style.strokeDasharray = `${len} ${len}`;
    return S.at(t, d, p => {
      path.style.strokeDashoffset = len * (1 - p);
      path.style.opacity = p > 0 ? 1 : 0;
    }, ease);
  };

  // ---------- графический словарь ----------
  /**
   * Дорожка печатной платы: ортогональная ломаная со скошенными (45°) углами.
   * points: [[x,y], ...]
   */
  S.tracePath = (pts, chamfer = 18) => {
    // убрать совпадающие точки и точки на прямой — иначе деление на ноль в скосе
    const points = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > .5)
      .filter((p, i, a) => {
        if (i === 0 || i === a.length - 1) return true;
        const [px, py] = a[i - 1], [nx, ny] = a[i + 1];
        return Math.abs((p[0] - px) * (ny - py) - (p[1] - py) * (nx - px)) > .5;
      });
    if (points.length < 2) return "";
    let d = `M${points[0][0]},${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const [px, py] = points[i - 1], [x, y] = points[i], [nx, ny] = points[i + 1];
      const l1 = Math.hypot(x - px, y - py), l2 = Math.hypot(nx - x, ny - y);
      const c = Math.min(chamfer, l1 / 2, l2 / 2);
      const ax = x - (x - px) / l1 * c, ay = y - (y - py) / l1 * c;
      const bx = x + (nx - x) / l2 * c, by = y + (ny - y) / l2 * c;
      d += ` L${ax},${ay} L${bx},${by}`;
    }
    const last = points[points.length - 1];
    return d + ` L${last[0]},${last[1]}`;
  };

  /** Дорожка как SVG-элемент. kind: main | dim | accent | alert */
  S.trace = (points, { kind = "dim", parent = null, chamfer = 18, width = null } = {}) =>
    S.sv("path", { d: S.tracePath(points, chamfer), class: `tr tr-${kind}`, "stroke-width": width }, parent ?? S.under);

  /** Контактная площадка (кольцо, как узлы в логотипе). */
  S.pad = (x, y, { r = 11, kind = "main", parent = null } = {}) =>
    S.sv("circle", { cx: x, cy: y, r, class: `pad pad-${kind}` }, parent ?? S.over);

  /** «Пайка» площадки: кольцо раскрывается, на миг заливается акцентом. */
  S.solder = (c, t, { dur = .35 } = {}) => {
    const r = +c.getAttribute("r");
    return S.at(t, dur, p => {
      c.setAttribute("r", r * E.snap(p));
      c.style.opacity = p > 0 ? 1 : 0;
      c.classList.toggle("hot", p > 0 && p < 1);
    }, "linear");
  };

  /** Маршрут от точки a к точке b: сначала по горизонтали, потом по вертикали (или наоборот). */
  S.route = (a, b, mode = "hv", mid = .5) => {
    if (mode === "hv") return [a, [b[0], a[1]], b];
    if (mode === "vh") return [a, [a[0], b[1]], b];
    if (mode === "hvh") { const mx = lerp(a[0], b[0], mid); return [a, [mx, a[1]], [mx, b[1]], b]; }
    if (mode === "vhv") { const my = lerp(a[1], b[1], mid); return [a, [a[0], my], [b[0], my], b]; }
    return [a, b];
  };

  /** Ножки микросхемы вокруг прямоугольника — мотив логотипа. */
  S.pins = (r, { top = 0, bottom = 0, left = 0, right = 0, len = 22, gap = 34, inset = 10, parent = null } = {}) => {
    const g = S.sv("g", { class: "pins" }, parent ?? S.under);
    const row = (n, fn) => { for (let i = 0; i < n; i++) fn(i - (n - 1) / 2); };
    row(top, k => S.sv("line", { x1: r.cx + k * gap, y1: r.y - inset, x2: r.cx + k * gap, y2: r.y - inset - len }, g));
    row(bottom, k => S.sv("line", { x1: r.cx + k * gap, y1: r.b + inset, x2: r.cx + k * gap, y2: r.b + inset + len }, g));
    row(left, k => S.sv("line", { x1: r.x - inset, y1: r.cy + k * gap, x2: r.x - inset - len, y2: r.cy + k * gap }, g));
    row(right, k => S.sv("line", { x1: r.r + inset, y1: r.cy + k * gap, x2: r.r + inset + len, y2: r.cy + k * gap }, g));
    return g;
  };
  /** Ножки «впаиваются» по одной. */
  S.pinsIn = (g, t, { step = .025 } = {}) => {
    [...g.children].forEach((ln, i) => S.at(t + i * step, .18, p => { ln.style.opacity = p; }, "linear"));
    return t + g.children.length * step + .18;
  };

  /** Размерная линия чертежа между x1 и x2 на высоте y (с выносными линиями от y0). */
  S.dimension = (x1, x2, y, { from1 = null, from2 = null, parent = null } = {}) => {
    const g = S.sv("g", { class: "dim" }, parent ?? S.over);
    if (from1 != null) S.sv("line", { x1: x1, y1: from1, x2: x1, y2: y + 14 }, g);
    if (from2 != null) S.sv("line", { x1: x2, y1: from2, x2: x2, y2: y + 14 }, g);
    const line = S.sv("path", { d: `M${x1},${y} L${x2},${y}`, class: "dim-line" }, g);
    const tick = (x) => S.sv("path", { d: `M${x - 9},${y + 9} L${x + 9},${y - 9}`, class: "dim-tick" }, g);
    tick(x1); tick(x2);
    return { g, line };
  };

  // ---------- иконки ----------
  S.icon = (name, { size = 96, parent = null } = {}) => {
    const def = (window.KS_ICONS || {})[name];
    if (!def) throw new Error(`нет иконки «${name}». Есть: ${Object.keys(window.KS_ICONS || {}).join(", ")}`);
    const s = S.sv("svg", { viewBox: "0 0 64 64", width: size, height: size, class: "icon" }, parent);
    s.innerHTML = def;
    return s;
  };
  /** Иконка рисуется линиями, как дорожки. */
  S.iconIn = (svg, t, { dur = .7 } = {}) => {
    const parts = [...svg.querySelectorAll("path,line,circle,rect,polyline,ellipse")];
    parts.forEach((el) => {
      const len = el.getTotalLength ? el.getTotalLength() : 100;
      el.style.strokeDasharray = `${len} ${len}`;
      S.at(t, dur, p => { el.style.strokeDashoffset = len * (1 - p); }, "out");
    });
    S.at(t, .01, p => { svg.style.opacity = p; }, "linear");
    return t + dur;
  };

  // ---------- общие элементы кадра ----------
  /** Шапка: шифр рисунка (FIG.03) + заголовок + подзаголовок. */
  S.header = (spec, t = 0) => {
    if (!spec.title && !spec.ref) return t;
    const h = S.el("header", { class: "hdr" }, S.content);
    let ref = null;
    if (spec.ref) ref = S.el("div", { class: "ref" }, h, esc(spec.ref));
    const title = spec.title ? S.el("h1", {}, h, S.md(spec.title)) : null;
    const sub = spec.subtitle ? S.el("p", { class: "sub" }, h, S.md(spec.subtitle)) : null;
    S.afterLayout(() => {
      if (!title) return;
      const r = S.rect(title);
      // короткая дорожка от левого края к заголовку
      const y = r.y + r.h / 2;
      const tr = S.trace([[0, y], [r.x - 34, y]], { kind: "dim" });
      const pad = S.pad(r.x - 34 + 0, y, { r: 8, kind: "dim" });
      S.draw(tr, t, { dur: .35 });
      S.solder(pad, t + .3);
    });
    let tt = t + .15;
    if (ref) tt = Math.max(tt, S.type(ref, t + .05));
    if (title) S.wipe(title, t + .2), tt = Math.max(tt, t + .8);
    if (sub) tt = Math.max(tt, S.rise(sub, t + .45));
    return tt;
  };

  /** Подпись источника внизу: чем меряли. Добавляет доверия и «рабочий» вид. */
  S.footer = (spec, t) => {
    if (!spec.source) return;
    const f = S.el("footer", { class: "src" }, S.root, "<span>ИСТОЧНИК</span> " + S.md(spec.source));
    S.fade(f, t);
  };

  const layoutQueue = [];
  /** Код, которому нужны размеры DOM (дорожки, рамки), — после вёрстки всех блоков. */
  S.afterLayout = fn => layoutQueue.push(fn);

  /** Метки времени «at» из spec: секунды от начала карточки или null. */
  S.cue = (spec, i, fallback) => (Array.isArray(spec.at) && spec.at[i] != null ? +spec.at[i] : fallback);

  // ---------- фон ----------
  function background(kind) {
    S.root.dataset.bg = kind;
    if (kind !== "plate") return;
    // макетная плата: шаг 40 px, едва заметно
    const g = S.sv("g", { class: "perf" }, S.under);
    const p = S.sv("pattern", { id: "perf", width: 40, height: 40, patternUnits: "userSpaceOnUse" }, S.under);
    S.sv("circle", { cx: 20, cy: 20, r: 2.2, class: "perf-dot" }, p);
    S.sv("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#perf)" }, g);
    // зерно: статичный шум, чтобы плоская заливка не выглядела «векторной»
    const f = S.sv("filter", { id: "grain", x: 0, y: 0, width: "100%", height: "100%" }, S.under);
    S.sv("feTurbulence", { type: "fractalNoise", baseFrequency: .9, numOctaves: 2, seed: 7, stitchTiles: "stitch" }, f);
    S.sv("feColorMatrix", { type: "matrix", values: "0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .05 0" }, f);
    S.sv("rect", { x: 0, y: 0, width: W, height: H, filter: "url(#grain)" }, g);
  }

  // ---------- загрузка ----------
  S.templates = {};
  S.register = (name, fn) => { S.templates[name] = fn; };

  /**
   * Собрать карточку по spec. Возвращает {duration, end}.
   * Общие поля spec: template, bg (plate|none), region (full|left|right), hold, duration, ref, title, subtitle, source.
   */
  S.load = async (spec) => {
    await document.fonts.ready;
    S.spec = spec;
    S.root = document.getElementById("stage");
    S.root.innerHTML = "";
    S.tracks = []; S.end = 0; layoutQueue.length = 0;
    S.under = S.sv("svg", { class: "layer under", viewBox: `0 0 ${W} ${H}` }, S.root);
    S.content = S.el("div", { class: `content region-${spec.region || "full"} t-${spec.template}` }, S.root);
    S.over = S.sv("svg", { class: "layer over", viewBox: `0 0 ${W} ${H}` }, S.root);
    background(spec.bg || "plate");

    const tpl = S.templates[spec.template];
    if (!tpl) throw new Error(`нет шаблона «${spec.template}». Есть: ${Object.keys(S.templates).join(", ")}`);
    tpl(spec, S);
    await document.fonts.ready;
    for (const fn of layoutQueue) fn();
    S.footer(spec, Math.min(S.end, 1.2));

    const hold = spec.hold ?? 2.5;
    S.duration = spec.duration ?? +(S.end + hold).toFixed(3);
    S.seek(0);
    return { duration: S.duration, end: S.end };
  };

  window.KS = S;
})();
