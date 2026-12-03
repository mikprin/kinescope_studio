# Секреты

Все ключи и токены лежат в `secrets/` в корне репозитория. Папка в `.gitignore`, в git попадает только `secrets/README.md`.

```
secrets/
└── youtube/
    ├── client_secret.json
    └── token.json
```

Строковые API-ключи — в `.env` (тоже в `.gitignore`), шаблон — `.env.example`.

Секреты не пишутся в логи и артефакты.
