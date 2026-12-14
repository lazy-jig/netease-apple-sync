/**
 * Recording identity rules (v5).
 * Pure, zero-dependency, evidence-based rules with no song- or artist-specific hardcoding.
 */
import { toSimplified } from './t2s.js';

const HTML_ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

const FEATURE_RE_STR = '(?:feat(?:uring)?|ft|with)(?:\\.\\s*|\\s+)';
const FEATURE_GROUP_RE = new RegExp(`[(\\[]\\s*${FEATURE_RE_STR}([^\\])]+)[)\\]]`, 'gi');
const FEATURE_TAIL_RE = new RegExp(`\\s+${FEATURE_RE_STR}([^()\\[\\]]+?)(?=\\s+[-–—]\\s+|$)`, 'gi');
const GENRE_RE_STR = '(?:jersey\\s*(?:club)?|slap\\s*house|slaphouse|deep\\s*house|depphouse|bootleg|flip)';
const GENRE_END_RE = new RegExp(`(?:\\s+[-–—]\\s*|\\s+[x×]\\s*|\\s*#|\\s+)(${GENRE_RE_STR}(?:\\s+(?:mix|remix))?)\\s*$`, 'i');
const REMIXER_QUAL_RE = /^(.+?)\s+(?:remix|mix|flip|bootleg|rework|refix|edit)$/i;

