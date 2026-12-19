// Рецепт «flyby»: буфер команд и цепочка DRAM на одной шине CA с короткими отводами.
export function flyby(opt = {}) {
  const n = opt.chips ?? 8, pitch = 13, W = 24 + n * pitch + 6, H = 34, busY = 10;
  const parts = [{ id: "rcd", pkg: "bga", x: 11, y: 22, w: 11, h: 10, mark: opt.src_mark ?? "RCD", accent: true, group: "rcd" }];
  const traces = [];
  const x = (i) => 28 + i * pitch;
  traces.push({ id: "ca", pts: [[11, 17], [11, busY], [x(n - 1) + 6, busY]], group: "ca", kind: "main", width: .7 });
  for (let i = 0; i < n; i++) {
    parts.push({ id: `d${i + 1}`, pkg: "bga", x: x(i), y: 22, w: 10, h: 9, mark: `D${i + 1}`, group: "dram" });
    traces.push({ id: `stub${i + 1}`, pts: [[x(i), busY], [x(i), 18]], group: "stub", kind: "main" });
    parts.push({ id: `c${i}`, pkg: "passive", x: x(i), y: 29.8, w: 1.6, h: .8, group: "caps" });
  }
  return { board: { w: W, h: H, form: "plain" }, parts, traces };
}
