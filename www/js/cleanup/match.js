// Library cleanup: deciding when two library entries are the same recording.
// Plain rules, no AI. When unsure, the answer is "not the same" (a missed merge is harmless,
// a wrong merge hides a song behind a different version).
//
// Rules, in order:
//  1. Same service and id: the same entry.
//  2. Both have an ISRC: equal ISRCs are the same recording (unless their lengths differ by more than
//     ISRC_SLACK_MS, which means one file is mislabelled); different ISRCs are never merged.
//  3. Otherwise: same base title, same version markers (live, remix, acoustic, edit…), same artist,
//     and both lengths known and within DURATION_SLACK_MS of each other.

export const DURATION_SLACK_MS = 2000;
export const ISRC_SLACK_MS = 5000;

export const trackKey = t => `${t.provider}:${t.id}`;

// Lowercase, no accents or punctuation, '&' -> 'and'. Keeps letters of every script.
export function norm(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Words in brackets or after " - " that don't change the recording.
const NEUTRAL = /^(official( music| lyrics?)?( video| audio)?|(music |lyrics? |lyric |hd |hq |4k )?video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv|m v|explicit|(\d{4} )?(digital(ly)? )?re ?master(ed)?( \d{4})?( version)?|re ?master(ed)? \d{4}|(album|single|original|lp|stereo) version|original( mix)?|from .*|(feat|ft|featuring|with) .*|\d{4})$/;

// Version markers. Two entries are only merged when they carry the same set.
const VERSIONS = [
  ['live', /\blive\b|\bconcert\b|\bsessions?\b|\bunplugged\b/],
  ['remix', /\bre ?mix(ed)?\b|\brmx\b|\bmix\b|\bdub\b|\bbootleg\b|\bvip\b/],
  ['edit', /\bedit\b|\bradio version\b/],
  ['extended', /\bextended\b|\bclub\b/],
  ['acoustic', /\bacoustic\b/],
  ['instrumental', /\binstrumental\b|\bkaraoke\b|\bbacking track\b/],
  ['acapella', /\ba ?cappella\b|\bacapella\b|\bvocals? only\b/],
  ['demo', /\bdemo\b/],
  ['cover', /\bcover\b/],
  ['speed', /\bsped up\b|\bslowed\b|\breverb\b|\bnightcore\b|\b8d\b/],
  ['orchestral', /\borchestral\b|\bsymphonic\b/],
  ['rerecorded', /\bre ?recorded\b|\btaylors version\b/],
  ['mono', /\bmono\b/],
  ['clean', /\bclean\b|\bcensored\b/],
];

// "Title (Live at X) [Remix]" -> { base: 'title', versions: ['live','remix'] }
export function titleParts(t) {
  let title = String(t.title ?? '');
  const extras = [];
  let artistHint = null;
  // YouTube and some files: "Artist - Title". Take the left side as an extra artist name.
  const dash = title.split(/\s+[-–—]\s+/);
  if (dash.length > 1 && (t.provider === 'youtube' || artistsOf(t).some(a => a === artistNorm(dash[0])))) {
    artistHint = artistNorm(dash[0]);
    title = dash.slice(1).join(' - ');
  }
  title = title.replace(/[([{]([^)\]}]*)[)\]}]/g, (_, inner) => { extras.push(inner); return ' '; });
  const rest = title.split(/\s+[-–—]\s+/);
  if (rest.length > 1) { extras.push(...rest.slice(1)); title = rest[0]; }
  // "Song ft. Someone" without brackets
  title = title.replace(/\s(feat\.?|ft\.?|featuring)\s.*$/i, '');
  const versions = new Set();
  for (const raw of extras) {
    const e = norm(raw);
    if (!e || NEUTRAL.test(e)) continue;
    let hit = false;
    for (const [name, re] of VERSIONS) if (re.test(e)) { versions.add(name); hit = true; }
    const v = /^(.+?) version$/.exec(e);
    if (!hit && v) { versions.add(`v:${v[1]}`); hit = true; }
    // Unknown words in brackets ("(Dave's Song)", "[Part 2]") make it a different title.
    if (!hit) versions.add(`x:${e}`);
  }
  return { base: norm(title), versions: [...versions].sort(), artistHint };
}

function artistNorm(s) {
  return norm(s).replace(/^the /, '').replace(/ ?(vevo|official|topic)$/, '').replace(/ ?(vevo|official|topic)$/, '').trim();
}
// Every artist name on an entry, normalized.
export function artistsOf(t) {
  const names = t.artists?.length ? t.artists.map(a => a.name) : String(t.artist ?? '').split(/\s*[,;]\s*|\s+(?:feat\.?|ft\.?|featuring|x)\s+/i);
  const out = names.map(artistNorm).filter(Boolean);
  const whole = artistNorm(t.artist);
  if (whole && !out.includes(whole)) out.push(whole);
  return out;
}
const PLACEHOLDER_ARTIST = /^(local file|unknown( artist)?|various( artists)?|)$/;

