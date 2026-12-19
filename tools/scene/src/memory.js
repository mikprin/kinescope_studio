// Сцены про массив памяти: shmoo (свип фаза × Vref), ecc (слово On-Die ECC), array (ECS и PPR).
// Всё, что показано числом или цветом, вычисляется (D7).
import { clamp01, ease } from "./geom.js";
import { impaired, trainedPhase, randomBits, rng } from "./timing.js";

const NS = "http://www.w3.org/2000/svg";
const sv = (tag, a, parent) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); parent?.appendChild(e); return e; };
const div = (cls, parent, text, x, y) => { const d = document.createElement("div"); d.className = cls; if (text != null) d.textContent = text; parent.appendChild(d); if (x != null) d.style.transform = `translate(${x}px, ${y}px)`; return d; };
const two = (cls, parent, b, span, x, y) => { const d = div(cls, parent, null, x, y); d.innerHTML = "<b></b><span></span>"; d.querySelector("b").textContent = b; d.querySelector("span").textContent = span; return d; };
const layers = (root) => ({ svg: sv("svg", { class: "layer", width: 1920, height: 1080 }, root), ovl: div("layer ovl", root) });
const fade = (T, at, el, d = .4) => T.at(at, d, (p) => (el.style.opacity = p));

// ---------- shmoo: проходит ли чтение в каждой точке (момент выборки × порог) ----------
// panels[]: {label, sub, dfe, noise, xtalk, ecc: true (слово 136 бит прощает 1 ошибку), at, dur, accent}
export function buildShmoo(root, spec, T) {
  const S = spec.shmoo, N = 48, { svg, ovl } = layers(root);
  const nx = S.cols ?? 33, ny = S.rows ?? 21, word = 136, words = S.words ?? 12;
  const gap = 90, n = S.panels.length, W = Math.min(900, (1696 - gap * (n - 1)) / n), H = S.h ?? 540, top = S.top ?? 330;
  const left = (1920 - (W * n + gap * (n - 1))) / 2, stats = [];
  S.panels.forEach((P, pi) => {
    const ch = { ...(S.channel ?? {}), ...(P.channel ?? {}) }, c0 = trainedPhase(ch, N);
    const bits = randomBits(word * words + 16, P.seed ?? 11), v = impaired(bits, ch, N, P);
    const x0 = left + pi * (W + gap), cw = W / nx, chh = H / ny, pass = [];
    for (let i = 0; i < nx; i++) {
      const ph = c0 + (i / (nx - 1) - .5) * (S.span ?? 1.4);
      pass.push([]);
      for (let j = 0; j < ny; j++) {
        const vref = .98 - j / (ny - 1) * .96;
        let ok = true;
        for (let w = 0; w < words && ok; w++) {
          let e = 0;
          for (let b = 0; b < word; b++) {
            const k = 8 + w * word + b;
            if ((v[Math.round((k + ph) * N)] > vref ? 1 : 0) !== bits[k]) e++;
          }
          if (e > (P.ecc ? 1 : 0)) ok = false;
        }
        pass[i].push(ok);
      }
    }
    // точка выборки: самая далёкая от любой неудачной клетки
    let best = null, bd = 0, open = 0;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      if (!pass[i][j]) continue;
      open++;
      let d = Math.min(i + 1, nx - i, j + 1, ny - j);
      for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) if (!pass[a][b]) d = Math.min(d, Math.hypot(a - i, b - j));
      if (d > bd) { bd = d; best = [i, j]; }
    }
    stats.push({ panel: P.label, open_cells: open, total: nx * ny });
    const at = P.at ?? .8 + pi * .5, dur = P.dur ?? 4;
    const cells = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const ok = pass[i][j];
      cells.push({ i, e: sv("rect", { x: x0 + i * cw + 1.5, y: top + j * chh + 1.5, width: cw - 3, height: chh - 3, fill: ok ? "var(--ink)" : "var(--alert)", opacity: 0 }, svg), o: ok ? .85 : .3 });
    }
    T.at(at, dur, (p) => cells.forEach((c) => c.e.setAttribute("opacity", c.i < p * nx ? c.o : 0)), "linear");
    fade(T, .2, two("tlabel" + (P.accent ? " acc" : ""), ovl, P.label, P.sub ?? "", x0, top - 100));
    const res = two("tresult" + (open ? (P.accent ? " acc" : "") : " bad"), ovl, open ? `${Math.round(open / (nx * ny) * 100)}%` : "окна нет", open ? "точек проходят тест" : "ни одной рабочей точки", x0, top + H + 66);
    fade(T, at + dur + .1, res);
    div("tref", ovl, "момент выборки →", x0, top + H + 14);
    if (best && S.point !== false) {
      const cx = x0 + (best[0] + .5) * cw, cy = top + (best[1] + .5) * chh;
      const g = sv("g", { opacity: 0 }, svg);
      sv("circle", { cx, cy, r: 18, fill: "none", stroke: "var(--accent)", "stroke-width": 6 }, g);
      sv("path", { d: `M${cx - 32},${cy} h64 M${cx},${cy - 32} v64`, stroke: "var(--accent)", "stroke-width": 4 }, g);
      T.at(at + dur + .4, .5, (p) => g.setAttribute("opacity", p));
    }
  });
  const y = div("tref", ovl, "порог Vref ↑", 0, 0);
  y.style.transform = `translate(${left - 46}px, ${top + H}px) rotate(-90deg)`; y.style.transformOrigin = "0 0";
  return { stats };
}

