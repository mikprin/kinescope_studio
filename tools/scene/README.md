# tools/scene — движок сцен (прототип)

Сцены для меток `[ДВИЖОК]`: платы, блок-схемы, позже схемы с симуляцией и тайминги.
Общий контекст, решения и пробелы: [docs/generated/ENGINE.md](../../docs/generated/ENGINE.md).

```sh
tools/scene/render.py tools/scene/specs/ddr5            # PNG + контактный лист + lint для каждой спеки
tools/scene/render.py spec.yaml --mp4                   # плюс видео (или --mov: ProRes 4444 с альфой)
tools/scene/render.py spec.yaml --at 3.6 -o /tmp/x      # кадр в момент t
```

Первый запуск сам делает `npm install` и сборку `dist/scene.js` (esbuild); пересборка — при изменении `src/`.
Рядом с PNG пишется `<имя>.lint.json`: `lint` (перекрытия подписей, подпись шире корпуса,
подпись шины на корпусе, слабый наезд камеры) и `inspect` (мм и экранные рамки корпусов).

## Как устроено

```
spec.yaml ─► recipe (src/recipes/*.js)  ─┐
          └► graph  (src/layout.js, ELK) ─┴► модель «плата»: board, parts[], traces[]
                                              ├─► skin flat  (src/flat.js, SVG)
                                              └─► skin board (src/board.js + parts.js, three.js)
                                           подписи, lint, inspect — src/main.js
```

Стиль берётся из `tools/infographics/runtime/tokens.css` — свои цвета здесь не заводим.

## Поля спеки (прототип, не контракт)

| Поле | Что |
|---|---|
| `recipe: dimm` / `graph: {direction, nodes, edges}` | источник модели |
| `skin: board \| flat` | 3D или вид сверху |
| `camera: {elev, azim}` | наклон и поворот камеры, градусы |
| `frame: [x, y, w, h]` | прямоугольник кадра, куда вписывается плата |
| `build: {at, dur, order}` | сборка: дорожки, потом корпуса в порядке `order` (id или group) |
| `flow: [{group, at, dur, speed, spacing, accent}]` | точки бегут по дорожкам группы |
| `moves: [{at, dur, to, pad}]` | наезд: цель занимает 1/pad рамки `frame` |
| `labels: [{text, sub, target, side, accent}]` | выноски сверху/снизу кадра |
| узел графа: `{id, label, sub, w, h, pkg, accent}` | `pkg`: `block`, `bga`, `qfn`, `dfn`, `qfp`, `passive`, `inductor` |
| ребро графа: `{from, to, label, lanes, kind}` | `kind`: `main`, `dim`, `accent` |

## Временные диаграммы (`src/timing.js`)

Сигналы считает модель канала: звено 2-го порядка (`channel: {bw, zeta}`: полоса в долях
битовой частоты и затухание) + перекрёстная помеха от соседа (`xtalk: {bits|seed, phase, k}`)
+ шум (`noise: {sigma, seed}`). Всё детерминировано seed. Уровни нормированы: 0, 1, Vref = 0.5.

| Поле | Что |
|---|---|
| `timing: {channel, top, sweep, lanes}` | дорожки осциллографа; `sweep` — развёртка слева направо |
| дорожка `{label, sub, kind: strobe}` | строб; фаза подстраивается под момент чтения |
| дорожка `{label, bits, phase, dim}` | логический сигнал (например, сосед) |
| дорожка `{label, bits, sample: true, xtalk, noise, error_sub}` | линия данных: чтение, ряды «отправлено/прочитано», ошибки |
| `eye: {channel, panels: [{label, sub, seed, xtalk, noise, accent}]}` | глазковые диаграммы рядом |

Момент чтения не задаётся руками: берётся лучшая фаза чистого канала («тренировка»).
`render.py` печатает `stats`: ошибки, `ber`, фазу чтения, высоту и ширину глаза. Текст ошибки
строится из расчёта; если нужна ошибка в другом месте — меняйте seed, фазу или `k`, а не текст.

## Сцены по ngspice (`sim/ngspice.py`, `src/spice.js`)

Если в спеке есть `spice:`, `render.py` сначала строит нетлист и запускает `ngspice -b`, а
результат (V вдоль линии для каждого момента) передаёт странице. В браузере ngspice нет:
такую спеку можно рендерить только через `render.py`.

```yaml
spice:
  tstop: 16n
  step: 20p
  source: {v: 1, delay: .3n, tr: .25n}       # ступенька драйвера
  line: {z0: 50, td: 2n, segments: 40}       # 48 отрезков ngspice не тянет — см. ENGINE.md §11
  cases:
    - {id: open,   rs: 10, cload: 2p}        # rs — выходное сопротивление драйвера
    - {id: odt,    rs: 10, rload: 50, cload: 2p}
scene: compare                               # или по умолчанию — line
line_scene: {case: open, play: {at: .8, dur: 7.6}, driver_sub: "…"}
compare_scene: {rows: [{case, label, sub, accent}]}
```

Выброс, время установления и уровень (по постоянному току) считаются в Python и печатаются при рендере.

## Сигнал из ngspice на 3D-плате

В сцене со `skin: board` (рецепт или граф) блок `spice:` + `signal:` выводят V(x, t) прямо над
дорожкой: «стенка» высотой `height` мм на вольт. Узлы линии ngspice ложатся на дорожку
равномерно по длине дуги.

```yaml
recipe: link                      # CPU → змейка → DRAM; params: {series_r, term_r, meanders, amp}
signal: {trace: sig, case: open, height: 7, play: {at: 2, dur: 7.6}, scope: {rect: [x, y, w, h]}}
spice: {…как выше…}
```

## Эксперты MoE (`src/experts.js`)

`experts:` — сетка экспертов одного слоя MoE (по умолчанию 16 × 32), маршрутизатор, общий эксперт
и Σ. Поток токенов строится по seed до первого кадра: маршрутизация (`route`), тепло по числу вызовов
(`heat`), кэш «на видеокарте» вокруг самых горячих (`cache`), смена темы (`topics`), «кто под рукой»
(`prior`). `stats`: `cache_hit` по темам (в кадр не выводится), `cache_churn`. Поля и проверенные
значения — `skills/own/scene/references/genres.md`, раздел I; примеры —
`episodes/2026-12-strata-moe/03_assets/scenes/`.