function sameArtist(a, b, pa, pb) {
  const A = artistsOf(a).filter(x => !PLACEHOLDER_ARTIST.test(x));
  const B = artistsOf(b).filter(x => !PLACEHOLDER_ARTIST.test(x));
  if (pa.artistHint) A.push(pa.artistHint);
  if (pb.artistHint) B.push(pb.artistHint);
  if (!A.length || !B.length) return false;
  // The main artist of either one has to be credited on the other.
  return B.includes(A[0]) || A.includes(B[0]) || (pa.artistHint && B.includes(pa.artistHint)) || (pb.artistHint && A.includes(pb.artistHint));
}

// Real length of the recording in ms, or 0 when unknown. Apple entries are 30-second previews, so their
// `duration` is the preview's; `trackMs` is the full song's.
export function lengthOf(t) {
  if (t.trackMs > 0) return t.trackMs;
  if (t.provider === 'apple') return 0;
  return t.duration > 0 ? t.duration : 0;
}
const isrcOf = t => String(t.isrc || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Why a and b are the same recording ('same' | 'isrc' | 'match'), or null.
export function sameRecording(a, b) {
  if (trackKey(a) === trackKey(b)) return 'same';
  const la = lengthOf(a), lb = lengthOf(b);
  const ia = isrcOf(a), ib = isrcOf(b);
  if (ia && ib) {
    if (ia !== ib) return null;
    if (la && lb && Math.abs(la - lb) > ISRC_SLACK_MS) return null;
    return 'isrc';
  }
  if (!la || !lb || Math.abs(la - lb) > DURATION_SLACK_MS) return null;
  const pa = titleParts(a), pb = titleParts(b);
  if (!pa.base || pa.base !== pb.base) return null;
  if (pa.versions.join('|') !== pb.versions.join('|')) return null;
  if (!sameArtist(a, b, pa, pb)) return null;
  return 'match';
}

export const pairKey = (k1, k2) => (k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`);

// Find duplicate groups in `tracks`.
//  existing: Map groupId -> array of member tracks already merged
//  split:    Set of pairKey()s the user split apart (never merged again)
// Returns { joins: [{ group, tracks, reason }] } where group is an existing group id or null for a new group.
// A track only joins a group when it matches every member, so chains of near-matches can't drift.
export function findDuplicates(tracks, existing = new Map(), split = new Set()) {
  const memberOf = new Map();
  for (const [g, members] of existing) for (const m of members) memberOf.set(trackKey(m), g);
  // Bucket by ISRC and by base title so this stays fast on big libraries.
  const buckets = new Map();
  const put = (k, t) => { if (!k) return; let b = buckets.get(k); if (!b) buckets.set(k, b = new Map()); b.set(trackKey(t), t); };
  for (const t of tracks) {
    if (!t || t.provider == null || t.id == null) continue;
    put(isrcOf(t) && `i:${isrcOf(t)}`, t);
    put(titleParts(t).base && `t:${titleParts(t).base}`, t);
  }
  for (const [g, members] of existing) for (const m of members) {
    put(isrcOf(m) && `i:${isrcOf(m)}`, m);
    put(titleParts(m).base && `t:${titleParts(m).base}`, m);
  }
  const groups = new Map();   // id -> { members: [tracks], fresh: [tracks], reason }
  for (const [g, members] of existing) groups.set(g, { id: g, members: members.slice(), fresh: [], reasons: new Set(), existing: true });
  let n = 0;
  const placed = new Map(memberOf);
  for (const bucket of buckets.values()) {
    if (bucket.size < 2) continue;
    const list = [...bucket.values()];
    for (const t of list) {
      const k = trackKey(t);
      if (placed.has(k)) continue;
      let home = null, why = null;
      for (const other of list) {
        const ok = placed.get(trackKey(other));
        if (!ok || ok === home) continue;
        const grp = groups.get(ok);
        const reasons = grp.members.map(m => !split.has(pairKey(k, trackKey(m))) && sameRecording(t, m));
        if (reasons.every(Boolean)) { home = ok; why = reasons.includes('isrc') ? 'isrc' : 'match'; break; }
      }
      if (!home) {
        // Start a new group with the first unplaced entry it matches.
        for (const other of list) {
          const ko = trackKey(other);
          if (ko === k || placed.has(ko) || split.has(pairKey(k, ko))) continue;
          const r = sameRecording(t, other);
          if (r && r !== 'same') {
            home = `new${n++}`; groups.set(home, { id: home, members: [other], fresh: [other], reasons: new Set([r]) });
            placed.set(ko, home); why = r; break;
          }
        }
      }
      if (!home) continue;
      const grp = groups.get(home);
      grp.members.push(t); grp.fresh.push(t); grp.reasons.add(why); placed.set(k, home);
    }
  }
  const joins = [];
  for (const grp of groups.values()) {
    if (!grp.fresh.length) continue;
    if (!grp.existing && grp.members.length < 2) continue;
    joins.push({ group: grp.existing ? grp.id : null, tracks: grp.fresh, reason: grp.reasons.has('isrc') ? 'isrc' : 'match' });
  }
  return { joins };
}

// Which member to play: the best full-length source available on this device.
// Your own file > Spotify > YouTube > Apple (a 30-second preview never beats a full song).
export const SOURCE_RANK = { local: 4, spotify: 3, youtube: 2, apple: 1 };
export function rankSources(members, available = () => true) {
  return members.filter(available).sort((a, b) => (SOURCE_RANK[b.provider] || 0) - (SOURCE_RANK[a.provider] || 0));
}
