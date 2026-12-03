# secrets/

Локальные ключи и токены. Всё содержимое этого каталога, кроме этого README,
исключено из git через `.gitignore`.

Правила и раскладка файлов: [docs/standards/SECRETS.md](../docs/standards/SECRETS.md).

```
secrets/
└── youtube/
    ├── client_secret.json   # OAuth-клиент (Desktop app) из Google Cloud Console
    └── token.json           # refresh token, создаётся при первом входе
```

Права доступа: `chmod 700 secrets secrets/* && chmod 600 secrets/*/*`.
