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
})();
