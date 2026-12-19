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

Неоднородная линия (аналогия с волной на мелкой воде): у варианта `profile` — относительная
глубина h(x) вдоль линии: 1 до x0, линейно до h1 к x1, дальше h1 (x0 == x1 — ступенька).
Линейные уравнения мелкой воды совпадают с телеграфными при C = const, L ∝ 1/h, поэтому у отрезка
Z = z0/√h и задержка td/√h (скорость √(g·h)). `rload: match` — согласованная нагрузка Z(конца).
Источник `source: {kind: pulse, width, period}` — серия импульсов-«волн»; по умолчанию — ступенька.

    cases:
      - {id: gentle, rs: 50, rload: match, profile: {x0: .4, x1: .85, h1: .1}}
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


def hx(pr: dict, x: float) -> float:
    x0, x1, h1 = float(pr.get("x0", .4)), float(pr.get("x1", .8)), float(pr.get("h1", .1))
    q = 0.0 if x <= x0 else 1.0 if x >= x1 else (x - x0) / (x1 - x0)
    return 1 + (h1 - 1) * q


def depth(case: dict, n: int):
    """Профиль линии: (h в середине отрезка, x узлов 0…1, время пробега всей линии в долях td).

    Все отрезки — с одинаковой задержкой: длина отрезка ∝ скорости √h. Разные TD у отрезков
    дают несоизмеримые задержки, и ngspice тонет в точках излома (120 отрезков висли >30 с)."""
    pr = case.get("profile")
    if not pr:
        return [1.0] * n, [i / n for i in range(n + 1)], 1.0
    m = 20000
    tau = [0.0]
    for j in range(m):
        tau.append(tau[-1] + 1 / hx(pr, (j + .5) / m) ** .5 / m)
    total, xs, j = tau[-1], [0.0], 0
    for i in range(1, n):
        target = total * i / n
        while tau[j + 1] < target: j += 1
        xs.append((j + (target - tau[j]) / (tau[j + 1] - tau[j])) / m)
    xs.append(1.0)
    return [hx(pr, (xs[i] + xs[i + 1]) / 2) for i in range(n)], xs, total


