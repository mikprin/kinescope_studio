/* Линейные иконки в стиле логотипа: сетка 64×64, только обводка, скруглённые концы,
 * узлы — кольца. Класс "a" — акцентная деталь, "d" — второстепенная (серая).
 * Новая иконка: те же правила, не больше 6–8 элементов, без заливок. */
window.KS_ICONS = {
  chip: `
    <rect x="16" y="16" width="32" height="32" rx="4"/>
    <path d="M24 8v8M32 8v8M40 8v8M24 48v8M32 48v8M40 48v8M8 24h8M8 32h8M8 40h8M48 24h8M48 32h8M48 40h8"/>
    <circle class="a" cx="32" cy="32" r="5"/>`,
  npu: `
    <rect x="12" y="12" width="40" height="40" rx="5"/>
    <path d="M20 4v8M32 4v8M44 4v8M20 52v8M32 52v8M44 52v8"/>
    <path class="d" d="M24 26l8 12M40 26l-8 12M24 26h16"/>
    <circle class="a" cx="24" cy="26" r="3.5"/><circle class="a" cx="40" cy="26" r="3.5"/><circle class="a" cx="32" cy="38" r="3.5"/>`,
  gpu: `
    <rect x="6" y="16" width="52" height="28" rx="3"/>
    <circle cx="22" cy="30" r="8"/><circle cx="42" cy="30" r="8"/>
    <circle class="a" cx="22" cy="30" r="2"/><circle class="a" cx="42" cy="30" r="2"/>
    <path class="d" d="M14 44v6h28v-6M18 50v-3M24 50v-3M30 50v-3M36 50v-3"/>`,
  memory: `
    <rect x="4" y="20" width="56" height="20" rx="2"/>
    <rect class="d" x="10" y="25" width="10" height="10"/><rect class="d" x="27" y="25" width="10" height="10"/><rect class="d" x="44" y="25" width="10" height="10"/>
    <path d="M10 40v6M16 40v6M22 40v6M28 40v6M36 40v6M42 40v6M48 40v6M54 40v6"/>`,
  server: `
    <rect x="10" y="8" width="44" height="14" rx="3"/>
    <rect x="10" y="25" width="44" height="14" rx="3"/>
    <rect x="10" y="42" width="44" height="14" rx="3"/>
    <circle class="a" cx="18" cy="15" r="2"/><circle class="a" cx="18" cy="32" r="2"/><circle class="a" cx="18" cy="49" r="2"/>
    <path class="d" d="M30 15h16M30 32h16M30 49h16"/>`,
  laptop: `
    <rect x="12" y="12" width="40" height="28" rx="3"/>
    <path d="M4 48h56l-4 6H8z"/>
    <path class="d" d="M28 48h8"/>`,
  phone: `
    <rect x="20" y="6" width="24" height="52" rx="5"/>
    <path class="d" d="M28 51h8"/>`,
  cloud: `
    <path d="M18 46h30a10 10 0 0 0 0-20 14 14 0 0 0-27-3 11 11 0 0 0-3 23z"/>`,
  code: `
    <path d="M22 18L8 32l14 14M42 18l14 14-14 14"/>
    <path class="a" d="M36 12L28 52"/>`,
  doc: `
    <path d="M16 6h22l12 12v40H16z"/>
    <path d="M38 6v12h12"/>
    <path class="d" d="M24 30h18M24 38h18M24 46h12"/>`,
  mic: `
    <rect x="24" y="6" width="16" height="30" rx="8"/>
    <path d="M16 30a16 16 0 0 0 32 0M32 46v10M24 56h16"/>`,
  lock: `
    <rect x="14" y="28" width="36" height="28" rx="4"/>
    <path d="M22 28v-8a10 10 0 0 1 20 0v8"/>
    <circle class="a" cx="32" cy="42" r="4"/>`,
  unlock: `
    <rect x="14" y="28" width="36" height="28" rx="4"/>
    <path d="M22 28v-8a10 10 0 0 1 19-4"/>
    <circle class="a" cx="32" cy="42" r="4"/>`,
  bolt: `
    <path d="M36 4L14 36h16l-4 24 24-34H34z"/>`,
  fan: `
    <circle cx="32" cy="32" r="26"/>
    <circle class="a" cx="32" cy="32" r="5"/>
    <path d="M32 27c0-10 8-16 14-12M36 35c9 5 9 14 3 17M28 34c-9 4-17-1-15-8"/>`,
  disk: `
    <ellipse cx="32" cy="14" rx="20" ry="7"/>
    <path d="M12 14v36c0 4 9 7 20 7s20-3 20-7V14"/>
    <path class="d" d="M12 32c0 4 9 7 20 7s20-3 20-7"/>`,
  user: `
    <circle cx="32" cy="22" r="11"/>
    <path d="M10 56c2-12 11-18 22-18s20 6 22 18"/>`,
  like: `
    <path d="M10 30h10v24H10z"/>
    <path d="M20 32l9-17c4-1 7 2 6 7l-2 8h15c3 0 5 3 4 6l-4 15c-1 3-3 3-5 3H20"/>`,
  reply: `
    <path d="M8 12h48v30H30l-12 10V42H8z"/>
    <path class="d" d="M18 24h28M18 32h18"/>`,
  globe: `
    <circle cx="32" cy="32" r="24"/>
    <path class="d" d="M8 32h48M32 8c-8 8-8 40 0 48M32 8c8 8 8 40 0 48"/>`,
  warn: `
    <path d="M32 6L58 54H6z"/>
    <path class="a" d="M32 24v14"/><circle class="a" cx="32" cy="46" r="1.5"/>`,
  home: `
    <path d="M8 30L32 10l24 20"/>
    <path d="M14 26v30h36V26"/>
    <rect class="d" x="26" y="38" width="12" height="18"/>`,
  terminal: `
    <rect x="6" y="10" width="52" height="44" rx="4"/>
    <path d="M16 26l8 6-8 6"/>
    <path class="a" d="M30 40h14"/>`,
};
