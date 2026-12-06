# Жанры сцен: поля и проверенные значения

Общие поля любой спеки:

| Поле | Что | Совет |
|---|---|---|
| `ref` | шифр `FIG.NN · ТЕМА` | нумерация сквозная по эпизоду |
| `title` | заголовок-утверждение | занимает верх кадра до y ≈ 200 px |
| `duration` | длина сцены, с | 4–10 |
| `bg` | `plate` (графит) или `none` (альфа) | `none` — поверх видео |

Кадр 1920×1080, поля 112 px. Рабочие примеры всех жанров: `tools/scene/specs/*/`.

---

## A. Граф (блок-схема) — `graph`

Агент описывает только узлы и связи; ELK раскладывает, рёбра разводятся со скосами 45°.

```yaml
ref: "FIG.03 · ДВА ПОДКАНАЛА"
title: "Как ходят данные"
skin: flat                  # flat — вид сверху SVG; board — те же узлы корпусами на 3D-плате
camera: {elev: 48, azim: -10}   # только для board
frame: [112, 230, 1696, 760]    # куда вписать схему; с title верх ≥ 230
duration: 4
graph:
  direction: UP             # UP: источники внизу; DOWN, RIGHT, LEFT
  spacing: 10               # между узлами, мм
  layer_gap: 18             # между слоями
  nodes:
    - {id: mc,  label: "Контроллер памяти", sub: CPU, w: 120, h: 18, pkg: block}
    - {id: rcd, label: RCD, w: 26, h: 18, pkg: block, accent: true}
    - {id: dramA, label: "SDRAM ×10", sub: "подканал A", w: 48, h: 20, pkg: block}
  edges:
    - {from: mc, to: rcd, label: CA, lanes: 3, kind: main}   # lanes — шина из N дорожек
    - {from: rcd, to: dramA}                                  # kind: main | dim | accent
```

- Размеры узлов — в мм условной платы; текст 30 px должен влезть (`lint`: `label-wider-than-part`).
- Порядок узлов и рёбер в YAML влияет на порядок в раскладке (model order) — ставьте в порядке
  чтения слева направо.
- `pkg: block` — блок с ножками. Для «настоящих» чипов в графе: `bga`, `qfn`, `qfp`, `dfn`.
- Подписи рёбер ставятся автоматически в свободное место вдоль дорожки.
- Известно (ENGINE.md §11): нет портов — несколько рёбер сходятся в одну точку узла.

## B. Рецепт платы — `recipe`

```yaml
recipe: dimm                # dimm — DDR5 RDIMM; link — CPU → змейка → DRAM
params: {}                  # параметры рецепта (link: series_r, term_r, meanders, amp)
skin: board
camera: {elev: 40, azim: -14}   # elev 38–48, azim −10…−18 — проверено
frame: [112, 330, 1696, 520]
build: {at: .3, dur: 3.2, order: [rcd, pmic, spd, dramA, dramB, dbA, dbB, caps]}  # id или group
labels:                     # выноски — по возможности не нужны (D10)
  - {text: RCD, sub: "буфер команд", target: rcd, side: bottom, accent: true}
```

Группы рецепта `dimm`: `dramA`, `dramB`, `dbA`, `dbB`, `caps`; корпуса `rcd`, `pmic`, `spd`,
`tsA`, `tsB`; группы дорожек `ca`, `qcaA`, `qcaB`, `dqA`, `dqB`, `dqmA`, `dqmB`, `i3c`.
Рецепт `link`: корпуса `drv`, `rcv`, группы `caps`, `term`; дорожки `sig` (змейка) и `bg`.

## C. Анимация поверх платы — `flow`, `moves`

```yaml
flow:                       # точки бегут по дорожкам группы
  - {group: ca, at: 2.6, dur: 4.4, speed: 14, spacing: 3, accent: true}   # speed мм/с, spacing мм
  - {group: [qcaA, qcaB], at: 3.4, dur: 3.6, speed: 22, spacing: 4}
moves:                      # наезд камеры
  - {at: 4.0, dur: 1.8, to: [rcd, pmic], pad: 1.15}   # цель занимает 1/pad рамки frame
```

`pad` — ловушка: 3 означает «цель в треть кадра», и на узкой плате наезда почти не будет.
Для заметного наезда 1.1–1.5; `lint` предупредит `move-weak-zoom`.