// ---------- ecc: слово 136 бит, код Хэмминга с исправлением одной ошибки ----------
// ecc: {errors: [37, 82], at: [t_err1, t_err2], decode: t, flip: t}  позиции 1..136, проверочные — степени двойки.
export function buildEcc(root, spec, T) {
  const E = spec.ecc, { svg, ovl } = layers(root);
  const N = 136, cols = 17, cw = 96, chh = 56, x0 = (1920 - cols * cw) / 2, top = E.top ?? 340;
  const errs = E.errors, syn = errs.reduce((a, p) => a ^ p, 0);
  const flips = syn >= 1 && syn <= N, healed = errs.length === 1 && syn === errs[0];
  const final = new Set(errs); if (flips) final.has(syn) ? final.delete(syn) : final.add(syn);
  const at = E.at ?? errs.map((_, i) => 1.2 + i * .8), tDec = E.decode ?? at.at(-1) + 1.5, tFlip = E.flip ?? tDec + 2;
  const isPar = (p) => (p & (p - 1)) === 0;
  const cell = {};
  for (let p = 1; p <= N; p++) {
    const x = x0 + ((p - 1) % cols) * cw, y = top + Math.floor((p - 1) / cols) * chh;
    const r = sv("rect", { x: x + 4, y: y + 4, width: cw - 8, height: chh - 8, fill: "var(--bg)", stroke: isPar(p) ? "var(--ink-2)" : "var(--trace-dim)", "stroke-width": isPar(p) ? 3 : 2 }, svg);
    const t = sv("text", { x: x + cw / 2, y: y + chh / 2 + 8, "text-anchor": "middle", "font-family": "var(--mono)", "font-size": 22, fill: "var(--trace)" }, svg);
    t.textContent = p;
    cell[p] = { r, t, x: x + cw / 2, y: y + chh / 2 };
  }
  const paint = (p, fill, ink, stroke) => { cell[p].r.setAttribute("fill", fill); cell[p].r.setAttribute("stroke", stroke); cell[p].t.setAttribute("fill", ink); };
  const touched = [...new Set([...errs, ...(flips ? [syn] : [])])];
  T.at(0, 1e9, (_, t) => {
    for (const p of touched) {
      const i = errs.indexOf(p);
      let bad = i >= 0 && t >= at[i];
      if (p === syn && flips && t >= tFlip) bad = !bad;
      if (bad) paint(p, "var(--alert)", "var(--ink)", "var(--alert)");
      else if (p === syn && flips && t >= tFlip) paint(p, "var(--ink)", "var(--bg)", "var(--ink)");
      else paint(p, "var(--bg)", "var(--trace)", isPar(p) ? "var(--ink-2)" : "var(--trace-dim)");
    }
  }, "linear", 1);
  const bottom = top + 8 * chh;
  fade(T, .3, two("tlabel", ovl, `Слово ${N} бит`, "128 данных + 8 проверочных (обведены)", x0, top - 100));
  const nErr = two("tresult small", ovl, "", "", x0 + 900, top - 90);
  T.at(0, 1e9, (_, t) => {
    const k = t >= tFlip ? final.size : at.filter((a) => t >= a).length;
    nErr.querySelector("b").textContent = k; nErr.querySelector("span").textContent = "неверных бит в слове";
    nErr.style.opacity = t >= at[0] ? 1 : 0;
    nErr.classList.toggle("bad", k > 0);
  }, "linear", 1);
  // луч декодера к биту, на который указывает синдром
  if (flips) {
    const ring = sv("rect", { x: cell[syn].x - cw / 2, y: cell[syn].y - chh / 2, width: cw, height: chh, fill: "none", stroke: "var(--accent)", "stroke-width": 6, opacity: 0 }, svg);
    T.at(tDec, .5, (p) => ring.setAttribute("opacity", p));
  }
  const dec = two("tlabel acc", ovl, errs.length > 1 ? `синдром: ${errs.join(" ⊕ ")} = ${syn}` : `синдром = ${syn}`,
    flips ? `декодер уверен: сломан бит ${syn} — инвертирует его` : "позиции за пределами слова: бит не тронут", x0, bottom + 36);
  fade(T, tDec, dec);
  const out = two("tcallout", ovl, healed ? "ошибка исправлена молча" : `было ${errs.length} ошибки — стало ${final.size}`,
    healed ? "контроллер видит идеальные данные" : "miscorrection: исправный бит испорчен", x0 + 900, bottom + 36);
  if (healed) out.querySelector("b").style.color = "var(--ink)";
  fade(T, tFlip + .3, out);
  return { stats: { errors: errs, syndrome: syn, after: [...final] } };
}