def netlist(sp: dict, case: dict, out: Path) -> str:
    src, ln = sp.get("source", {}), sp.get("line", {})
    n = int(ln.get("segments", 40))
    td = num(ln.get("td", "2n")) / n
    z0 = num(ln.get("z0", 50))
    v, delay, tr = num(src.get("v", 1)), num(src.get("delay", ".3n")), num(src.get("tr", ".25n"))
    tstop, step = num(sp.get("tstop", "14n")), num(sp.get("step", "20p"))
    rs = num(case.get("rs", 10))
    h, _, total = depth(case, n)
    if src.get("kind") == "pulse":
        # серия «волн» (подъём tr, полка width, спад tr, период period). Все времена источника
        # округлены до кратных TD отрезка: иначе изломы PULSE несоизмеримы с задержками линии,
        # и ngspice тонет в точках излома (B-источник с гауссом не сходится по постоянному току)
        q = td * total
        r = lambda x: max(1, round(num(x) / q)) * q
        pw, per, tr, delay = r(src.get("width", "1n")), r(src.get("period", "10n")), r(src.get("tr", ".5n")), r(src.get("delay", ".3n"))
        vsrc = f"PULSE(0 {v} {delay:.6g} {tr:.6g} {tr:.6g} {pw:.6g} {per:.6g})"
        if src.get("bipolar"):    # гребень и следом впадина — как волна от лопатки, ∫V dt = 0
            vneg = f"PULSE(0 {-v} {delay + pw + 2 * tr:.6g} {tr:.6g} {tr:.6g} {pw:.6g} {per:.6g})"
    else:
        vsrc = f"PULSE(0 {v} {delay} {tr} {tr} 1 2)"
    zs, tds = [z0 / hh ** .5 for hh in h], [td * total] * n
    lines = [f"* {case.get('id', 'case')}",
             *([f"V1 drv mid {vsrc}", f"V2 mid 0 {vneg}"] if src.get("kind") == "pulse" and src.get("bipolar") else [f"V1 drv 0 {vsrc}"]),
             f"RS drv x0 {rs}"]
    # неоднородная линия: у T ослаблен контроль точек излома (REL/ABS, по умолчанию 1). Иначе при почти
    # согласованном конце ngspice дробит шаг без конца (20 отрезков >8 с); расхождение с REL=1 — ≤2 % пика
    bk = " REL=10 ABS=10" if case.get("profile") or case.get("rload") == "match" else ""
    lines += [f"T{i} x{i} 0 x{i + 1} 0 Z0={zs[i]:.6g} TD={tds[i]:.6g}{bk}" for i in range(n)]
    td = min(tds)
    if case.get("rload") == "match":
        lines.append(f"RL x{n} 0 {zs[-1]:.6g}")
    elif case.get("rload") is not None:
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
        if case.get("profile") or case.get("rload") == "match":
            c["meta"] = wave_meta(sp, case)
            continue
        rl, rs = num(case["rload"]) if case.get("rload") is not None else float("inf"), num(case.get("rs", 10))
        final = v if rl == float("inf") else v * rl / (rs + rl)     # уровень по постоянному току
        peak, low = max(far), min(far[len(far) // 3:])
        band = .05 * max(abs(final), 1e-9)
        settle = next((res["t"][i] for i in range(len(far) - 1, -1, -1) if abs(far[i] - final) > band), 0.0)
        c["meta"] = {"final": round(final, 3), "peak": round(peak, 3), "overshoot_pct": round((peak - final) / max(final, 1e-9) * 100, 1),
                     "undershoot": round(low, 3), "settle_ns": round(settle * 1e9, 2), "settled": settle < res["t"][-1] * .9, "v": v}
    return res


def wave_meta(sp: dict, case: dict) -> dict:
    """Числа для кадра неоднородной линии — отдельным прогоном с одной волной (серия волн
    накладывает отражения на следующие волны): gain — высота на мелком участке к высоте
    падающей волны на глубоком; refl_pct — отражённая волна у начала к падающей (знак сохраняется)."""
    src, ln = dict(sp.get("source", {})), sp.get("line", {})
    n = int(ln.get("segments", 40))
    h, xs, total = depth(case, n)
    one = {**sp, "source": {**src, "period": "1"}, "tstop": f"{num(ln.get('td', '2n')) * total * 2.6 + 4 * num(src.get('width', '1n')) + 4 * num(src.get('tr', '.5n'))}"}
    with tempfile.TemporaryDirectory() as d:
        out, cir = Path(d) / "one.txt", Path(d) / "one.cir"
        cir.write_text(netlist(one, case, out))
        subprocess.run(["ngspice", "-b", str(cir)], capture_output=True, text=True, timeout=sp.get("timeout", 300))
        rows = [list(map(float, r.split())) for r in out.read_text().splitlines()[1:] if r.strip()]
    t, X = [r[0] for r in rows], [r[1:] for r in rows]
    pr = case.get("profile") or {}
    x0, x1 = float(pr.get("x0", 1)), float(pr.get("x1", 1))
    k_in = max(1, min(range(n + 1), key=lambda k: abs(xs[k] - min(.15, x0 / 2))))   # точка на глубоком участке
    i_inc = max(range(len(t)), key=lambda i: X[i][k_in])
    inc = X[i_inc][k_in]
    w = (2 if src.get("bipolar") else 1) * 2 * (num(src.get("width", "1n")) + 2 * num(src.get("tr", ".25n")))
    after = [i for i in range(len(t)) if t[i] > t[i_inc] + w]
    i_r = max(after, key=lambda i: abs(X[i][k_in]), default=None)
    refl = X[i_r][k_in] if i_r is not None else 0.0
    k_sh = [k for k in range(n + 1) if xs[k] >= x1 + .02] or [n]
    shallow = max(X[i][k] for i in range(len(t)) for k in k_sh)
    return {"incident": round(inc, 4), "gain": round(shallow / max(inc, 1e-9), 3),
            "refl_pct": round(refl / max(inc, 1e-9) * 100, 1),
            "z_ratio": round((1 / min(h)) ** .5, 3), "h": [round(x, 4) for x in h], "xs": [round(x, 5) for x in xs],
            "delay_rel": round(total, 4), "peak": round(max(max(r) for r in X), 4), "v": num(src.get("v", 1)),
            "overshoot_pct": 0.0, "settle_ns": 0.0}
