# Как расширять движок

Делать только когда сцену нельзя собрать из существующего (SKILL.md §5), и сначала записать
пробел в ENGINE.md §11. Минимальное расширение в рамках задачи — можно; переделку архитектуры —
согласовать с пользователем.

## Карта кода `tools/scene/`

| Файл | Что |
|---|---|
| `render.py` | CLI: YAML → (ngspice) → Chromium с GPU → PNG / sheet / lint.json / MP4 / MOV |
| `sim/ngspice.py` | спека `spice` → нетлист → `ngspice -b` → V(x, t) и метрики |
| `src/main.js` | `KS.load/seek/lint/inspect`, выбор источника модели и скина, подписи и lint |
| `src/layout.js` | граф → ELK → модель |
| `src/recipes/*.js` | рецепты: функция `(params) → модель` |
| `src/board.js` | скин board: three.js, камера, сборка, `flow`, `moves`, `signal` |
| `src/parts.js` | параметрические корпуса, плата, дорожка-лента, контуры |
| `src/flat.js` | скин flat (SVG) |
| `src/timing.js` | модель канала, сцены `timing` и `eye` |
| `src/spice.js` | сцены по ngspice, мини-осциллограф `makeScope` |
| `src/geom.js` | ломаные, скосы, оболочки, SAT |
| `scene.css` | стили подписей; цвета — только `var(--…)` из tokens.css |

Бандл `dist/scene.js` пересобирается сам, если `src/` новее.

## Модель «плата» (общий формат рецептов и графа)

```js
{
  board: { w, h, form: "plain" | "dimm", fingers? },          // мм, y вниз (вид сверху)
  parts: [{ id, pkg, x, y, w, h, mark?, label?, sub?, accent?, group?, pins? }],  // центр корпуса
  traces: [{ id, pts: [[x, y], …], kind: "main"|"dim"|"accent", group, lanes?, gap?, width?, label?, from?, to? }],
}
```

Дорожки ортогональные; скосы 45° скин добавляет сам (`chamfer`).

## Новый рецепт

1. `src/recipes/<имя>.js`: экспортировать функцию `(opt) → модель`. Координаты в мм; разумные
   параметры — через `opt` с умолчаниями. Группы называть по смыслу — ими пользуются `build.order`,
   `flow`, `labels`, `moves`.
2. Подключить в `RECIPES` в `src/main.js`.
3. Пример спеки в `tools/scene/specs/<тема>/`, проверить `board` и `flat`.
4. Описать группы и параметры в `references/genres.md` (раздел B).

## Новый корпус

`makePart` в `src/parts.js`: новый `case`. Собрать из `box(w, h, d, x, y, z)` (низ на y),
корпус — `C.body` с контуром `ink`, металл — `C.metal` без контура, вернуть `top` (высота крышки).
Размеры брать из даташита/JEDEC, не на глаз. Для сложных форм — импорт KiCad (ниже).

## Новое явление в модели канала

`src/timing.js`: функция-искажение по образцу `xtalk`/`noise` (детерминированно, seed),
подключить в `impaired()`. Числа, которые попадут в кадр, — вернуть в `stats`.

## Новый вариант в ngspice

`sim/ngspice.py`, `netlist()`: новые поля варианта (например, потери линии, второй приёмник,
ODT на VDDQ/2). Метрики — в `run()` → `meta`. Проверить сходимость: результат не должен
меняться при `segments` ×2. Внутренний шаг уже ограничен `td_отрезка/4` (без этого 48 отрезков висли).

## Импорт моделей KiCad (ещё не сделан, этап 3)

`kicad-cli` 10 и библиотека `/usr/share/kicad/3dmodels` установлены. Путь: временная
`.kicad_pcb` с одним footprint → `kicad-cli pcb export glb --subst-models` (справочник:
`docs/imported/kicad_cli.pdf`, с. 18) → `GLTFLoader` → перекрасить материалы в токены
(иначе модель выбьется из стиля D1). Атрибуцию модели — в её `meta.json`.

## После любого расширения

- Перерендерить эталоны `docs/planning/engine_refs/approved/*.yaml` и сравнить с PNG.
- Перерендерить `tools/scene/specs/*` — ничего не должно сломаться (`lint` пустой, `stats` прежние).
- Записать в журнал ENGINE.md, закрыть строку пробела.
