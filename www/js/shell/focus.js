// Focus movement for console mode. Pure logic (no DOM), so it can be unit-tested.
// A screen is a set of zones. A zone is a grid of `count` items in `cols` columns (a row has cols = count,
// a list has cols = 1), and up / down / left / right name the zone you reach by leaving it that way.

const clamp = (i, n) => Math.max(0, Math.min(n - 1, i));

// memory: zone id -> the index last focused there.
export function move(zones, pos, dir, memory = {}) {
  const zone = zones.find(z => z.id === pos.zone);
  if (!zone) return pos;
  const { count, cols } = zone, i = pos.index, col = i % cols, lastRow = Math.floor((count - 1) / cols);
  if (dir === 'left' && col > 0) return { zone: zone.id, index: i - 1 };
  if (dir === 'right' && col < cols - 1 && i < count - 1) return { zone: zone.id, index: i + 1 };
  if (dir === 'up' && i >= cols) return { zone: zone.id, index: i - cols };
  if (dir === 'down' && Math.floor(i / cols) < lastRow) return { zone: zone.id, index: clamp(i + cols, count) };
  // Leaving the zone: carry on past empty ones.
  const seen = new Set([zone.id]);
  for (let next = zone[dir]; next && !seen.has(next);) {
    seen.add(next);
    const z = zones.find(x => x.id === next);
    if (!z) break;
    if (z.count) return { zone: z.id, index: clamp(memory[z.id] ?? 0, z.count) };
    next = z[dir];
  }
  return pos;
}

// Where focus goes when a screen is shown again and its items may have changed. -1 when it is empty.
export function restore(keys, saved) {
  if (!keys.length) return -1;
  if (!saved) return 0;
  if (keys[saved.index] === saved.key) return saved.index;
  const i = keys.indexOf(saved.key);
  return i >= 0 ? i : clamp(saved.index, keys.length);
}
