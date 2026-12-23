export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = ms => { if (!(ms > 0) || !isFinite(ms)) return '0:00'; const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const keyOf = t => `${t.provider}:${t.id}`;
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const ICON = {
  games: svg('<rect x="3" y="7" width="18" height="11" rx="4"/><path d="M8 10.5v4M6 12.5h4M15 11.5h.01M17.5 13.5h.01"/>'),
  music: svg('<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>'),
  web: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'),
  settings: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  play: svg('<path class="fill" d="M7 4l13 8-13 8z"/>'),
  pause: svg('<rect class="fill" x="6" y="4" width="4" height="16" rx="1"/><rect class="fill" x="14" y="4" width="4" height="16" rx="1"/>'),
  prev: svg('<path d="M6 5v14M19 5 9 12l10 7z"/>'),
  next: svg('<path d="M18 5v14M5 5l10 7-10 7z"/>'),
};
export const cover = (src, fallback = ICON.music) => `<span class="cs-cv">${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" draggable="false">` : fallback}</span>`;
// Attributes that make an element focusable by the shell: its zone and its place in it.
export const at = (zone, i) => `data-z="${zone}" data-i="${i}" tabindex="-1"`;
