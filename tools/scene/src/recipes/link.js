// Рецепт «link»: два корпуса и одна дорожка между ними, с «змейкой» выравнивания длины.
// Нужен для сцен, где по дорожке бежит сигнал из ngspice (spec.signal).

export function link(opt = {}) {
  const W = opt.w ?? 96, H = opt.h ?? 44, cy = H / 2;
  const a = { id: "drv", pkg: "bga", x: 15, y: cy, w: 16, h: 16, mark: opt.drv_mark ?? "CPU", group: "drv" };
  const b = { id: "rcv", pkg: "bga", x: W - 13, y: cy, w: 11, h: 8.5, mark: opt.rcv_mark ?? "DRAM", group: "rcv" };
  const x0 = a.x + a.w / 2 - 1.2, x1 = b.x - b.w / 2 + 1.2;
  const m = opt.meanders ?? 4, amp = opt.amp ?? 11, mx0 = 32, mx1 = W - 30, step = (mx1 - mx0) / (2 * m);
  const pts = [[x0, cy], [mx0, cy]];
  for (let i = 0; i < 2 * m; i++) {
    const x = mx0 + i * step, y = i % 2 ? cy + amp : cy - amp;
    pts.push([x, y], [x + step, y]);
  }
  pts.push([mx1, cy], [x1, cy]);
  const parts = [a, b];
  // развязка у обоих корпусов
  for (const [x, y] of [[a.x - 4, cy - 11], [a.x + 4, cy - 11], [a.x, cy + 11], [b.x - 3, cy - 7.5], [b.x + 3, cy + 7.5]]) parts.push({ id: `c${x}${y}`, pkg: "passive", x, y, w: 1.6, h: .8, group: "caps" });
  if (opt.series_r) parts.push({ id: "rs", pkg: "passive", x: x0 + 5, y: cy, w: 2.0, h: 1.0, group: "term" });
  if (opt.term_r) parts.push({ id: "rt", pkg: "passive", x: x1 - 3, y: cy + 3.2, w: 2.0, h: 1.0, group: "term" });
  // соседние дорожки — фон, чтобы плата не была пустой
  const traces = [{ id: "sig", pts, kind: "main", group: "sig", width: .55 }];
  for (const dy of [-1, 1]) traces.push({ id: `bg${dy}`, pts: [[x0, cy + dy * 5.5], [mx0 - 3, cy + dy * 5.5], [mx0 - 3, cy + dy * (amp + 5)], [mx1 + 3, cy + dy * (amp + 5)], [mx1 + 3, cy + dy * 2.6], [x1, cy + dy * 2.6]], kind: "dim", group: "bg" });
  return { board: { w: W, h: H, form: "plain" }, parts, traces };
}
