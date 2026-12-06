// Рецепт «dimm»: DDR5 RDIMM 288-pin, вид сверху, мм, y вниз (золотые контакты внизу).
// Размеры условные, но близкие к реальным: плата 133.35 × 31.25 мм.

export function dimm(opt = {}) {
  const W = 133.35, H = 31.25, F = 3.2;           // F — высота золотых контактов
  const half = opt.per_half ?? 5;                 // колонок DRAM в половине
  const dw = opt.dram_w ?? 10.4, dh = opt.dram_h ?? 7.4, pitch = 11.2;
  const rowY = [H - 24.6, H - 16.6].map((y) => y);  // центры рядов DRAM (верхний, нижний)
  const dbY = H - 8.4;
  const cx = W / 2;
  const left0 = cx - 6.4 - pitch * half + pitch / 2;   // центр первой колонки слева
  const right0 = cx + 6.4 + pitch / 2;
  const cols = [...Array(half)].flatMap((_, i) => [{ side: "A", x: left0 + i * pitch }, { side: "B", x: right0 + i * pitch }]);

  const parts = [], traces = [];
  const P = (o) => (parts.push(o), o);

  cols.forEach((c, i) => {
    rowY.forEach((y, r) => P({ id: `dram${c.side}${r}${i >> 1}`, pkg: "bga", x: c.x, y, w: dw, h: dh, mark: "D5", group: `dram${c.side}` }));
    P({ id: `db${c.side}${i >> 1}`, pkg: "qfn", x: c.x, y: dbY, w: 5.2, h: 3.6, mark: "DB", group: `db${c.side}`, pins: 7 });
    // развязка между DB и нижним рядом DRAM
    for (const dx of [-3.2, 0, 3.2]) P({ id: `c${c.side}${i}${dx}`, pkg: "passive", x: c.x + dx, y: H - 12.3, w: 1.0, h: .5, group: "caps" });
    // DQ: от контактов к DB и от DB вверх к DRAM (прячутся под корпусами)
    for (const k of [-1.5, -.5, .5, 1.5]) {
      traces.push({ id: `dq${c.side}${i}${k}`, pts: [[c.x + k * .9, H - F], [c.x + k * .9, dbY + 1.8]], group: `dq${c.side}`, kind: "dim" });
      traces.push({ id: `dqm${c.side}${i}${k}`, pts: [[c.x + k * .9, dbY - 1.8], [c.x + k * .9, rowY[0]]], group: `dqm${c.side}`, kind: "dim" });
    }
  });

  P({ id: "rcd", pkg: "bga", x: cx, y: H - 19.8, w: 9.6, h: 8.6, mark: "RCD", accent: true });
  P({ id: "pmic", pkg: "qfn", x: cx, y: H - 8.0, w: 4.6, h: 4.6, mark: "PMIC", pins: 6 });
  P({ id: "lp1", pkg: "inductor", x: cx - 4.4, y: H - 8.0, w: 2.6, h: 3.2 });
  P({ id: "lp2", pkg: "inductor", x: cx + 4.4, y: H - 8.0, w: 2.6, h: 3.2 });
  P({ id: "spd", pkg: "dfn", x: cx, y: H - 28.6, w: 3.2, h: 2.2, mark: "SPD" });
  P({ id: "tsA", pkg: "dfn", x: 2.9, y: H - 20.6, w: 2.0, h: 1.6, mark: "TS" });
  P({ id: "tsB", pkg: "dfn", x: W - 2.9, y: H - 20.6, w: 2.0, h: 1.6, mark: "TS" });
  // for (const dx of [-5.2, 5.2]) P({ id: `cp${dx}`, pkg: "passive", x: cx + dx, y: H - 12.3, w: 1.6, h: .8, group: "caps" });

  // CA: от центра разъёма к RCD, обходя PMIC и катушки
  for (const k of [-1.5, -.5, .5, 1.5]) {
    const sg = Math.sign(k), xa = cx + sg * (6.6 + (Math.abs(k) - .5) * .8);
    traces.push({ id: `ca${k}`, pts: [[xa, H - F], [xa, H - 12.0], [cx + k * 1.1, H - 12.0], [cx + k * 1.1, H - 15.6]], group: "ca", kind: "main" });
  }
  // QCA: от RCD влево и вправо в зазоре между рядами DRAM
  for (const side of [-1, 1]) {
    const xe = side < 0 ? left0 - dw / 2 + 1 : right0 + pitch * (half - 1) + dw / 2 - 1;
    traces.push({ id: `qca${side}`, pts: [[cx + side * 4.8, H - 20.6], [xe, H - 20.6]], group: side < 0 ? "qcaA" : "qcaB", kind: "dim" });
  }
  // I3C: SPD ↔ PMIC ↔ термодатчики, по верхнему краю
  const top = 1.3;
  traces.push({ id: "i3cA", pts: [[cx - 1.6, H - 28.6], [cx - 3.0, top], [2.9, top], [2.9, H - 21.4]], group: "i3c", kind: "dim" });
  traces.push({ id: "i3cB", pts: [[cx + 1.6, H - 28.6], [cx + 3.0, top], [W - 2.9, top], [W - 2.9, H - 21.4]], group: "i3c", kind: "dim" });
  // traces.push({ id: "i3cP", pts: [[cx + 1.0, H - 27.5], [cx + 1.0, H - 25.2], [cx + 5.6, H - 23.6], [cx + 5.6, H - 11.0], [cx + 1.5, H - 10.3]], group: "i3c", kind: "dim" });

  return {
    board: { w: W, h: H, form: "dimm", fingers: { h: F, pitch: .85, notch: 0.52 } },
    parts, traces,
    groups: Object.groupBy ? Object.groupBy(parts, (p) => p.group ?? p.id) : {},
  };
}