## D. Дорожки осциллографа — `timing`

```yaml
duration: 6
timing:
  channel: {bw: .4, zeta: .55}   # полоса в долях битовой частоты, затухание: даёт ISI
  top: 330
  sweep: {at: .6, dur: 3.6}      # развёртка слева направо
  lanes:
    - {id: dqs, label: DQS, sub: "строб", kind: strobe, h: 90}       # фаза подстраивается сама
    - {id: dq1, label: DQ1, sub: "сосед", bits: "1100101001110010", phase: .3, dim: true, h: 90}
    - id: dq0
      label: DQ0
      sub: "данные"
      bits: "0110100001011001"
      sample: true                   # точки чтения, ряды «отправлено/прочитано», ошибки красным
      xtalk: {bits: "1100101001110010", phase: .3, k: .55}   # помеха от соседа
      noise: {sigma: .025, seed: 7}
      error_sub: "фронт соседа совпал с моментом чтения"     # пояснение; сам текст ошибки — из расчёта
```

- Момент чтения не задаётся: берётся лучшая фаза чистого канала («тренировка», ≈1.1 UI при
  bw .4 — канал задерживает сигнал).
- `stats` печатает `errors`, `ber`, `sample_phase_ui`. Ошибка не там или её нет — менять
  `xtalk.phase` (0.2–0.5), `k` (0.3–0.6), `noise.seed`, биты; смотреть `stats` снова.
- bw ≥ 0.9 — межсимвольных искажений почти нет; 0.3 — глаз почти закрыт.

## E. Глазковая диаграмма — `eye`

```yaml
duration: 6
eye:
  channel: {bw: .4, zeta: .55}
  top: 330
  h: 520
  panels:
    - {label: "Чистый канал", sub: "только межсимвольные искажения", seed: 11}
    - {label: "Сосед + шум", sub: "перекрёстная помеха и шум", seed: 11, accent: true,
       xtalk: {seed: 5, phase: .3, k: .3}, noise: {sigma: .025, seed: 9}}
```

`stats`: `eye_height` (доля размаха), `eye_width_ui`. Проверено: 89 % / 0.88 UI и 33 % / 0.42 UI.
Глаз закрыт — панель сама пишет «глаз закрыт» красным.

## F. Линия передачи в ngspice — `spice`

```yaml
duration: 9
line_scene: {case: open, play: {at: .8, dur: 7.6}, driver_sub: "R вых 10 Ом"}  # сцена по умолчанию
# scene: compare + compare_scene: {top, h, rows: [{case, label, sub, accent}]}  — сравнение вариантов
spice:
  tstop: 16n
  step: 20p
  source: {v: 1, delay: .3n, tr: .25n}     # ступенька драйвера
  line: {z0: 50, td: 2n, segments: 48}     # 40–96 отрезков; внутренний шаг ограничивается сам
  cases:
    - {id: open,   rs: 10, cload: 2p}            # rs — выходное сопротивление драйвера
    - {id: series, rs: 50, cload: 2p}            # 10 + 40 Ом последовательно
    - {id: odt,    rs: 10, rload: 50, cload: 2p} # терминатор на конце
```

`render.py` печатает по каждому варианту выброс и время установления (±5 % от уровня по
постоянному току). Проверено: open +74 %, series 0 % / 2.7 нс, odt +13 % / 6.6 нс.
Такую спеку можно рендерить только через `render.py` (ngspice запускается до страницы).

## G. Сигнал ngspice на 3D-плате — `signal`

```yaml
recipe: link
params: {series_r: true}         # резистор у драйвера на плате
skin: board
camera: {elev: 42, azim: -18}
frame: [112, 260, 1180, 640]     # плата слева, справа место под осциллограф
duration: 10
build: {at: .2, dur: 1.6, order: [drv, rcv, caps]}
signal:
  trace: sig                     # id дорожки рецепта
  case: series                   # вариант из spice.cases
  height: 7                      # мм «стенки» на вольт
  play: {at: 2.0, dur: 7.6}      # 16 нс симуляции растягиваются на 7.6 с
  scope: {rect: [1370, 420, 438, 260]}   # мини-осциллограф; scope: false — без него
spice: {…как в F, с одним вариантом…}
```

Напряжение узлов линии раскладывается вдоль дорожки по длине дуги: длина дорожки на плате
не обязана совпадать с электрической — задержку задаёт `line.td`.
