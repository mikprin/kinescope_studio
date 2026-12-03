# skills/

Скиллы в формате Agent Skills (`<name>/SKILL.md` + опциональные файлы и скрипты).
Один источник для Claude Code в этом репо и, позже, для агентов пайплайна.

```
skills/
├── own/        # свои скиллы, правим здесь
├── vendor/     # импортированные: копия + SOURCE (откуда, какой коммит). Руками не правим
└── _template/  # заготовка для нового скилла
```

## Новый свой скилл

```sh
cp -r skills/_template skills/own/<name>   # name: kebab-case, совпадает с name: во frontmatter
$EDITOR skills/own/<name>/SKILL.md
scripts/skills.sh link
```

## Импорт чужого скилла

```sh
scripts/skills.sh import <git-url> <путь-к-папке-скилла-в-репо> [ref]
# пример: scripts/skills.sh import https://github.com/org/repo skills/some-skill main
```

Скилл копируется в `skills/vendor/<name>/`, рядом пишется `SOURCE` (url, путь, ref, коммит, дата).
Обновить — повторить import с тем же именем (папка заменяется целиком).

**Перед `link` прочитать импортированный скилл целиком**, включая скрипты: агент будет
следовать его инструкциям и может запускать его код.

## Подключение

`scripts/skills.sh link` создаёт симлинки `.claude/skills/<name> → skills/{own,vendor}/<name>`.
Конфликт имён между own и vendor — ошибка. Новые скиллы Claude Code видит после перезапуска сессии.

`.claude/skills/` не в git: после клона или `git pull` с новыми скиллами запустить `scripts/skills.sh link`.

`scripts/skills.sh list` — что есть и что подключено.

`scripts/skills.sh disable|enable <name>...` — выключить/включить (список в `.claude/skills.disabled`, не в git).
