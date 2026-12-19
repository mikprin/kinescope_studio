/* Шаблоны карточек. Каждый: KS.register(имя, (spec, S) => { строим DOM; регистрируем анимации }).
 * Поля spec каждого шаблона описаны в tools/infographics/TEMPLATES.md.
 * Время в spec — секунды от начала карточки. Поле `at` (массив) — ручные метки появления
 * элементов, чтобы попасть в слово закадра; без него элементы идут с шагом по умолчанию. */
(() => {
  "use strict";
  const S = window.KS;
  const R = S.register;
  const md = S.md;
  const W = S.W;

  // ======================================================================
  // chapter — титр главы
  // ======================================================================
  R("chapter", (spec) => {
    const box = S.el("div", { class: "ch" }, S.content);
    const n = spec.num != null ? String(spec.num).padStart(2, "0") : null;
    const label = S.el("div", { class: "label ch-label" }, box, (spec.label || "Глава") + (n ? " " + n : ""));
    const title = S.el("h1", { class: "ch-title" }, box, md(spec.title));
    const kicker = spec.kicker ? S.el("p", { class: "ch-kicker" }, box, md(spec.kicker)) : null;
    const big = n ? S.el("div", { class: "ch-big" }, S.root, n) : null;

    S.afterLayout(() => {
      const rl = S.rect(label), rt = S.rect(title);
      const t1 = S.trace([[-20, rl.cy], [rl.x - 40, rl.cy]], { kind: "accent" });
      const p1 = S.pad(rl.x - 40, rl.cy, { kind: "accent" });
      const yb = rt.b + 30, xk = Math.min(rt.r + 90, W - 260);
      const t2 = S.trace([[rt.x, yb], [xk, yb], [xk + 56, yb + 56], [W + 20, yb + 56]], { kind: "dim" });
      const p2 = S.pad(rt.x, yb, { r: 9, kind: "main" });
      S.draw(t1, 0, { dur: .45 });
      S.solder(p1, .4);
      S.solder(p2, .85);
      S.draw(t2, .9, { speed: 2400 });
    });
    S.type(label, .45);
    S.wipe(title, .6, { dur: .7 });
    if (kicker) S.rise(kicker, 1.1);
    if (big) S.fade(big, .3, { dur: 1 });
  });

  // ======================================================================
  // statement — крупная фраза / афоризм
  // ======================================================================
  R("statement", (spec) => {
    const box = S.el("div", { class: "st" }, S.content);
    const kicker = spec.kicker ? S.el("div", { class: "label st-kicker" }, box, md(spec.kicker)) : null;
    const lines = (Array.isArray(spec.text) ? spec.text : String(spec.text).split("\n"));
    const ls = lines.map(l => S.el("div", { class: "st-line" }, box, md(l)));
    let t = 0;
    if (kicker) t = S.type(kicker, 0);
    ls.forEach((l, i) => S.wipe(l, S.cue(spec, i, t + .1 + i * .55), { dur: .65 }));
    S.afterLayout(() => {
      const r0 = S.rect(ls[0]);
      const x = r0.x - 48;
      const rb = S.rect(ls[ls.length - 1]);
      const tr = S.trace([[x, -20], [x, rb.b]], { kind: "dim" });
      const p = S.pad(x, rb.b, { r: 9, kind: "accent" });
      S.draw(tr, 0, { dur: .6 });
      S.solder(p, .55);
    });
    if (spec.caption) S.rise(S.el("p", { class: "st-cap" }, box, md(spec.caption)), S.end + .2);
  });

  // ======================================================================
  // list — пункты по одному, слева общая шина
  // ======================================================================
  R("list", (spec) => {
    let t = S.header(spec, 0);
    const ul = S.el("div", { class: "ls" }, S.content);
    const items = spec.items.map((it, i) => {
      const o = typeof it === "string" ? { text: it } : it;
      const row = S.el("div", { class: "ls-row" + (spec.highlight === i ? " hl" : "") }, ul);
      S.el("div", { class: "ls-num num" }, row, String(i + 1).padStart(2, "0"));
      const body = S.el("div", { class: "ls-body" }, row);
      S.el("div", { class: "ls-text" }, body, md(o.text));
      if (o.sub) S.el("div", { class: "ls-sub" }, body, md(o.sub));
      return { row, at: S.cue(spec, i, t + .2 + i * (spec.step ?? .7)) };
    });
    items.forEach(({ row, at }, i) => {
      S.rise(row, at);
      if (spec.focus) {
        const next = items[i + 1]?.at;
        if (next != null) S.at(next, .35, p => { row.style.filter = `brightness(${1 - .5 * p})`; });
      }
    });
    S.afterLayout(() => {
      const hr = S.rect(S.content.querySelector(".hdr") || ul);
      const nums = items.map(({ row }) => S.rect(row.querySelector(".ls-num")));
      const x = nums[0].x - 56;
      let prevY = S.content.querySelector(".hdr") ? hr.b + 14 : nums[0].cy - 60;
      items.forEach(({ at }, i) => {
        const y = nums[i].cy;
        const seg = S.trace([[x, prevY], [x, y]], { kind: "dim" });
        const stub = S.trace([[x, y], [nums[i].x - 18, y]], { kind: spec.highlight === i ? "accent" : "dim" });
        const pad = S.pad(x, y, { kind: spec.highlight === i ? "accent" : "main" });
        S.draw(seg, at - .25, { dur: .25, ease: "linear" });
        S.solder(pad, at);
        S.draw(stub, at + .05, { dur: .2 });
        prevY = y;
      });
    });
  });

  // ======================================================================
  // bars — сравнение величин + размерная линия «×13»
  // ======================================================================
  R("bars", (spec) => {
    let t = S.header(spec, 0);
    const vals = spec.items.map(it => S.parseNum(it.value).a);
    const max = spec.max ?? Math.max(...vals);
    const wrap = S.el("div", { class: "bars" }, S.content);
    const rows = spec.items.map((it, i) => {
      const row = S.el("div", { class: "bar-row" }, wrap);
      const head = S.el("div", { class: "bar-head" }, row);
      S.el("div", { class: "bar-label" }, head, md(it.label));
      if (it.note) S.el("div", { class: "bar-note" }, head, md(it.note));
      const track = S.el("div", { class: "bar-track" }, row);
      const tone = it.tone || (i === 0 ? "ink" : "dim");
      const bar = S.el("div", { class: `bar bar-${tone}` }, track);
      const val = S.el("div", { class: "bar-val" }, track);
      const num = S.el("span", { class: "num" }, val);
      if (spec.unit) S.el("span", { class: "unit" }, val, " " + md(spec.unit));
      return { row, bar, val, num, frac: vals[i] / max, at: S.cue(spec, i, t + .1 + i * .45), value: it.value };
    });
    const dur = 1.2;
    rows.forEach(r => {
      S.rise(r.row, r.at, { dur: .35, dy: 12 });
      S.at(r.at + .15, dur, p => {
        const w = Math.max(r.frac * p, .004) * 100;
        r.bar.style.width = w + "%";
        r.val.style.left = w + "%";
        r.val.style.opacity = p > 0 ? 1 : 0;
      }, "inOut");
      S.count(r.num, r.at + .15, r.value, { dur });
    });
    t = Math.max(...rows.map(r => r.at)) + .15 + dur;

    // линейка
    if (spec.axis !== false) {
      const axis = S.el("div", { class: "axis" }, wrap);
      const step = niceStep(max);
      for (let v = 0; v <= max * 1.0001; v += step) {
        const tk = S.el("div", { class: "tick", style: `left:${v / max * 100}%` }, axis);
        S.el("span", {}, tk, S.fmt(v));
      }
      S.fade(axis, rows[0].at + .1);
    }

    if (spec.ratio) {
      S.afterLayout(() => {
        const i0 = vals.indexOf(Math.min(...vals)), i1 = vals.indexOf(Math.max(...vals));
        const tr = S.rect(rows[0].row.querySelector(".bar-track"));
        const lastTrack = S.rect(rows[rows.length - 1].row.querySelector(".bar-track"));
        const x0 = tr.x + tr.w * rows[i0].frac, x1 = tr.x + tr.w * rows[i1].frac;
        const y = lastTrack.b + 64;
        const top0 = S.rect(rows[i0].row.querySelector(".bar-track")).b + 6;
        const top1 = S.rect(rows[i1].row.querySelector(".bar-track")).b + 6;
        const dim = S.dimension(x0, x1, y, { from1: top0, from2: top1 });
        const ratio = vals[i1] / vals[i0];
        const text = typeof spec.ratio === "string" ? spec.ratio : "×" + S.fmt(ratio, ratio < 10 ? 1 : 0);
        const lab = S.el("div", { class: "dim-label num", style: `left:${(x0 + x1) / 2}px; top:${y + 14}px` }, S.root, S.md(text));
        if (spec.ratio_note) S.el("div", { class: "dim-note" }, lab, md(spec.ratio_note));
        S.fade(dim.g, t + .1, { dur: .2 });
        S.draw(dim.line, t + .1, { dur: .5 });
        S.rise(lab, t + .45, { dy: 10 });
      });
    }
  });

  function niceStep(max) {
    const raw = max / 5, p = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = raw / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  }

  // ======================================================================
  // table — таблица, опционально со встроенными полосами
  // ======================================================================
  R("table", (spec) => {
    let t = S.header(spec, 0);
    const cols = spec.columns.map(c => (typeof c === "string" ? { title: c } : c));
    const barCol = spec.bar;
    const n = cols.length + (barCol != null ? 1 : 0);
    const grid = S.el("div", { class: "tbl", style: `grid-template-columns: ${spec.widths || cols.map((c, i) => i === 0 ? "minmax(320px,auto)" : "auto").join(" ") + (barCol != null ? " 1fr" : "")}` }, S.content);
    const head = cols.map((c, i) => S.el("div", { class: "th" + (c.align === "right" || i > 0 ? " r" : "") }, grid, md(c.title)));
    if (barCol != null) S.el("div", { class: "th" }, grid, "");
    const nums = spec.rows.map(r => S.parseNum(r[barCol] ?? "")?.a ?? 0);
    const max = Math.max(...nums, 1e-9);
    const hl = [].concat(spec.highlight ?? []);
    const rows = spec.rows.map((r, ri) => {
      const cells = r.map((v, ci) => {
        const isNum = ci > 0 && S.parseNum(v) && !/[a-zа-я]{3,}/i.test(String(v));
        const c = S.el("div", { class: "td" + (ci > 0 ? " r" : "") + (isNum ? " num" : "") + (hl.includes(ri) ? " hl" : "") }, grid);
        c._v = v; c._num = isNum;
        if (!isNum) c.innerHTML = md(String(v));
        return c;
      });
      let bar = null;
      if (barCol != null) {
        const cell = S.el("div", { class: "td bar-cell" + (hl.includes(ri) ? " hl" : "") }, grid);
        bar = S.el("div", { class: "mini-bar" }, cell);
      }
      return { cells, bar, frac: nums[ri] / max, at: S.cue(spec, ri, t + .35 + ri * .45) };
    });
    head.forEach(h => S.fade(h, t));
    rows.forEach(r => {
      r.cells.forEach((c, ci) => {
        if (c._num) S.count(c, r.at + .05 * ci, c._v, { dur: .8 });
        else S.rise(c, r.at + .05 * ci, { dy: 14 });
      });
      if (r.bar) S.at(r.at + .1, .9, p => { r.bar.style.width = Math.max(r.frac * p * 100, .5) + "%"; }, "inOut");
    });
    S.afterLayout(() => {
      const g = S.rect(grid);
      const hb = S.rect(head[0]).b + 14;
      const line = S.trace([[g.x, hb], [g.r, hb]], { kind: "dim" });
      S.draw(line, t, { dur: .5 });
      hl.forEach(ri => {
        const rc = S.rect(rows[ri].cells[0]);
        const p = S.pad(g.x - 34, rc.cy, { r: 9, kind: "accent" });
        S.solder(p, rows[ri].at + .2);
      });
    });
  });

  // ======================================================================
  // formula — формула с выносками-пояснениями
  // ======================================================================
  R("formula", (spec) => {
    let t = S.header(spec, 0);
    const box = S.el("div", { class: "fx" }, S.content);
    const row = S.el("div", { class: "fx-row" }, box);
    const terms = spec.terms.map(tm => {
      if (tm.op) return { op: true, el: S.el("span", { class: "fx-op" }, row, md(tm.op)) };
      return { el: S.el("span", { class: "fx-term" + (tm.accent ? " acc" : "") }, row, md(tm.t)), note: tm.note };
    });
    const notesLayer = S.el("div", { class: "fx-notes" }, box);
    let ex = null;
    if (spec.example) ex = S.el("div", { class: "fx-ex" }, box, md(spec.example));

    let k = 0;
    terms.forEach((tm, i) => S.rise(tm.el, t + .1 + i * .12, { dy: 18 }));
    t = t + .1 + terms.length * .12 + .3;
    const noteTimes = [];
    S.afterLayout(() => {
      let depth = 0;
      terms.forEach((tm) => {
        if (tm.op || !tm.note) return;
        const r = S.rect(tm.el);
        const y0 = r.b + 6, dy = depth % 2 ? 150 : 64;
        depth++;
        const ul = S.trace([[r.x + 6, y0], [r.r - 6, y0]], { kind: "main" });
        const lead = S.trace([[r.cx, y0], [r.cx, y0 + dy]], { kind: "dim" });
        const p = S.pad(r.cx, y0 + dy, { r: 8, kind: "dim" });
        const note = S.el("div", { class: "fx-note", style: `left:${r.cx}px; top:${y0 + dy + 18}px` }, S.root, md(tm.note));
        const at = S.cue(spec, k++, t + k * .45);
        noteTimes.push(at);
        S.draw(ul, at, { dur: .3 });
        S.draw(lead, at + .2, { dur: .2 });
        S.solder(p, at + .35);
        S.rise(note, at + .4, { dy: 10 });
      });
      if (ex) S.type(ex, Math.max(t, ...noteTimes) + .9, { cps: 34 });
    });
  });

  // ======================================================================
  // cards — 1–3 «микросхемы» со спецификацией и главной цифрой
  // ======================================================================
  R("cards", (spec) => {
    let t = S.header(spec, 0);
    const wrap = S.el("div", { class: "cards n" + spec.cards.length }, S.content);
    const cards = spec.cards.map((c, i) => {
      const el = S.el("div", { class: "card" + (c.tone ? " tone-" + c.tone : "") }, wrap);
      const inner = S.el("div", { class: "card-in" }, el);
      if (c.tag) S.el("div", { class: "label card-tag" }, inner, md(c.tag));
      S.el("div", { class: "card-name" }, inner, md(c.name));
      if (c.rows) {
        const dl = S.el("div", { class: "card-rows" }, inner);
        c.rows.forEach(([k2, v]) => { S.el("div", { class: "k" }, dl, md(k2)); S.el("div", { class: "v" }, dl, md(v)); });
      }
      let num = null;
      if (c.metric) {
        const m = S.el("div", { class: "card-metric" }, inner);
        num = S.el("span", { class: "num" }, m);
        if (c.metric.unit) S.el("span", { class: "unit" }, m, " " + md(c.metric.unit));
        if (c.metric.note) S.el("div", { class: "card-mnote" }, inner, md(c.metric.note));
      }
      return { el, inner, num, c, at: S.cue(spec, i, t + .1 + i * .55) };
    });
    S.afterLayout(() => {
      cards.forEach(({ el, inner, num, c, at }) => {
        const r = S.rect(el);
        const kind = c.tone === "dim" ? "dim" : c.tone === "alert" ? "alert" : "main";
        const frame = S.sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 14, class: "tr tr-" + kind }, S.under);
        const pins = S.pins(r, { top: Math.floor(r.w / 64), bottom: Math.floor(r.w / 64), gap: 48, len: 20, inset: 14 });
        if (kind === "dim") pins.classList.add("dim");
        S.draw(frame, at, { dur: .7 });
        S.pinsIn(pins, at + .35);
        S.rise(inner, at + .4, { dy: 16 });
        if (num) S.count(num, at + .7, c.metric.value, { dur: 1 });
      });
    });
  });

  // ======================================================================
  // stat — одна большая цифра или «было → стало»
  // ======================================================================
  R("stat", (spec) => {
    let t = S.header(spec, 0);
    const box = S.el("div", { class: "stat" }, S.content);
    const block = (o, cls) => {
      const b = S.el("div", { class: "stat-b " + cls }, box);
      const line = S.el("div", { class: "stat-v" }, b);
      const num = S.el("span", { class: "num" }, line);
      if (o.unit) S.el("span", { class: "unit" }, line, " " + md(o.unit));
      if (o.label) S.el("div", { class: "stat-l" }, b, md(o.label));
      return { b, num, o };
    };
    if (!spec.to) {
      const a = block(spec.from || spec, "solo acc");
      S.rise(a.b, t + .1);
      S.count(a.num, t + .1, a.o.value, { dur: 1.3 });
      if (spec.caption) S.rise(S.el("p", { class: "stat-cap" }, box, md(spec.caption)), t + 1.2);
      return;
    }
    const a = block(spec.from, "from");
    const gap = S.el("div", { class: "stat-gap" }, box);
    const b = block(spec.to, "to acc");
    const va = S.parseNum(spec.from.value).a, vb = S.parseNum(spec.to.value).a;
    const factor = spec.factor ?? ("×" + S.fmt(Math.max(va, vb) / Math.min(va, vb), 1));
    const fl = S.el("div", { class: "stat-f" }, gap);
    S.el("div", { class: "num" }, fl, md(factor));
    if (spec.factor_label) S.el("div", { class: "label" }, fl, md(spec.factor_label));

    const ta = S.cue(spec, 0, t + .1), tb = S.cue(spec, 1, ta + 1.4);
    S.rise(a.b, ta); S.count(a.num, ta, spec.from.value, { dur: 1 });
    S.rise(b.b, tb); S.count(b.num, tb, spec.to.value, { dur: 1 });
    S.rise(fl, tb + .9, { dy: 10 });

    // полосы пропорции под цифрами
    const strip = S.el("div", { class: "stat-strip" }, S.content);
    const sa = S.el("div", { class: "sbar d" }, strip), sb = S.el("div", { class: "sbar a" }, strip);
    const mx = Math.max(va, vb);
    S.at(ta + .2, 1, p => { sa.style.width = va / mx * 100 * p + "%"; }, "inOut");
    S.at(tb + .2, 1, p => { sb.style.width = vb / mx * 100 * p + "%"; }, "inOut");

    S.afterLayout(() => {
      const ra = S.rect(a.num), rb = S.rect(b.num), rg = S.rect(gap);
      const y = ra.cy + 6;
      const x0 = rg.x + 10, x1 = rg.r - 30;
      const arrow = S.trace([[x0, y], [x1, y]], { kind: "accent" });
      const head = S.trace([[x1 - 22, y - 22], [x1, y], [x1 - 22, y + 22]], { kind: "accent", chamfer: 0 });
      const p = S.pad(x0, y, { kind: "accent" });
      S.solder(p, tb - .3);
      S.draw(arrow, tb - .25, { dur: .4 });
      S.draw(head, tb + .1, { dur: .15 });
    });
  });

  // ======================================================================
  // tiers — лесенка уровней
  // ======================================================================
  R("tiers", (spec) => {
    let t = S.header(spec, 0);
    const wrap = S.el("div", { class: "tiers" }, S.content);
    const rise = spec.rise ?? 92;
    const cols = spec.tiers.map((tr, i) => {
      const c = S.el("div", { class: "tier" + (spec.highlight === i ? " hl" : ""), style: `margin-bottom:${i * rise}px` }, wrap);
      S.el("div", { class: "label tier-lv" }, c, md(tr.level ?? `Уровень ${i + 1}`));
      if (tr.icon) S.icon(tr.icon, { size: 84, parent: S.el("div", { class: "tier-ic" }, c) });
      const v = S.el("div", { class: "tier-v num" }, c, md(tr.value ?? ""));
      S.el("div", { class: "tier-t" }, c, md(tr.title));
      if (tr.text) S.el("div", { class: "tier-x" }, c, md(tr.text));
      return { c, at: S.cue(spec, i, t + .2 + i * .8) };
    });
    cols.forEach(({ c, at }) => {
      S.rise(c, at + .2);
      const ic = c.querySelector(".icon");
      if (ic) S.iconIn(ic, at + .25);
    });
    S.afterLayout(() => {
      let prev = null;
      cols.forEach(({ c, at }, i) => {
        const r = S.rect(c);
        const y = r.b + 36, x0 = r.x - 10, x1 = r.r + 10;
        const pts = prev ? [[prev[0], prev[1]], [x0 - 30, prev[1]], [x0 - 30, y], [x1, y]] : [[x0 - 80, y], [x1, y]];
        const tr = S.trace(pts, { kind: spec.highlight === i ? "accent" : "main" });
        const pad = S.pad(x0 - 30, y, { kind: spec.highlight === i ? "accent" : "main" });
        S.draw(tr, at, { speed: 2600 });
        S.solder(pad, at + .2);
        prev = [x1, y];
      });
    });
  });

  // ======================================================================
  // alert — предупреждение с мигающим светодиодом
  // ======================================================================
  R("alert", (spec) => {
    const box = S.el("div", { class: "al" + (spec.position === "bottom" ? " bottom" : "") }, S.content);
    const plate = S.el("div", { class: "al-plate" }, box);
    const hatch = S.el("div", { class: "al-hatch" }, plate);
    const body = S.el("div", { class: "al-body" }, plate);
    const kick = S.el("div", { class: "label al-kick" }, body);
    S.el("span", { class: "led" }, kick);
    S.el("span", {}, kick, md(spec.kicker || "Внимание"));
    S.el("div", { class: "al-text" }, body, md(spec.text));
    if (spec.sub) S.el("div", { class: "al-sub" }, body, md(spec.sub));
    const led = kick.querySelector(".led");
    S.afterLayout(() => {
      const r = S.rect(plate);
      const frame = S.sv("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: 14, class: "tr tr-alert" }, S.over);
      S.draw(frame, 0, { dur: .6 });
      const tr = S.trace([[-20, r.cy], [r.x, r.cy]], { kind: "alert" });
      S.draw(tr, 0, { dur: .3 });
    });
    S.at(.3, .4, p => { hatch.style.transform = `scaleY(${p})`; });
    S.rise(body, .45);
    S.always(t => { led.classList.toggle("on", t > .6 && Math.floor(t * 2.2) % 2 === 0); });
  });

  // ======================================================================
  // flow — схема из узлов-иконок и дорожек
  // ======================================================================
  R("flow", (spec) => {
    let t = S.header(spec, 0);
    const area = S.el("div", { class: "flow" }, S.content);
    const cols = spec.cols ?? 5, rows = spec.rows ?? 3;
    const nodes = {};
    spec.nodes.forEach((n, i) => {
      const el = S.el("div", { class: "node" + (n.kind ? " k-" + n.kind : ""), style: `left:${(n.col + .5) / cols * 100}%; top:${(n.row + .5) / rows * 100}%` }, area);
      const ic = S.el("div", { class: "node-ic" }, el);
      const svg = S.icon(n.icon || "chip", { size: n.size ?? 112, parent: ic });
      if (n.label) S.el("div", { class: "node-l" }, el, md(n.label));
      if (n.sub) S.el("div", { class: "node-s" }, el, md(n.sub));
      nodes[n.id] = { el, ic, svg, n, at: S.cue(spec, i, t + .1 + i * .3) };
    });
    Object.values(nodes).forEach(({ el, svg, at }) => { S.fade(el, at, { dur: .2 }); S.iconIn(svg, at); });
    const edgeStart = Math.max(...Object.values(nodes).map(n => n.at)) + .5;

    S.afterLayout(() => {
      // распределяем порты по сторонам, чтобы несколько дорожек не сливались
      const ports = {};
      const plan = spec.edges.map(e => {
        const A = nodes[e.from], B = nodes[e.to];
        if (!A || !B) throw new Error(`flow: нет узла ${e.from} или ${e.to}`);
        const ra = S.rect(A.ic), rb = S.rect(B.ic);
        const horiz = Math.abs(rb.cx - ra.cx) >= Math.abs(rb.cy - ra.cy);
        const sa = horiz ? (rb.cx > ra.cx ? "r" : "l") : (rb.cy > ra.cy ? "b" : "t");
        const sb = { r: "l", l: "r", b: "t", t: "b" }[sa];
        const pa = { e, A, B, ra, rb, sa, sb, horiz };
        (ports[e.from + sa] ||= []).push([pa, "a"]);
        (ports[e.to + sb] ||= []).push([pa, "b"]);
        return pa;
      });
      for (const [key, list] of Object.entries(ports)) {
        const vertSide = /[lr]$/.test(key);
        const other = ([pa, end]) => (end === "a" ? pa.rb : pa.ra)[vertSide ? "cy" : "cx"];
        list.sort((x, y) => other(x) - other(y));
        list.forEach(([pa, end], i) => { pa["o" + end] = (i - (list.length - 1) / 2) * 30; });
      }
      // прямая дорожка, если узлы на одной линии, а у второго конца порт один
      plan.forEach(pa => {
        const same = pa.horiz ? Math.abs(pa.ra.cy - pa.rb.cy) < 2 : Math.abs(pa.ra.cx - pa.rb.cx) < 2;
        if (!same) return;
        if (ports[pa.e.to + pa.sb].length === 1) pa.ob = pa.oa;
        else if (ports[pa.e.from + pa.sa].length === 1) pa.oa = pa.ob;
      });
      const at = (r, side, o) => ({
        r: [r.r + 16, r.cy + o], l: [r.x - 16, r.cy + o], b: [r.cx + o, r.b + 16], t: [r.cx + o, r.y - 16],
      }[side]);
      plan.forEach((pa, i) => {
        const a = at(pa.ra, pa.sa, pa.oa), b = at(pa.rb, pa.sb, pa.ob);
        const kind = pa.e.kind || "main";
        const pts = S.route(a, b, pa.horiz ? "hvh" : "vhv", pa.e.mid ?? .5);
        const path = S.trace(pts, { kind: kind === "cut" ? "cut" : kind });
        const ts = S.cue({ at: spec.edge_at }, i, edgeStart + i * .35);
        const pA = S.pad(a[0], a[1], { r: 8, kind: kind === "cut" ? "dim" : kind === "accent" ? "accent" : "main" });
        const pB = S.pad(b[0], b[1], { r: 8, kind: kind === "cut" ? "dim" : kind === "accent" ? "accent" : "main" });
        S.solder(pA, ts);
        if (kind === "cut") {
          S.at(ts, .5, p => { path.style.opacity = p; });
          const mp = path.getPointAtLength(path.getTotalLength() / 2), m = [mp.x, mp.y];
          const x = S.trace([[m[0] - 20, m[1] - 20], [m[0] + 20, m[1] + 20]], { kind: "alert", parent: S.over, chamfer: 0 });
          const x2 = S.trace([[m[0] + 20, m[1] - 20], [m[0] - 20, m[1] + 20]], { kind: "alert", parent: S.over, chamfer: 0 });
          S.draw(x, ts + .5, { dur: .15 }); S.draw(x2, ts + .62, { dur: .15 });
        } else {
          S.draw(path, ts, { speed: 1500 });
        }
        S.solder(pB, ts + (kind === "cut" ? .5 : Math.max(.25, path.getTotalLength() / 1500)));
        if (pa.e.label) {
          const mid = pts[Math.floor(pts.length / 2)], mid0 = pts[Math.floor(pts.length / 2) - 1];
          const lab = S.el("div", { class: "edge-l", style: `left:${(mid[0] + mid0[0]) / 2}px; top:${(mid[1] + mid0[1]) / 2}px` }, S.root, md(pa.e.label));
          S.fade(lab, ts + .4);
        }
      });
      // перечёркнутые узлы
      Object.values(nodes).filter(n => n.n.kind === "cut").forEach(({ ic, at }) => {
        const r = S.rect(ic);
        const x = S.trace([[r.x - 10, r.b + 10], [r.r + 10, r.y - 10]], { kind: "alert", parent: S.over, chamfer: 0 });
        S.draw(x, Math.max(at, edgeStart + plan.length * .35), { dur: .25 });
      });
    });
  });

  // ======================================================================
  // lower — плашка-термин в нижней трети (поверх видео)
  // ======================================================================
  R("lower", (spec) => {
    S.content.classList.add("lower-wrap");
    const plate = S.el("div", { class: "lw" }, S.content);
    const term = S.el("div", { class: "lw-term" }, plate, md(spec.term));
    const text = S.el("div", { class: "lw-text" }, plate, md(spec.text));
    S.afterLayout(() => {
      const r = S.rect(plate), rt = S.rect(term);
      const tr = S.trace([[-20, rt.cy], [r.x - 24, rt.cy]], { kind: "accent" });
      const p = S.pad(r.x - 24, rt.cy, { kind: "accent" });
      S.draw(tr, 0, { dur: .35 });
      S.solder(p, .3);
    });
    S.wipe(plate, .35, { dur: .45 });
    S.type(term, .5);
    S.rise(text, .75, { dy: 10 });
  });

  // ======================================================================
  // comments — комментарии зрителей всплывают по одному; ответы цепляются дорожкой к родителю
  // ======================================================================
  R("comments", (spec) => {
    const layout0 = spec.layout || "stack";
    // stickers — тот же pile, но раскладку, наклон и масштаб считает движок: «наклеили на экран»
    const stick = layout0 === "stickers";
    const layout = stick ? "pile" : layout0;
    S.content.classList.add(`pos-${spec.position || "center"}`, `align-${spec.align || "left"}`);
    let t = S.header(spec, 0);
    if (spec.width) S.root.style.setProperty("--cm-w", spec.width + "px");
    const wrap = S.el("div", { class: layout === "pile" ? "cm-pile" + (stick ? " cm-stickers" : "") : "cm-list" }, S.content);
    const rnd = mulberry32(spec.seed ?? 7);
    const hlSet = new Set([].concat(spec.highlight ?? []));
    const items = [];
    (spec.comments || []).forEach((c0, i) => {
      const c = typeof c0 === "string" ? { text: c0 } : c0;
      const reply = c.reply != null && c.reply !== false;
      const card = S.el("div", { class: "cm" + (reply ? " cm-reply" : "") + (hlSet.has(i) ? " hl" : "") }, wrap);
      if (c.width) card.style.maxWidth = c.width + "px";
      const av = S.el("div", { class: "cm-av" }, card);
      S.icon("user", { size: 40, parent: av });
      const body = S.el("div", { class: "cm-body" }, card);
      const kind = c.label ?? (reply ? "Ответ" : "Комментарий");
      S.el("div", { class: "cm-head" }, body, (c.author ? `<b>${md(c.author)}</b>` : "") + md(kind));
      S.el("div", { class: "cm-text" }, body, md(c.text));
      let likeNum = null;
      if (c.likes != null || c.replies) {
        const foot = S.el("div", { class: "cm-foot" }, body);
        if (c.likes != null) {
          const s = S.el("span", {}, foot);
          S.icon("like", { size: 30, parent: s });
          likeNum = S.el("span", { class: "num" }, s);
        }
        if (c.replies) {
          const s = S.el("span", {}, foot);
          S.icon("reply", { size: 30, parent: s });
          S.el("span", {}, s, md(`${c.replies} ${plural(c.replies, ["ответ", "ответа", "ответов"])}`));
        }
      }
      const at = S.cue(spec, i, t + .2 + i * (spec.step ?? (stick ? .22 : 1.1)));
      // ответ на кого: индекс родителя или true — ближайший предыдущий не-ответ
      let parent = null;
      if (reply) {
        parent = typeof c.reply === "number" ? c.reply : null;
        if (parent == null) for (let j = i - 1; j >= 0; j--) if (!items[j]?.reply) { parent = j; break; }
      }
      const tilt = spec.tilt ?? 7, jit = spec.scale_jitter ?? .08;
      items.push({ card, av, likeNum, likes: c.likes, at, reply, parent, pos: c.pos,
        k: c.scale ?? (stick ? (spec.scale ?? .62) * (1 + (rnd() * 2 - 1) * jit) : spec.scale ?? 1),
        rot: c.rot ?? (stick ? (rnd() * 2 - 1) * tilt : 0),
        spin: stick ? (rnd() < .5 ? -1 : 1) * (3 + rnd() * 5) : 0 });
    });

    // pile: карточки вразброс, внахлёст — «пишут все подряд»
    if (stick) {
      // раскладка после вёрстки: нужны размеры карточек и области
      S.afterLayout(() => {
        const W0 = wrap.clientWidth, H0 = wrap.clientHeight, spill = spec.spill ?? 60;
        const placed = [];
        items.forEach((it, i) => {
          const w = it.card.offsetWidth * it.k, h = it.card.offsetHeight * it.k;
          let best = it.pos, bestCost = Infinity;
          if (!best) for (let n = 0; n < (spec.tries ?? 60); n++) {
            const x = -spill + rnd() * Math.max(1, W0 + 2 * spill - w);
            const y = -spill + rnd() * Math.max(1, H0 + 2 * spill - h);
            // штраф за перекрытие: свежие соседи весят больше — новые ложатся на старые, а не на последний
            let cost = 0;
            placed.forEach((o, j) => {
              const ox = Math.max(0, Math.min(x + w, o.x + o.w) - Math.max(x, o.x));
              const oy = Math.max(0, Math.min(y + h, o.y + o.h) - Math.max(y, o.y));
              cost += ox * oy * (1 + 2 * (j + 1) / placed.length);
            });
            if (cost < bestCost) { bestCost = cost; best = [x, y]; }
          }
          placed.push({ x: best[0], y: best[1], w, h });
          // transform-origin — центр карточки: наклон не уводит её за рассчитанный прямоугольник
          it.card.style.left = best[0] - it.card.offsetWidth * (1 - it.k) / 2 + "px";
          it.card.style.top = best[1] - it.card.offsetHeight * (1 - it.k) / 2 + "px";
          it.card.style.zIndex = 1 + i;
          it.card.style.transformOrigin = "50% 50%";
        });
      });
    } else if (layout === "pile") {
      items.forEach((it, i) => {
        const [x, y] = it.pos || [(i % 2) * 520 + (i % 3) * 60, i * (spec.pile_dy ?? 170)];
        it.card.style.left = x + "px";
        it.card.style.top = y + "px";
        it.card.style.zIndex = 1 + i;
        it.card.style.transformOrigin = "0 0";   // scale/rot — «мелко и небрежно»
      });
    }

    items.forEach((it, i) => {
      const { card, at } = it;
      card.style.opacity = 0;
      if (stick) {
        // «шлепок»: падает крупнее и с доворотом, садится с лёгким перелётом
        S.at(at, spec.slap ?? .32, p => {
          card.style.opacity = Math.min(1, p * 3);
          const q = backOut(p);
          card.style.transform = `rotate(${it.rot + it.spin * (1 - q)}deg) scale(${it.k * (1.35 - .35 * q)})`;
        }, "linear");
      } else S.at(at, .45, p => {
        card.style.opacity = Math.min(1, p * 1.6);
        const k = layout === "pile" ? it.k : 1, rot = layout === "pile" ? it.rot : 0;
        card.style.transform = `translateY(${(1 - p) * 26}px) rotate(${rot}deg) scale(${k * (.965 + .035 * p)})`;
      }, "snap");
      if (it.likeNum) {
        // лайки «набегают» уже после появления карточки
        if (typeof it.likes === "number") S.count(it.likeNum, at + .35, it.likes, { dur: .9 });
        else { it.likeNum.innerHTML = md(String(it.likes)); }
      }
      if (spec.focus ?? !stick) {
        // прошлые комментарии гаснут, когда приходит новый (в pile — сильнее)
        const next = items.slice(i + 1).find(o => !(layout !== "pile" && o.reply && o.parent === i));
        // гасим содержимое, а не подложку: в pile подложка должна оставаться непрозрачной
        const kids = [...card.children];
        if (next) S.at(next.at, .35, p => {
          kids.forEach(k => { k.style.opacity = 1 - (layout === "pile" ? .6 : .5) * p; });
        });
      }
    });

    S.afterLayout(() => {
      items.forEach((it) => {
        if (!it.reply || it.parent == null || layout === "pile") return;
        const pa = S.rect(items[it.parent].av), ch = S.rect(it.av);
        const x = pa.cx, y0 = pa.b + 6;
        const tr = S.trace([[x, y0], [x, ch.cy], [ch.x - 8, ch.cy]], { kind: "dim", parent: S.over });
        const pd = S.pad(ch.x - 8, ch.cy, { r: 7, kind: "accent" });
        S.draw(tr, it.at - .2, { dur: .3 });
        S.solder(pd, it.at + .05);
      });
    });
    if (spec.caption) S.rise(S.el("p", { class: "st-cap" }, S.content, md(spec.caption)), S.end + .2);
  });

  function mulberry32(a) {
    a = (typeof a === "number" ? a : [...String(a)].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 2654435761), 1)) >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const backOut = p => { const c = 1.6; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };

  function plural(n, [one, few, many]) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  // ======================================================================
  // terminal — окно терминала: команда печатается, флаги подсвечиваются с подписью
  // ======================================================================
  R("terminal", (spec) => {
    let t = S.header(spec, 0);
    const win = S.el("div", { class: "term" }, S.content);
    const bar = S.el("div", { class: "term-bar" }, win);
    for (let i = 0; i < 3; i++) S.el("i", {}, bar);
    S.el("span", { class: "term-name" }, bar, S.md(spec.window || "terminal"));
    const body = S.el("div", { class: "term-body" }, win);
    const hls = [...(spec.highlight || [])].map(h => (typeof h === "string" ? { text: h } : h));
    const spans = hls.map(() => []);
    let cur = t + .3;
    const cps = spec.cps ?? 45;
    (spec.lines || []).forEach((ln, i) => {
      const o = typeof ln === "string" ? { cmd: ln } : ln;
      const row = S.el("div", { class: "term-line" + (o.out != null ? " term-out" : "") + (o.tone ? " tone-" + o.tone : "") }, body);
      const start = S.cue(spec, i, cur);
      if (o.out != null) {
        row.innerHTML = S.md(o.out);
        S.fade(row, start, { dur: .25 });
        cur = start + .4;
        return;
      }
      if (!o.cont) S.el("span", { class: "term-ps" }, row, S.md(o.prompt ?? spec.prompt ?? "$"));
      const text = o.cmd;
      const mark = new Array(text.length).fill(-1);
      hls.forEach((h, k) => {
        let from = 0, j;
        while ((j = text.indexOf(h.text, from)) >= 0) { for (let q = j; q < j + h.text.length; q++) mark[q] = k; from = j + h.text.length; }
      });
      const chars = [...text].map((ch, q) => {
        const c = S.el("span", { class: "term-ch" }, row);
        c.textContent = ch;
        if (mark[q] >= 0) spans[mark[q]].push(c);
        return c;
      });
      const cursor = S.el("span", { class: "term-cur" }, row);
      const dur = Math.max(text.length / cps, .1);
      S.at(start, dur, p => {
        const n = Math.round(chars.length * p);
        chars.forEach((c, q) => { c.style.visibility = q < n ? "visible" : "hidden"; });
      }, "linear");
      const next = (spec.lines || [])[i + 1];
      const keep = next && typeof next === "object" && next.cont ? start + dur : 1e9;
      S.at(start, .01, (p, tt) => {
        cursor.style.visibility = (p > 0 && tt < keep + .05) ? (Math.floor(tt * 2.2) % 2 ? "hidden" : "visible") : "hidden";
      }, "linear");
      cur = start + dur + .35;
    });
    // подсветка флагов: янтарь + выноска с подписью над/под окном
    hls.forEach((h, k) => {
      const at = Array.isArray(spec.hl_at) && spec.hl_at[k] != null ? +spec.hl_at[k] : cur + .3 + k * .8;
      S.at(at, .3, p => spans[k].forEach(c => c.classList.toggle("hl", p > .3)));
      if (!h.note || !spans[k].length) return;
      const note = S.el("div", { class: "term-note" }, S.root, S.md(h.note));
      S.afterLayout(() => {
        const a = S.rect(spans[k][0]), b = S.rect(spans[k][spans[k].length - 1]);
        const y = Math.max(a.b, b.b) + 10, x0 = a.x, x1 = b.r;
        const w = S.rect(win), up = h.side === "up";
        const xm = (x0 + x1) / 2;
        const y0 = up ? Math.min(a.y, b.y) - 8 : y;
        const yb = up ? w.y - 46 : Math.max(y + 46, w.b + 46);
        const st = S.trace([[xm, y0], [xm, yb]], { kind: "accent", chamfer: 0 });
        const pd = S.pad(xm, yb, { kind: "accent" });
        note.style.left = Math.max(60, Math.min(xm - 20, 1920 - 60 - note.offsetWidth)) + "px";
        note.style.top = (up ? yb - 22 : yb + 22) + "px";
        if (up) note.style.transform = "translateY(-100%)";
        S.draw(st, at + .15, { dur: .25 });
        S.solder(pd, at + .4);
      });
      S.fade(note, at + .45, { dur: .35 });
    });
    if (spec.caption) S.rise(S.el("p", { class: "term-cap" }, S.content, S.md(spec.caption)), S.end + .2);
  });

  // ======================================================================
  // lines — линейный график: временные ряды, «ножницы»
  // ======================================================================
  R("lines", (spec) => {
    let t = S.header(spec, 0);
    const series = spec.series.map((sr, i) => ({
      ...sr, tone: sr.tone || (i === 0 ? "main" : "dim"),
      pts: sr.points.map(([x, y]) => [+x, S.parseNum(y).a]),
    }));
    const all = series.flatMap(s => s.pts);
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const x0 = spec.x?.[0] ?? Math.min(...xs), x1 = spec.x?.[1] ?? Math.max(...xs);
    const yStep = spec.y?.step ?? niceStep(Math.max(...ys));
    const yMax = spec.y?.max ?? Math.ceil(Math.max(...ys) / yStep) * yStep;
    const yMin = spec.y?.min ?? 0;

    const plot = S.el("div", { class: "ln-plot" }, S.content);
    if (spec.unit) S.el("div", { class: "ln-unit" }, plot, md(spec.unit));
    const draw = spec.draw ?? 2.2;                 // сколько идёт «перо» по оси X
    const starts = series.map((s, i) => S.cue(spec, i, t + .2 + i * .6));
    t = Math.max(...starts) + draw;

    S.afterLayout(() => {
      const r = S.rect(plot);
      const L = r.x + 110, R_ = r.r - (spec.gutter ?? 420), T = r.y + 40, B = r.b - 64;
      const X = x => L + (x - x0) / (x1 - x0) * (R_ - L);
      const Y = y => B - (y - yMin) / (yMax - yMin) * (B - T);
      const t0 = starts[0];

      // сетка и подписи осей
      const grid = S.sv("g", { class: "ln-grid" }, S.under);
      for (let v = yMin; v <= yMax + 1e-9; v += yStep) {
        S.sv("line", { x1: L, x2: R_, y1: Y(v), y2: Y(v), class: v === yMin ? "base" : "" }, grid);
        const lab = S.el("div", { class: "ln-ytick", style: `left:${L - 24}px; top:${Y(v)}px` }, S.root, S.fmt(v));
        S.fade(lab, t0 - .1);
      }
      const xt = spec.xticks ?? niceXTicks(x0, x1);
      xt.forEach(x => {
        S.sv("line", { x1: X(x), x2: X(x), y1: B, y2: B + 12, class: "base" }, grid);
        S.fade(S.el("div", { class: "ln-xtick", style: `left:${X(x)}px; top:${B + 18}px` }, S.root, String(x)), t0 - .1);
      });
      S.fade(grid, t0 - .2);

      // события: пунктир и подпись, появляются, когда «перо» доходит до года
      const xTime = (x) => t0 + (x - x0) / (x1 - x0) * draw;
      (spec.events || []).forEach((ev, k) => {
        const g = S.sv("g", { class: "ln-ev" }, S.under);
        S.sv("line", { x1: X(ev.x), x2: X(ev.x), y1: T - 10 + (k % 2) * 46, y2: B }, g);
        const lab = S.el("div", { class: "ln-evl", style: `left:${X(ev.x)}px; top:${T - 46 + (k % 2) * 46}px` }, S.root, md(ev.label));
        S.fade(g, xTime(ev.x) - .1, { dur: .3 });
        S.fade(lab, xTime(ev.x) - .1, { dur: .3 });
      });

      // ряды: ломаная открывается маской слева направо
      const ends = [];
      series.forEach((s, i) => {
        const id = `lnclip${i}`;
        const cp = S.sv("clipPath", { id }, S.over);
        const cr = S.sv("rect", { x: L - 20, y: 0, width: 0, height: S.H }, cp);
        const d = s.pts.map((p, j) => `${j ? "L" : "M"}${X(p[0])},${Y(p[1])}`).join(" ");
        const path = S.sv("path", { d, class: `tr tr-${s.tone} ln-line`, "clip-path": `url(#${id})` }, S.over);
        if (s.dashed) path.classList.add("ln-dash");
        S.at(starts[i], draw, p => { cr.setAttribute("width", (R_ - L + 40) * p); }, "linear");
        const last = s.pts[s.pts.length - 1];
        const pad = S.pad(X(last[0]), Y(last[1]), { r: 11, kind: s.tone === "accent" ? "accent" : s.tone === "dim" ? "dim" : "main" });
        S.solder(pad, starts[i] + draw - .05);
        ends.push({ s, i, x: X(last[0]), y: Y(last[1]), at: starts[i] + draw });
      });

      // подписи на концах рядов, раздвинутые, чтобы не наезжали
      const H_ = 120;
      const sorted = [...ends].sort((a, b) => a.y - b.y);
      sorted.forEach((e, k) => { e.ly = k ? Math.max(e.y, sorted[k - 1].ly + H_) : e.y; });
      sorted.forEach(e => {
        const box = S.el("div", { class: `ln-end tone-${e.s.tone}`, style: `left:${R_ + 40}px; top:${e.ly}px` }, S.root);
        S.el("div", { class: "ln-name" }, box, md(e.s.label));
        const v = S.el("div", { class: "ln-val" }, box);
        const num = S.el("span", { class: "num" }, v);
        if (e.s.unit ?? spec.end_unit) S.el("span", { class: "unit" }, v, " " + md(e.s.unit ?? spec.end_unit));
        if (e.s.note) S.el("div", { class: "ln-note" }, box, md(e.s.note));
        const lastV = e.s.points[e.s.points.length - 1][1];
        S.rise(box, e.at - .1, { dy: 10, dur: .35 });
        S.count(num, e.at - .1, e.s.value ?? lastV, { dur: .6 });
        if (Math.abs(e.ly - e.y) > 2) {
          const lead = S.trace([[e.x + 14, e.y], [R_ + 24, e.ly]], { kind: "faint", chamfer: 0 });
          S.fade(lead, e.at);
        }
      });
    });
  });

  function niceXTicks(a, b) {
    const span = b - a, step = span > 30 ? 10 : span > 12 ? 5 : span > 6 ? 2 : 1;
    const out = [];
    for (let x = Math.ceil(a / step) * step; x <= b; x += step) out.push(x);
    return out;
  }

})();