const BONUS_TRACK_RE = /\s*[(\[]\s*(?:bonus\s+track|deluxe(?:\s+(?:edition|version))?)\s*[)\]]\s*$/i;
const CATALOG_TAG_BRACKET_RE = /[(\[]\s*(?:\d{4}\s+)?(?:remaster(?:ed)?(?:\s+\d{4})?|mono|stereo|digital\s+remaster|anniversary\s+edition)\s*[)\]]/gi;
const CATALOG_TAG_TAIL_RE = /\s+[-–—]\s+(?:\d{4}\s+)?(?:remaster(?:ed)?(?:\s+\d{4})?|mono|stereo)\s*$/i;
const FROM_RELEASE_RE = /\s*[(\[]\s*(?:from\s+["“][^"”]+["”]|from\s+(?:the\s+)?(?:original\s+)?(?:motion\s+picture|soundtrack|movie|film|series|netflix|disney|hbo|tv)[^)\]]*|inspired\s+by[^)\]]*|music\s+from[^)\]]*)[)\]]/gi;
const ALBUM_WRAPPER_RE = /[(\[]\s*(?:original\s+(?:mix|version)|album\s+version(?:\s*\(\s*(?:edited|explicit|clean)\s*\))?)\s*[)\]]/gi;

const GENERIC_MIX_WORDS = new Set([
  'club', 'radio', 'single', 'extended', 'original', 'album', 'vip', 'dub',
  'acoustic', 'instrumental', 'deluxe', 'clean', 'explicit', 'edited',
  'sped up', 'slowed', 'slowed down', 'reverb', 'slowed reverb', 'nightcore',
  'jersey', 'jersey club', 'slap house', 'slaphouse', 'deep house', 'house',
  'dance', 'electro', 'techno', 'trance', 'trap', 'bass', 'chill', 'lofi', 'lo fi',
  'piano', 'orchestral', 'symphonic', 'unplugged', 'live', 'studio', 'demo',
  'main', 'short', 'long', 'full', 'tv', 'video', 'movie', 'film', 'soundtrack',
  'japanese', 'korean', 'chinese', 'english', 'spanish', 'french', 'ver', 'version',
  'remix', 'mix', 'edit', 'bootleg', 'flip', 'mashup', 'medley', 'self',
]);

const NUM_WORDS = {
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
};
const DIGIT_TO_WORD = Object.fromEntries(Object.entries(NUM_WORDS).map(([k, v]) => [v, k]));
const ARTICLE_PREFIX_RE = /^(?:the|a|an)\s+/i;

const VERSION_PATTERNS = [
  ['live', /\blive\b(?:\s+(?:at|from|in|on|version|recording))?/i],
  ['instrumental', /\b(?:instrumental|karaoke|off\s*vocal|inst\.?)\b/i],
  ['cover', /\b(?:cover|tribute)\b/i],
  ['acoustic', /\b(?:acoustic|unplugged)\b/i],
  ['sped-up', /\b(?:sped\s*up|speed\s*up|nightcore|fast\s+version)\b/i],
  ['slowed', /\b(?:slowed(?:\s*(?:down|\+|&|and)\s*reverb)?|chopped\s*(?:and|&)\s*screwed)\b/i],
  ['reversed', /\breverse(?:d)?\b/i],
  ['demo', /\bdemo\b/i],
  ['mixed', /\bmixed\b/i],
  ['composite', /\b(?:medley|mashup)\b/i],
  ['remix', /\b(?:remix|bootleg|flip|rework|refix)\b/i],
  ['mix', /\b(?:club\s+mix|extended\s+mix|dub\s+mix|vip\s+mix)\b/i],
  ['edit', /\b(?:(?:single|radio)\s+edit|edit)\b/i],
];

const HARD_INCOMPATIBLE = new Set([
  'live', 'cover', 'instrumental', 'acoustic', 'sped-up', 'slowed',
  'reversed', 'composite', 'remix', 'mix', 'demo', 'mixed',
]);

export function cleanInput(value) {
  let text = String(value ?? '');
  text = text.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m);
  text = text.replace(/&#(\d+);/g, (_, code) => {
    const n = Number(code);
    return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : _;
  });
  return text
    .replace(/[\u00a0\u200b\ufeff]/g, ' ')
    .normalize('NFKC')
    .trim();
}

export function normalizeText(value) {
  const simplified = toSimplified(cleanInput(value))
    .toLowerCase()
    .replace(/i\u0307/g, 'i')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC');
  return simplified
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fuzzyRatio(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  const prev = new Uint16Array(lb + 1);
  const curr = new Uint16Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev.set(curr);
  }
  const dist = prev[lb];
  return 1 - dist / Math.max(la, lb);
}

export function keys(values, { isArtist = false } = {}) {
  const result = new Set();
  for (const value of values) {
    const cleaned = toSimplified(cleanInput(value));
    const forms = [normalizeText(cleaned)];
    if (isArtist) {
      const stripped = cleaned.replace(ARTICLE_PREFIX_RE, '').trim();
      if (stripped && stripped !== cleaned) forms.push(normalizeText(stripped));
      const tokens = normalizeText(cleaned).split(' ').filter(Boolean);
      if (tokens.length) {
        const w2d = tokens.map((t) => NUM_WORDS[t] ?? t).join(' ');
        const d2w = tokens.map((t) => DIGIT_TO_WORD[t] ?? t).join(' ');
        if (w2d !== tokens.join(' ')) forms.push(w2d);
        if (d2w !== tokens.join(' ')) forms.push(d2w);
        const stuck = tokens.join('').match(/^(\d+)([a-z]+)$/);
        if (stuck && DIGIT_TO_WORD[stuck[1]]) {
          forms.push(`${DIGIT_TO_WORD[stuck[1]]} ${stuck[2]}`);
        }
      }
    }
    for (const form of forms) {
      if (form) {
        result.add(form);
        result.add(form.replace(/\s+/g, ''));
      }
    }
  }
  return result;
}

export function hasIntersection(setA, setB) {
  for (const v of setA) {
    if (setB.has(v)) return true;
  }
  return false;
}

export function releaseTitle(value) {
  let text = cleanInput(value);
  for (let i = 0; i < 6; i++) {
    const prev = text;
    text = text
      .replace(BONUS_TRACK_RE, '')
      .replace(CATALOG_TAG_BRACKET_RE, ' ')
      .replace(CATALOG_TAG_TAIL_RE, ' ')
      .replace(FROM_RELEASE_RE, ' ')
      .replace(ALBUM_WRAPPER_RE, ' ');
    if (text === prev) break;
  }
  return text.replace(/\s+/g, ' ').trim();
}

export function stripFeatures(value) {
  return cleanInput(value)
    .replace(FEATURE_GROUP_RE, ' ')
    .replace(FEATURE_TAIL_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function performerParts(value, known = []) {
  let text = cleanInput(value);
  const protectedMap = new Map();
  const sortedKnown = [...new Set(known)].sort((a, b) => b.length - a.length);
  for (const alias of sortedKnown) {
    if (!alias || !/[,;&/]/.test(alias)) continue;
    const token = `\x01${protectedMap.size}\x02`;
    let escaped = escapeRegExp(cleanInput(alias));
    for (const sym of ['&', '/', ',', ';']) {
      escaped = escaped.replaceAll(escapeRegExp(sym), `\\s*${escapeRegExp(sym)}\\s*`);
    }
    const pattern = new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'gi');
    if (pattern.test(text)) {
      text = text.replace(pattern, token);
      protectedMap.set(token, alias);
    }
  }
  return text
    .split(/\s*[,;、]\s*|\s+&\s+|\s+\/\s+|\s+(?:and|with)\s+|\s+(?:feat(?:uring)?|ft)(?:\.\s*|\s+)/i)
    .map((part) => {
      const trimmed = part.trim();
      return protectedMap.get(trimmed) ?? trimmed;
    })
    .filter(Boolean);
}

export function features(value, known = []) {
  const text = cleanInput(value);
  const out = [];
  for (const re of [FEATURE_GROUP_RE, FEATURE_TAIL_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      out.push(...performerParts(m[1], known));
    }
  }
  return out;
}

export function remixers(value, known = []) {
  const text = cleanInput(stripFeatures(value));
  const qualifiers = [];
  for (const m of text.matchAll(/[(\[]([^\]()]+)[)\]]/g)) {
    qualifiers.push(m[1].trim());
  }
  for (const chunk of text.split(/\s+[-–—]\s+/).slice(1)) {
    qualifiers.push(chunk.trim());
  }
  const out = [];
  for (const q of qualifiers) {
    const m = q.match(REMIXER_QUAL_RE);
    if (!m) continue;
    const who = m[1].trim();
    const norm = normalizeText(who);
    if (!norm || GENERIC_MIX_WORDS.has(norm)) continue;
    if (norm.split(' ').every((tok) => GENERIC_MIX_WORDS.has(tok))) continue;
    for (const part of performerParts(who, known)) {
      if (!GENERIC_MIX_WORDS.has(normalizeText(part))) out.push(part);
    }
  }
  return [...new Set(out)];
}

function translateVersions(text) {
  let out = toSimplified(cleanInput(text));
  const replacements = [
    [/现场版?|라이브|ライブ|ライヴ/gi, 'live'],
    [/伴奏(?:版)?|纯音乐/gi, 'instrumental'],
    [/翻唱(?:版)?/gi, 'cover'],
    [/混音(?:版)?|리믹스|リミックス/gi, 'remix'],
    [/不插电|어쿠스틱|アコースティック/gi, 'acoustic'],
    [/加速(?:版)?|倍速(?:版)?/gi, 'sped up'],
    [/慢速(?:版)?|降速(?:版)?|减速(?:版)?/gi, 'slowed'],
    [/倒放(?:版)?/gi, 'reversed'],
    [/[(\[]\s*inst\.?\s*[)\]]/gi, '(instrumental)'],
    [/\bslaphouse\b/gi, 'slap house'],
    [/\bdepphouse\b/gi, 'deep house'],
    [/\b(?:single|radio)\s+edit\b/gi, 'edit'],
    [/串烧|拼接/g, 'mashup'],
  ];
  for (const [re, rep] of replacements) {
    out = out.replace(re, rep);
  }
  return out;
}

function normalizeDetail(value) {
  return normalizeText(value)
    .replace(/\b(?:remix|mix|version|edit|single|radio)\b/g, '')
    .replace(/\bjersey(?:\s*club)?\b/g, 'jerseyclub')
    .replace(/\bslap\s*house\b/g, 'slaphouse')
    .replace(/\s+/g, '');
}

export function versions(value) {
  const text = translateVersions(releaseTitle(stripFeatures(value)));
  const markers = new Set();
  const details = new Set();
  const qualifiers = [];
  for (const m of text.matchAll(/[(\[]([^\]()]+)[)\]]/g)) {
    qualifiers.push(m[1].trim());
  }
  for (const chunk of text.split(/\s+[-–—]\s+/).slice(1)) {
    qualifiers.push(chunk.trim());
  }
  const genreEnd = text.match(GENRE_END_RE);
  if (genreEnd) qualifiers.push(genreEnd[1]);

  for (const part of qualifiers) {
    let matchedAny = false;
    for (const [tag, re] of VERSION_PATTERNS) {
      if (tag === 'edit' && /\bedited\b/i.test(part)) continue;
      if (re.test(part)) {
        markers.add(tag);
        matchedAny = true;
      }
    }
    if (new RegExp(GENRE_RE_STR, 'i').test(part)) {
      markers.delete('mix');
      markers.add('remix');
      matchedAny = true;
    }
    if (matchedAny) {
      const d = normalizeDetail(part);
      if (d && !['single', 'radio', 'clean', 'explicit', 'live', 'instrumental', 'cover', 'acoustic', 'spedup', 'slowed', 'reversed', 'demo', 'mixed', 'mashup', 'medley'].includes(d)) {
        details.add(d);
      }
    }
  }
  if (/\breverse(?:d)?\b/i.test(text)) markers.add('reversed');
  if (/\b(?:medley|mashup)\b/i.test(text)) markers.add('composite');
  return { markers, details };
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export function versionsCompatible(srcName, candName, mode = 'balanced') {
  if (normalizeText(releaseTitle(stripFeatures(srcName))) === normalizeText(releaseTitle(stripFeatures(candName)))) {
    return { ok: true, relaxed: false };
  }
  const s = versions(srcName);
  const c = versions(candName);
  if (sameSet(s.markers, c.markers) && sameSet(s.details, c.details)) {
    return { ok: true, relaxed: false };
  }
  for (const tag of HARD_INCOMPATIBLE) {
    if (s.markers.has(tag) !== c.markers.has(tag)) {
      return { ok: false, relaxed: false };
    }
  }
  if (!sameSet(s.details, c.details)) {
    return { ok: false, relaxed: false };
  }
  if (mode === 'high_recall') {
    const diff = new Set([...s.markers, ...c.markers].filter((x) => !(s.markers.has(x) && c.markers.has(x))));
    if (diff.size === 1 && diff.has('edit') && s.details.size === 0 && c.details.size === 0) {
      return { ok: true, relaxed: true };
    }
  }
  return { ok: false, relaxed: false };
}

export function coreTitle(value) {
  let text = releaseTitle(stripFeatures(value));
  text = text.replace(/[(\[]([^\]()]+)[)\]]/g, (full, part) => {
    if (/^\s*(?:edited|explicit|clean(?:\s+version)?)\s*$/i.test(part)) return ' ';
    return versions(`Title (${part})`).markers.size > 0 ? ' ' : full;
  });
  const chunks = text.split(/\s+[-–—]\s+/);
  if (chunks.length > 1) {
    text = chunks[0] + chunks.slice(1).filter((p) => versions(`Title (${p})`).markers.size === 0).map((p) => ` - ${p}`).join('');
  }
  text = text.replace(GENRE_END_RE, '');
  return text.replace(/\s+/g, ' ').trim();
}

export function stripSubtitleParens(value) {
  return coreTitle(value)
    .replace(/\s*[(\[]([^\]()]+)[)\]]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scriptsOf(value) {
  const s = new Set();
  if (/[A-Za-z]/.test(value)) s.add('latin');
  if (/[\uac00-\ud7af]/.test(value)) s.add('hangul');
  if (/[\u3400-\u9fff]/.test(value)) s.add('han');
  if (/[\u3040-\u30ff]/.test(value)) s.add('kana');
  if (/[\u0400-\u04ff]/.test(value)) s.add('cyrillic');
  return s;
}

export function titleVariants(value) {
  const base = coreTitle(value);
  const out = [base];
  for (const m of base.matchAll(/[(\[]([^\]()]+)[)\]]/g)) {
    const inner = m[1].trim();
    const outer = `${base.slice(0, m.index)} ${base.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
    if (inner && outer) {
      const si = scriptsOf(inner);
      const so = scriptsOf(outer);
      if (si.size && so.size && !sameSet(si, so)) {
        out.push(outer, inner);
      }
    }
  }
  return [...new Set(out.filter(Boolean))];
}

export function stylized(value) {
  const subs = { u: 'you', ur: 'your', luv: 'love', lovin: 'loving', nite: 'night', n: 'and' };
  return normalizeText(value)
    .split(' ')
    .filter(Boolean)
    .map((tok) => subs[tok] ?? tok)
    .join(' ');
}

export function components(value) {
  return coreTitle(value)
    .split(/\s+[xX/]\s+|\s*×\s*|\s+vs\.?\s+/i)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function titleEvidence(left, right, mode = 'balanced') {
  const a = components(left);
  const b = components(right);
  if (a.length > 1 || b.length > 1) {
    const normA = a.map((p) => normalizeText(p).replace(/\s+/g, '')).sort().join('|');
    const normB = b.map((p) => normalizeText(p).replace(/\s+/g, '')).sort().join('|');
    if (a.length !== b.length || normA !== normB) return null;
  }
  const lc = coreTitle(left);
  const rc = coreTitle(right);
  const numsL = (lc.match(/\d+/g) || []).join(',');
  const numsR = (rc.match(/\d+/g) || []).join(',');
  if (numsL !== numsR) return null;
  const kl = keys([lc]);
  const kr = keys([rc]);
  if (hasIntersection(kl, kr)) return { kind: 'exact', score: 1.0 };
  const sl = stylized(lc);
  const sr = stylized(rc);
  if (sl && sl === sr && sl.split(' ').length >= 2) return { kind: 'stylized', score: 0.96 };
  let best = 0;
  for (const x of kl) {
    for (const y of kr) {
      const r = fuzzyRatio(x, y);
      if (r > best) best = r;
    }
  }
  const threshold = mode === 'high_recall' ? 0.88 : 0.94;
  if (best >= threshold) return { kind: 'fuzzy', score: best };
  return null;
}

export function albumKey(value) {
  const raw = typeof value === 'object' && value !== null ? value.name : value;
  return normalizeText(cleanInput(raw).replace(/\s*[-–—]\s*(?:EP|Single)\s*$/i, ''));
}

export function ratingOf(value, name) {
  if (typeof value === 'boolean') return value;
  const s = String(value || '').toLowerCase();
  if (s === 'explicit' || s === 'clean') return s === 'explicit';
  const cleaned = cleanInput(name);
  if (/[(\[]\s*explicit\s*[)\]]/i.test(cleaned)) return true;
  if (/[(\[]\s*(?:clean(?:\s+version)?|edited|album\s+version\s*\(\s*edited\s*\))\s*[)\]]/i.test(cleaned)) return false;
  return null;
}

export function durationLimit(duration, { albumExact = false, sameIsrc = false, mode = 'balanced' } = {}) {
  if (sameIsrc) {
    return Math.min(mode === 'high_recall' ? 12000 : 10000, Math.max(5000, duration * 0.03));
  }
  if (mode === 'high_recall') {
    const base = Math.min(9000, Math.max(3000, duration * 0.04));
    return albumExact ? Math.min(12000, Math.max(base, duration * 0.05)) : base;
  }
  const base = Math.min(5000, Math.max(1000, duration * 0.015));
  return albumExact ? Math.min(8000, Math.max(base, duration * 0.025)) : base;
}
