// Reads the text files in which Steam lists its libraries and installed games. Pure: text in, data out.
const NOT_GAMES = new Set(['228980']);   // Steamworks Common Redistributables

// Steam's format: "key" "value" or "key" { ... }. Whatever can be read of a damaged file is returned.
function parseVdf(text) {
  const root = Object.create(null), stack = [root];
  let key = null;
  for (const [, str, brace] of String(text).matchAll(/"((?:\\[\s\S]|[^"\\])*)"|([{}])/g)) {
    if (brace === '}') { if (stack.length > 1) stack.pop(); key = null; }
    else if (brace === '{') { const o = Object.create(null); if (key !== null) stack.at(-1)[key] = o; stack.push(o); key = null; }
    else {
      const s = str.replace(/\\([\s\S])/g, (m, c) => ({ n: '\n', t: '\t' }[c] ?? c));
      if (key === null) key = s; else { stack.at(-1)[key] = s; key = null; }
    }
  }
  return root;
}

function libraryPaths(text) {
  const all = parseVdf(text).libraryfolders;
  return all && typeof all === 'object' ? Object.values(all).map(f => f?.path).filter(p => typeof p === 'string' && p) : [];
}

// StateFlags: 4 = installed, 2 = has to be updated before it starts.
function gameFrom(text) {
  const a = parseVdf(text).AppState;
  if (!a || typeof a !== 'object' || !/^\d{1,10}$/.test(a.appid) || NOT_GAMES.has(a.appid) || typeof a.name !== 'string' || !a.name) return null;
  const flags = Number(a.StateFlags) || 0;
  if (!(flags & 4)) return null;
  return { id: a.appid, name: a.name, updateNeeded: !!(flags & 2), lastPlayed: (Number(a.LastPlayed) || 0) * 1000 };
}

// Last played first, then the never-played ones by name. A game found in two libraries counts once.
function sortGames(list) {
  const one = new Map();
  for (const g of list) if (!one.has(g.id) || one.get(g.id).lastPlayed < g.lastPlayed) one.set(g.id, g);
  return [...one.values()].sort((a, b) => b.lastPlayed - a.lastPlayed || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

module.exports = { parseVdf, libraryPaths, gameFrom, sortGames };
