"""Линия передачи в ngspice: спека → нетлист → ngspice -b → равномерная сетка отсчётов.

Линия режется на `segments` отрезков без потерь (элемент T), поэтому есть напряжение
в каждой точке вдоль линии: V(x, t). Этого хватает, чтобы показать, как фронт бежит по
дорожке, отражается от конца и возвращается.

spice:
  tstop: 14n            # длительность симуляции
  step: 20p             # шаг сетки отсчётов
  source: {v: 1, delay: .3n, tr: .25n}     # ступенька на выходе драйвера
  line: {z0: 50, td: 2n, segments: 40}     # волновое сопротивление, задержка всей линии 
  cases:
    - {id: open, rs: 10, rload: 1e6, cload: 2p}   # rs — выходное сопротивление драйвера
"""
import re
import subprocess
import tempfile
from pathlib import Path

UNITS = {"f": 1e-15, "p": 1e-12, "n": 1e-9, "u": 1e-6, "m": 1e-3, "k": 1e3, "meg": 1e6, "g": 1e9}


def num(x) -> float:
    if isinstance(x, (int, float)):
        return float(x)
    m = re.fullmatch(r"\s*([-+0-9.eE]+)\s*(meg|[fpnumkg])?\s*", str(x))
    if not m:
        raise ValueError(f"не число: {x!r}")
    return float(m.group(1)) * UNITS.get(m.group(2) or "", 1)


def netlist(sp: dict, case: dict, out: Path) -> str:
    src, ln = sp.get("source", {}), sp.get("line", {})
    n = int(ln.get("segments", 40))
    td = num(ln.get("td", "2n")) / n
    z0 = num(ln.get("z0", 50))
    v, delay, tr = num(src.get("v", 1)), num(src.get("delay", ".3n")), num(src.get("tr", ".25n"))
    tstop, step = num(sp.get("tstop", "14n")), num(sp.get("step", "20p"))
    rs = num(case.get("rs", 10))
    lines = [f"* {case.get('id', 'case')}",
             f"V1 drv 0 PULSE(0 {v} {delay} {tr} {tr} 1 2)",
             f"RS drv x0 {rs}"]
    lines += [f"T{i} x{i} 0 x{i + 1} 0 Z0={z0} TD={td}" for i in range(n)]
    if case.get("rload") is not None:
        lines.append(f"RL x{n} {case.get('vterm_node', '0')} {num(case['rload'])}")
    if case.get("cload") is not None:
        lines.append(f"CL x{n} 0 {num(case['cload'])}")
    if case.get("rload") is None and case.get("cload") is None:
        lines.append(f"RL x{n} 0 1e9")
    # максимальный внутренний шаг: не больше четверти задержки отрезка — иначе ngspice
    # может застрять на точках излома (48 отрезков без этого висли >60 с). Выход — linearize на step.
    tmax = min(step, td / 4)
    vecs = " ".join(f"v(x{i})" for i in range(n + 1))
    lines += [".control", "set wr_singlescale", "set wr_vecnames", f"tran {step} {tstop} 0 {tmax}",
              f"linearize {vecs}", f"wrdata {out} {vecs}", "quit", ".endc", ".end"]
    return "\n".join(lines) + "\n"


def run(sp: dict) -> dict:
    """Возвращает {t: [...], cases: {id: {x: [[V по точкам линии] на каждый t], meta}}}."""
    res = {"cases": {}}
    with tempfile.TemporaryDirectory() as d:
        for case in sp["cases"]:
            out = Path(d) / f"{case['id']}.txt"
            cir = Path(d) / f"{case['id']}.cir"
            cir.write_text(netlist(sp, case, out))
            p = subprocess.run(["ngspice", "-b", str(cir)], capture_output=True, text=True, timeout=sp.get("timeout", 300))
            if p.returncode or not out.exists():
                raise RuntimeError(f"ngspice ({case['id']}): {p.stdout[-800:]} {p.stderr[-800:]}")
            rows = [list(map(float, r.split())) for r in out.read_text().splitlines()[1:] if r.strip()]
            res["t"] = [r[0] for r in rows]
            res["cases"][case["id"]] = {"x": [[round(v, 4) for v in r[1:]] for r in rows]}
    # числа для кадра: выброс и звон на дальнем конце, время установления
    v = num(sp.get("source", {}).get("v", 1))
    for case in sp["cases"]:
        cid, c = case["id"], res["cases"][case["id"]]
        far = [r[-1] for r in c["x"]]
        rl, rs = num(case["rload"]) if case.get("rload") is not None else float("inf"), num(case.get("rs", 10))
        final = v if rl == float("inf") else v * rl / (rs + rl)     # уровень по постоянному току
        peak, low = max(far), min(far[len(far) // 3:])
        band = .05 * max(abs(final), 1e-9)
        settle = next((res["t"][i] for i in range(len(far) - 1, -1, -1) if abs(far[i] - final) > band), 0.0)
        c["meta"] = {"final": round(final, 3), "peak": round(peak, 3), "overshoot_pct": round((peak - final) / max(final, 1e-9) * 100, 1),
                     "undershoot": round(low, 3), "settle_ns": round(settle * 1e9, 2), "settled": settle < res["t"][-1] * .9, "v": v}
    return res