// ---------- array: фоновый скраббинг (ECS) и подмена строки (PPR) ----------
// array: {mode: scrub | repair, seed, errors: 14, sweep: {at, dur}, bad_row, mark_at, remap_at}
export function buildArray(root, spec, T) {
  const A = spec.array, { svg, ovl } = layers(root);
  const rows = 16, cols = 40, cw = A.cw ?? 25, chh = 32, x0 = A.x ?? 112, top = A.top ?? 300, W = cols * cw;
  const rnd = rng(A.seed ?? 5), repair = A.mode === "repair", bad = A.bad_row ?? 6;
  const cells = [];
  for (let r = 0; r < rows + 2; r++) {
    const y = top + r * chh + (r >= rows ? 40 : 0);
    cells.push([]);
    for (let c = 0; c < cols; c++) cells[r].push(sv("rect", { x: x0 + c * cw + 2, y: y + 3, width: cw - 4, height: chh - 6, fill: r >= rows ? "none" : "var(--trace-dim)", stroke: r >= rows ? "var(--trace)" : "none", "stroke-width": 2 }, svg));
  }
  const ry = (r) => top + r * chh + (r >= rows ? 40 : 0);
  fade(T, .2, two("tlabel", ovl, A.label ?? "Банк памяти", A.sub ?? "условный фрагмент массива", x0, top - 96));
  div("tref", ovl, "резерв", x0 - 100, ry(rows));
  const stats = {};
  const side = x0 + W + 70;
  if (!repair) {
    const sw = A.sweep ?? { at: 1, dur: 6 };
    const errs = [], used = new Set();
    while (errs.length < (A.errors ?? 14)) {
      const r = Math.floor(rnd() * rnd() * rows), c = Math.floor(rnd() * cols);
      if (!used.has(r + ":" + c)) { used.add(r + ":" + c); errs.push({ r, c }); }
    }
    const perRow = Array.from({ length: rows }, (_, r) => errs.filter((e) => e.r === r).length);
    const worst = perRow.indexOf(Math.max(...perRow));
    const line = sv("rect", { x: x0 - 10, y: top, width: W + 20, height: chh, fill: "none", stroke: "var(--accent)", "stroke-width": 5 }, svg);
    const cnt = two("tresult small acc", ovl, "0", "исправлено и перезаписано", side, top + 40);
    const reg = two("tlabel", ovl, "MR14–MR20", "регистры прозрачности", side, top + 200);
    const w = two("tlabel", ovl, `строка ${worst}`, `самая проблемная: ${perRow[worst]} ош.`, side, top + 330);
    fade(T, .4, reg);
    if (A.side === false) { reg.remove(); w.remove(); cnt.remove(); }
    T.at(0, 1e9, (_, t) => {
      const p = clamp01((t - sw.at) / sw.dur), pos = p * rows;
      line.setAttribute("y", top + Math.min(rows - 1, Math.floor(pos)) * chh);
      line.style.opacity = p > 0 && p < 1 ? 1 : 0;
      let n = 0;
      for (const e of errs) { const done = pos > e.r + .5; n += done; cells[e.r][e.c].setAttribute("fill", done ? "var(--ink)" : "var(--alert)"); }
      cnt.querySelector("b").textContent = n; cnt.style.opacity = t >= sw.at ? 1 : 0;
      w.style.opacity = clamp01((t - sw.at - sw.dur) / .4);
    }, "linear", 1);
    Object.assign(stats, { fixed: errs.length, worst_row: worst, worst_count: perRow[worst] });
  } else {
    const mark = A.mark_at ?? 2, remap = A.remap_at ?? 5;
    const picks = [...Array(11)].map(() => Math.floor(rnd() * cols));
    const frame = sv("rect", { x: x0 - 8, y: ry(bad), width: W + 16, height: chh, fill: "none", stroke: "var(--alert)", "stroke-width": 5, opacity: 0 }, svg);
    const spare = sv("rect", { x: x0 - 8, y: ry(rows), width: W + 16, height: chh, fill: "none", stroke: "var(--accent)", "stroke-width": 5, opacity: 0 }, svg);
    const path = sv("path", { d: `M${x0 + W + 12},${ry(bad) + chh / 2} h30 V${ry(rows) + chh / 2} h-30`, fill: "none", stroke: "var(--accent)", "stroke-width": 6, "stroke-linejoin": "round" }, svg);
    const len = path.getTotalLength();
    path.setAttribute("stroke-dasharray", len);
    T.at(0, 1e9, (_, t) => {
      picks.forEach((c, i) => cells[bad][c].setAttribute("fill", t >= .8 + i * (mark - .8) / picks.length ? "var(--alert)" : "var(--trace-dim)"));
      frame.setAttribute("opacity", clamp01((t - mark) / .3));
      const p = ease.inOut(clamp01((t - remap) / 1.2));
      path.setAttribute("stroke-dashoffset", len * (1 - p));
      path.style.opacity = p > 0 ? 1 : 0;
      spare.setAttribute("opacity", clamp01((t - remap - 1) / .3));
      cells[rows].forEach((e) => e.setAttribute("fill", t >= remap + 1.2 ? "var(--ink)" : "none"));
      for (const e of cells[bad]) e.style.opacity = 1 - .65 * clamp01((t - remap - 1.2) / .5);
    }, "linear", 1);
    fade(T, mark, two("tcallout", ovl, `строка ${bad}`, "MBIST: стабильно сыплет ошибками", side + 20, ry(bad) - 14));
    fade(T, remap + 1.2, two("tlabel acc", ovl, "резервная строка", "PPR: адрес переключён аппаратно", side + 20, ry(rows) - 14));
    Object.assign(stats, { bad_row: bad });
  }
  return { stats };
}
