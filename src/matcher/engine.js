/**
 * Matching Engine v5 (pure Node.js, zero external dependencies).
 *
 * Features:
 * - Configurable strategy modes: `balanced` (precision-first) and `high_recall`
 * - Explicit / Clean deterministic disambiguation (`explicit` | `clean`)
 * - Universal multi-storefront ISRC pivot (works across CN, TR, US, JP, HK, TW, KR, GB, etc.)
 * - Distinguishes `not_available_in_storefront` from `unmatched`
 * - Returns Top-3 candidate suggestions for UI manual confirmation
 */
import * as rules from './rules.js';

export const MATCHER_REVISION = '2026-12-14.5';
export const VALID_MODES = ['balanced', 'high_recall'];
export const VALID_EXPLICIT_PREFS = ['explicit', 'clean'];

export const STOREFRONT_DEFAULT_LANG = {
  cn: 'zh-Hans-CN',
  tw: 'zh-Hant-TW',
  hk: 'zh-Hant-HK',
  mo: 'zh-Hant-MO',
  jp: 'ja-JP',
  kr: 'ko-KR',
  ru: 'ru-RU',
  kz: 'ru-RU',
};

const COMPILATION_ALBUM_RE = /\b(?:greatest\s+hits|best\s+of|the\s+highlights|hits|anthology|collection|essentials|complete|deluxe|platinum|special\s+edition|anniversary|expanded|re-?issue|super\s+deluxe|uncut)\b/i;

export function normalizeOptions(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const mode = VALID_MODES.includes(input.mode) ? input.mode : 'balanced';
  const pref = input.explicitPreference ?? input.explicit_preference;
  const explicitPreference = VALID_EXPLICIT_PREFS.includes(pref) ? pref : 'explicit';
  const cross = input.crossStorefront ?? input.cross_storefront;
  const crossStorefront = typeof cross === 'boolean' ? cross : true;
  return { mode, explicitPreference, crossStorefront };
}

export function storefrontLanguage(storefront) {
  return STOREFRONT_DEFAULT_LANG[String(storefront || 'us').toLowerCase()] || 'en-US';
}

export function shortQuery(value, maxChars = 80, maxBytes = 240) {
  const cleaned = rules.cleanInput(value).replace(/\s+/g, ' ').trim();
  if ([...cleaned].length <= maxChars && Buffer.byteLength(cleaned, 'utf8') <= maxBytes) {
    return cleaned;
  }
  let out = '';
  for (const ch of cleaned) {
    if ([...out].length >= maxChars || Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
    out += ch;
  }
  if (out.includes(' ')) {
    const cut = out.slice(0, out.lastIndexOf(' '));
    if (cut.length >= Math.floor(out.length / 2)) out = cut;
  }
  return out.trim();
}

export function artistAliases(value) {
  const cleaned = rules.cleanInput(value);
  const aliases = cleaned ? [cleaned] : [];
  const paren = cleaned.match(/^(.+?)\s*\(([^()]*)\)$/);
  if (paren) {
    const base = paren[1].trim();
    const ann = paren[2].trim();
    if (base && ann && /^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\s·]+$/.test(ann)) {
      aliases.push(base, ann);
    }
  }
  const cjkLat = cleaned.match(/^([\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,})\s*([A-Za-z][A-Za-z0-9._-]{2,})$/);
  if (cjkLat) aliases.push(cjkLat[1].trim(), cjkLat[2].trim());
  const latCjk = cleaned.match(/^([A-Za-z][A-Za-z0-9._-]{2,})\s*([\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,})$/);
  if (latCjk) aliases.push(latCjk[1].trim(), latCjk[2].trim());
  return [...new Set(aliases)];
}

export function sourceArtists(track) {
  const artistData = Array.isArray(track.artists) && track.artists.every((a) => typeof a === 'object' && a !== null)
    ? track.artists
    : Array.isArray(track.artistData)
      ? track.artistData
      : [];
  const names = artistData.length
    ? artistData.map((a) => a.name).filter(Boolean)
    : Array.isArray(track.artists) && track.artists.length
      ? track.artists.filter((a) => typeof a === 'string' && a.trim())
      : [track.artist || ''].filter(Boolean);

  const groups = names.map((name, idx) => {
    const values = artistAliases(name);
    const row = artistData[idx];
    if (row && rules.normalizeText(row.name) === rules.normalizeText(name)) {
      for (const alias of (row.aliases || []).slice(0, 20)) {
        if (typeof alias === 'string' && alias.trim()) {
          values.push(...artistAliases(alias));
        }
      }
    }
    return [...new Set(values)];
  });

  const known = groups.flat();
  const title = track.title ?? track.name ?? '';
  for (const extra of [...rules.features(title, known), ...rules.remixers(title, known)]) {
    const ek = rules.keys([extra], { isArtist: true });
    if (!groups.some((g) => rules.hasIntersection(ek, rules.keys(g, { isArtist: true })))) {
      groups.push([extra]);
    }
  }
  return groups;
}

export function sourceAlbum(track) {
  const raw = track.album;
  if (typeof raw === 'object' && raw !== null) return rules.cleanInput(raw.name || '');
  return typeof raw === 'string' ? rules.cleanInput(raw) : '';
}

export function searchTerms(track, maxTerms = 6) {
  const titleStr = track.title ?? track.name ?? '';
  const rawTitle = rules.releaseTitle(rules.stripFeatures(titleStr));
  const cleanCore = rules.coreTitle(titleStr);
  const groups = sourceArtists(track);
  const sortAscii = (arr) => [...arr].sort((a, b) => {
    const aa = /^[\x20-\x7e]+$/.test(a) ? 0 : 1;
    const bb = /^[\x20-\x7e]+$/.test(b) ? 0 : 1;
    return aa !== bb ? aa - bb : a.length - b.length;
  });
  const leadNames = groups[0] ? sortAscii(groups[0]) : [];
  const secondNames = groups[1] ? sortAscii(groups[1]) : [];
  const aliases = (track.titleAliases || []).filter((v) => typeof v === 'string' && v.trim()).map(rules.cleanInput);
  const bilingual = rules.titleVariants(rawTitle);
  const titles = [...new Set([...bilingual.filter((t) => t !== rawTitle), cleanCore, rawTitle, ...aliases.slice(0, 3)])].filter(Boolean);

  const terms = [];
  const add = (val) => {
    const q = shortQuery(val);
    if (q && !terms.includes(q) && terms.length < maxTerms) terms.push(q);
  };

  const primary = leadNames[0] || '';
  if (titles[0]) add(`${shortQuery(titles[0], 48)}${primary ? ' ' + shortQuery(primary, 28) : ''}`);
  if (titles[0] && secondNames[0]) add(`${shortQuery(titles[0], 48)} ${shortQuery(secondNames[0], 28)}`);
  for (const t of titles.slice(1, 3)) {
    add(`${shortQuery(t, 48)}${primary ? ' ' + shortQuery(primary, 28) : ''}`);
  }
  const album = sourceAlbum(track);
  if (album && primary) add(`${shortQuery(album, 48)} ${shortQuery(primary, 28)}`);
  if (leadNames[1] && titles[0]) add(`${shortQuery(titles[0], 48)} ${shortQuery(leadNames[1], 28)}`);
  const exp = rules.stylized(cleanCore);
  if (exp && exp !== rules.normalizeText(cleanCore)) {
    add(`${shortQuery(exp, 48)}${primary ? ' ' + shortQuery(primary, 28) : ''}`);
  }
  if (titles[0]) add(titles[0]);
  return terms.slice(0, maxTerms);
}

export function pivotStorefronts(track, userStorefront = 'us') {
  const titleStr = track.title ?? track.name ?? '';
  const artists = sourceArtists(track).flat();
  const content = [titleStr, ...artists, ...(track.titleAliases || []), sourceAlbum(track)].join(' ');
  const sf = String(userStorefront || 'us').toLowerCase();
  const candidates = [];
  if (/[\u3040-\u30ff]/.test(content)) candidates.push(['jp', 'ja-JP']);
  if (/[\uac00-\ud7af]/.test(content)) candidates.push(['kr', 'ko-KR']);
  if (/[\u3400-\u9fff]/.test(content)) candidates.push(['cn', 'zh-Hans-CN'], ['tw', 'zh-Hant-TW']);
  if (/[\u0400-\u04ff]/.test(content)) candidates.push(['kz', 'ru-RU']);
  const out = [];
  const seen = new Set();
  for (const [region, lang] of candidates) {
    if (region !== sf && !seen.has(region)) {
      seen.add(region);
      out.push({ storefront: region, lang });
    }
  }
  return out.slice(0, 2);
}

export function verifiedLocalizations(regional, localized = []) {
  const attrs = regional?.attributes || {};
  const code = String(attrs.isrc || '').toUpperCase();
  const rid = String(regional?.id || '');
  const results = [];
  for (const row of localized) {
    const other = row?.attributes || {};
    const sameId = Boolean(rid && String(row?.id || '') === rid);
    const sameIsrc = Boolean(code && String(other.isrc || '').toUpperCase() === code);
    if (!sameId && !sameIsrc) continue;
    if (
      typeof attrs.durationInMillis === 'number' &&
      typeof other.durationInMillis === 'number' &&
      Math.abs(attrs.durationInMillis - other.durationInMillis) <= 1500
    ) {
      results.push(row);
    }
  }
  return results;
}

function wordPrefixArtistMatch(candName, sourceGroupRaw) {
  const cn = rules.normalizeText(candName);
  if (cn.length < 4) return false;
  const cTokens = cn.split(' ').filter(Boolean);
  for (const raw of sourceGroupRaw) {
    const sTokens = rules.normalizeText(raw).split(' ').filter(Boolean);
    if (!sTokens.length || !cTokens.length) continue;
    if (
      (cTokens.length === 1 && sTokens.length >= 2 && sTokens[0] === cTokens[0]) ||
      (sTokens.length === 1 && cTokens.length >= 2 && cTokens[0] === sTokens[0])
    ) {
      return true;
    }
  }
  return false;
}

export function assess(track, regional, localized = [], { mode = 'balanced' } = {}) {
  const reject = (reason) => ({ accepted: false, reason, score: 0 });
  const attrs = regional?.attributes || {};
  if (!/^\d+$/.test(String(regional?.id || ''))) return reject('invalid_identity');

  const sourceName = rules.cleanInput(track.title ?? track.name ?? '');
  const candidateName = rules.cleanInput(attrs.name || '');
  const ver = rules.versionsCompatible(sourceName, candidateName, mode);
  if (!ver.ok) return reject('version_mismatch');

  const srcAlbumKey = rules.albumKey(sourceAlbum(track));
  const candAlbumKey = rules.albumKey(attrs.albumName || '');
  const albumExact = Boolean(srcAlbumKey && srcAlbumKey === candAlbumKey);

  const srcRating = rules.ratingOf(track.explicit ?? track.contentRating, sourceName);
  const candRating = rules.ratingOf(attrs.contentRating, candidateName);
  if (srcRating !== null && candRating !== null && srcRating !== candRating) {
    return reject('explicit_version_mismatch');
  }

  const cleanIsrc = String(track.isrc || '').replace(/[\s-]/g, '').toUpperCase();
  const sameIsrc = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleanIsrc) && cleanIsrc === String(attrs.isrc || '').toUpperCase();
  const variants = [regional, ...verifiedLocalizations(regional, localized)];

  const duration = Number(track.durationMs ?? track.duration_ms);
  const otherDuration = Number(attrs.durationInMillis);
  const timed = duration > 0 && otherDuration > 0;
  const delta = timed ? Math.abs(duration - otherDuration) : null;

  const sourceNames = sourceArtists(track);
  const sourceGroups = sourceNames.map((g) => rules.keys(g, { isArtist: true }));
  const known = sourceNames.flat();

  const credits = rules.performerParts(attrs.artistName || '', known);
  const guests = rules.features(candidateName, known);
  const candRemixers = rules.remixers(candidateName, known);

  const primaryIndices = new Set();
  const allIndices = new Set();
  let usedLocalization = false;
  let usedPrefixArtist = false;
  let unmatchedSecondary = 0;

  for (const [names, kind] of [[credits, 'artistName'], [guests, 'feat'], [candRemixers, 'remix']]) {
    const translated = [];
    for (const variant of variants) {
      const a = variant.attributes || {};
      const parts = kind === 'artistName'
        ? rules.performerParts(a.artistName || '', known)
        : kind === 'feat'
          ? rules.features(a.name || '', known)
          : rules.remixers(a.name || '', known);
      if (parts.length === names.length) translated.push(parts);
    }
    for (let idx = 0; idx < names.length; idx++) {
      const name = names[idx];
      const eq = rules.keys([name, ...translated.map((p) => p[idx])], { isArtist: true });
      let matching = new Set();
      sourceGroups.forEach((group, i) => {
        if (rules.hasIntersection(eq, group)) matching.add(i);
      });
      if (!matching.size && timed) {
        const allowPrefix =
          (kind === 'feat' && delta <= (mode === 'high_recall' ? 1500 : 500)) ||
          (albumExact && delta <= (mode === 'high_recall' ? 1500 : 500)) ||
          (mode === 'high_recall' && delta <= 500);
        if (allowPrefix) {
          sourceNames.forEach((rawGroup, i) => {
            if (wordPrefixArtistMatch(name, rawGroup)) matching.add(i);
          });
          if (matching.size) usedPrefixArtist = true;
        }
      }
      if (!matching.size) {
        if (kind === 'artistName' && idx === 0) return reject('primary_artist_mismatch');
        unmatchedSecondary += 1;
        continue;
      }
      for (const i of matching) {
        allIndices.add(i);
        if (kind === 'artistName') primaryIndices.add(i);
      }
      const directKey = rules.keys([name], { isArtist: true });
      if (![...matching].some((i) => rules.hasIntersection(directKey, sourceGroups[i]))) {
        usedLocalization = true;
      }
    }
  }

  const complete = sourceGroups.length > 0 && allIndices.size === sourceGroups.length;
  if (!(primaryIndices.has(0) || (complete && primaryIndices.size > 0) || (sameIsrc && !credits.length))) {
    const remixerReorderOk =
      primaryIndices.size > 0 &&
      allIndices.size >= Math.max(1, sourceGroups.length - 1) &&
      (candRemixers.length > 0 || guests.length > 0);
    if (!remixerReorderOk) return reject('primary_artist_mismatch');
  }

  if (!timed && !(sameIsrc || (complete && albumExact))) return reject('missing_duration');
  if (timed && delta > rules.durationLimit(Math.min(duration, otherDuration), { albumExact, sameIsrc, mode })) {
    return reject('duration_mismatch');
  }
  if (ver.relaxed && (!timed || delta > 5000)) return reject('version_mismatch');

  if (unmatchedSecondary > 0) {
    if (!complete) return reject('credit_mismatch');
    if (mode === 'balanced') {
      if (!(unmatchedSecondary === 1 && primaryIndices.size > 0 && timed && (albumExact || delta <= 1500))) {
        return reject('credit_mismatch');
      }
    } else if (!(unmatchedSecondary <= 2 && primaryIndices.size > 0 && timed && (albumExact || delta <= 4000))) {
      return reject('credit_mismatch');
    }
  }

  const titles = rules.titleVariants(sourceName);
  for (const alias of track.titleAliases || []) {
    if (typeof alias === 'string' && rules.versionsCompatible(alias, sourceName, mode).ok) {
      titles.push(...rules.titleVariants(alias));
    }
  }
  const candTitles = variants.flatMap((v) => rules.titleVariants((v.attributes || {}).name || ''));

  const matches = [];
  for (const wanted of titles) {
    for (const actual of candTitles) {
      const proof = rules.titleEvidence(wanted, actual, mode);
      if (proof) matches.push({ ...proof, wanted, actual });
    }
  }

  if (!matches.length && timed && delta <= (mode === 'high_recall' ? 2500 : 1000) && primaryIndices.size > 0) {
    const srcBase = rules.stripSubtitleParens(sourceName);
    for (const v of variants) {
      const candBase = rules.stripSubtitleParens((v.attributes || {}).name || '');
      if (
        srcBase &&
        candBase &&
        (srcBase !== rules.coreTitle(sourceName) || candBase !== rules.coreTitle((v.attributes || {}).name || '')) &&
        rules.hasIntersection(rules.keys([srcBase]), rules.keys([candBase])) &&
        rules.normalizeText(srcBase).length >= 3
      ) {
        matches.push({ kind: 'subtitle_exact', score: 0.97, wanted: srcBase, actual: candBase });
      }
    }
  }

  if (sameIsrc && !matches.length) {
    if (rules.components(sourceName).length > 1 || rules.components(candidateName).length > 1) {
      return reject('composite_mismatch');
    }
    const ln = (rules.coreTitle(sourceName).match(/\d+/g) || []).join(',');
    const rn = (rules.coreTitle(candidateName).match(/\d+/g) || []).join(',');
    if (ln && rn && ln !== rn) return reject('numbered_title_mismatch');
    matches.push({ kind: 'hard_id', score: 1.0, wanted: sourceName, actual: candidateName });
  }

  if (!matches.length) return reject('title_mismatch');

  matches.sort((a, b) => b.score - a.score);
  const top = matches[0];
  if (top.kind === 'stylized' || top.kind === 'fuzzy') {
    const fuzzyDur = mode === 'high_recall' ? 2500 : 1000;
    const albumDur = mode === 'high_recall' ? 4500 : 2500;
    if (!(timed && (delta <= fuzzyDur || (albumExact && delta <= albumDur)))) {
      return reject('insufficient_title_evidence');
    }
  }
  if (!timed && !sameIsrc && top.kind !== 'exact') return reject('missing_duration');

  const localizedFlag =
    usedLocalization ||
    (variants.length > 1 && !rules.titleVariants(candidateName).some((t) => rules.titleEvidence(top.wanted, t, mode)));

  const rawScore = sameIsrc
    ? 1.0
    : 0.9 +
      (top.kind === 'exact' || top.kind === 'subtitle_exact' ? 0.03 : 0.01) +
      (albumExact ? 0.035 : 0) +
      (complete ? 0.02 : 0) +
      (timed && delta <= 500 ? 0.008 : timed && delta <= 1500 ? 0.004 : 0) -
      (ver.relaxed ? 0.015 : 0) -
      (usedPrefixArtist ? 0.01 : 0) -
      0.015 * unmatchedSecondary;

  const basis = sameIsrc
    ? 'same_isrc'
    : localizedFlag
      ? 'official_localization'
      : ver.relaxed
        ? 'high_recall_edit'
        : top.kind === 'stylized'
          ? 'stylized_metadata'
          : 'verified_alias_metadata';

  return {
    accepted: true,
    reason: null,
    score: Math.max(0, Math.min(1, rawScore)),
    basis,
    albumExact,
    sameIsrc,
    titleKind: top.kind,
    completeCredits: complete,
    durationDelta: delta,
    candidateRating: candRating,
    sourceRating: srcRating,
    unmatchedSecondary,
  };
}

function isCompilationAlbum(albumName, srcAlbumName = '') {
  if (!albumName) return false;
  if (srcAlbumName && COMPILATION_ALBUM_RE.test(srcAlbumName)) return false;
  return COMPILATION_ALBUM_RE.test(albumName);
}

export function selectMatch(track, candidates, localized = [], options = {}) {
  const { mode, explicitPreference } = normalizeOptions(options);
  const accepted = [];
  for (const row of candidates) {
    const res = assess(track, row, localized, { mode });
    if (res.accepted) accepted.push({ row, res });
  }
  if (!accepted.length) return null;

  const prefExplicit = explicitPreference === 'explicit';
  const srcAlbum = sourceAlbum(track);

  const rankTuple = ({ row, res }) => {
    const attrs = row.attributes || {};
    const ratingMatch =
      res.sourceRating === null && res.candidateRating !== null
        ? res.candidateRating === prefExplicit ? 1 : 0
        : 1;
    const notComp = isCompilationAlbum(attrs.albumName || '', srcAlbum) ? 0 : 1;
    const negDelta = -(res.durationDelta ?? 99999);
    return [
      res.sameIsrc ? 1 : 0,
      ratingMatch,
      res.albumExact ? 1 : 0,
      res.completeCredits ? 1 : 0,
      res.unmatchedSecondary === 0 ? 1 : 0,
      notComp,
      Math.round(res.score * 10000),
      negDelta,
    ];
  };

  accepted.sort((a, b) => {
    const ka = rankTuple(a);
    const kb = rankTuple(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return kb[i] - ka[i];
    }
    return 0;
  });

  const best = accepted[0];
  const bestAttrs = best.row.attributes || {};
  const bestCore = rules.normalizeText(rules.coreTitle(bestAttrs.name || ''));
  const bestVer = rules.versions(bestAttrs.name || '');
  const bestArtist = rules.normalizeText(bestAttrs.artistName || '');

  for (const item of accepted.slice(1)) {
    const { row, res: other } = item;
    if (best.res.sameIsrc && !other.sameIsrc) continue;
    if (best.res.albumExact && !other.albumExact && best.res.titleKind === 'exact') continue;
    if (best.res.sourceRating === null && best.res.candidateRating !== other.candidateRating) {
      if (best.res.candidateRating === prefExplicit) continue;
    }
    const leftIsrc = bestAttrs.isrc;
    const rightIsrc = (row.attributes || {}).isrc;
    if (String(best.row.id) === String(row.id) || (leftIsrc && rightIsrc && leftIsrc === rightIsrc)) continue;

    const otherAttrs = row.attributes || {};
    const otherVer = rules.versions(otherAttrs.name || '');
    const sameIdentity =
      rules.normalizeText(rules.coreTitle(otherAttrs.name || '')) === bestCore &&
      rules.normalizeText(otherAttrs.artistName || '') === bestArtist &&
      bestVer.markers.size === otherVer.markers.size &&
      [...bestVer.markers].every((m) => otherVer.markers.has(m));
    if (sameIdentity) {
      const db = best.res.durationDelta;
      const do_ = other.durationDelta;
      if (db !== null && do_ !== null && (db <= do_ || Math.abs(db - do_) <= 3500)) continue;
    }
    if (best.res.score - other.score > 0.04) continue;
    return null;
  }

  return {
    id: String(best.row.id),
    basis: best.res.basis,
    confidence: best.res.score,
    name: bestAttrs.name || '',
    artist: bestAttrs.artistName || '',
    album: bestAttrs.albumName || '',
    isrc: bestAttrs.isrc || '',
    rating: bestAttrs.contentRating || null,
    durationDelta: best.res.durationDelta,
  };
}

export function topCandidates(track, candidates, limit = 3) {
  const srcCore = rules.normalizeText(rules.coreTitle(track.title ?? track.name ?? ''));
  const srcArtistSets = sourceArtists(track).map((g) => rules.keys(g, { isArtist: true }));
  const dur = Number(track.durationMs ?? track.duration_ms);
  const scored = [];
  for (const row of candidates) {
    const attrs = row.attributes || {};
    const tSim = rules.fuzzyRatio(srcCore, rules.normalizeText(rules.coreTitle(attrs.name || '')));
    const aKeys = rules.keys(rules.performerParts(attrs.artistName || ''), { isArtist: true });
    const aHit = srcArtistSets.some((g) => rules.hasIntersection(aKeys, g)) ? 1 : 0;
    const od = Number(attrs.durationInMillis);
    const dBonus = dur > 0 && od > 0 && Math.abs(dur - od) <= 5000 ? 0.2 : 0;
    const score = tSim * 0.55 + aHit * 0.35 + dBonus;
    if (score >= 0.35) {
      scored.push({
        score: Number(score.toFixed(3)),
        id: String(row.id),
        name: attrs.name || '',
        artist: attrs.artistName || '',
        album: attrs.albumName || '',
        durationMs: od || null,
        isrc: attrs.isrc || '',
        rating: attrs.contentRating || null,
        url: attrs.url || '',
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Full multi-storefront resolver:
 * 1) Direct search on the user's storefront using native language
 * 2) Cross-storefront ISRC pivot on script-native storefronts (CN/TW/JP/KR/KZ) -> `filter[isrc]` on user's storefront
 * 3) Distinguishes `not_available_in_storefront` from `unmatched` and returns Top-3 candidates
 *
 * @param {object} track - Source track metadata
 * @param {object} catalogClient - `{ searchSongs(storefront, term, lang, limit), lookupByIsrc(storefront, isrc, lang), lookupByIds(storefront, ids, lang) }`
 * @param {object} options - `{ storefront, mode, explicitPreference, crossStorefront }`
 */
export async function resolveTrack(track, catalogClient, options = {}) {
  const storefront = String(options.storefront || 'cn').toLowerCase();
  const opts = normalizeOptions(options);
  const lang = storefrontLanguage(storefront);
  const candidates = new Map();
  const localized = [];
  const queries = [];

  const collect = async (sf, term, l, limit = 15) => {
    const rows = await catalogClient.searchSongs(sf, term, l, limit);
    for (const row of rows || []) {
      if (/^\d+$/.test(String(row?.id || ''))) {
        if (sf === storefront) candidates.set(String(row.id), row);
      }
    }
    return rows || [];
  };

  // Step 1: Direct search on user's storefront
  const terms = searchTerms(track, 6);
  for (const term of terms.slice(0, 4)) {
    queries.push(term);
    await collect(storefront, term, lang, 15);
    const matched = selectMatch(track, [...candidates.values()], localized, opts);
    if (matched) {
      return {
        match: matched,
        audit: { reason: matched.basis, mode: opts.mode, explicitPreference: opts.explicitPreference, storefront, queries, regionUnavailable: false, candidates: [] },
      };
    }
  }

  // Step 2: Universal cross-storefront ISRC pivot (e.g., CN -> TR/US/GB, JP -> CN/US, KR -> CN/TR)
  const pivots = opts.crossStorefront ? pivotStorefronts(track, storefront) : [];
  for (const pivot of pivots) {
    const pCands = new Map();
    for (const term of terms.slice(0, 3)) {
      const rows = await catalogClient.searchSongs(pivot.storefront, term, pivot.lang, 10);
      for (const row of rows || []) {
        if (/^\d+$/.test(String(row?.id || ''))) pCands.set(String(row.id), row);
      }
      const pm = selectMatch(track, [...pCands.values()], [], opts);
      if (pm && pm.isrc) {
        const pRow = pCands.get(pm.id);
        if (pRow) localized.push(pRow);
        const sfRows = (await catalogClient.lookupByIsrc(storefront, pm.isrc, lang)) || [];
        if (sfRows.length) {
          for (const row of sfRows) {
            if (/^\d+$/.test(String(row?.id || ''))) candidates.set(String(row.id), row);
          }
          const enriched = { ...track, isrc: pm.isrc };
          const resolved = selectMatch(enriched, sfRows, localized, opts);
          if (resolved) {
            resolved.basis = 'cross_storefront_isrc';
            return {
              match: resolved,
              audit: {
                reason: 'cross_storefront_isrc',
                pivotStorefront: pivot.storefront,
                pivotIsrc: pm.isrc,
                mode: opts.mode,
                explicitPreference: opts.explicitPreference,
                storefront,
                queries,
                regionUnavailable: false,
                candidates: [],
              },
            };
          }
        } else {
          return {
            match: null,
            audit: {
              reason: 'not_available_in_storefront',
              pivotStorefront: pivot.storefront,
              pivotIsrc: pm.isrc,
              mode: opts.mode,
              explicitPreference: opts.explicitPreference,
              storefront,
              queries,
              regionUnavailable: true,
              candidates: topCandidates(track, [...candidates.values()], 3),
            },
          };
        }
      }
    }
  }

  // Step 3: Extended search terms (5..6)
  for (const term of terms.slice(4)) {
    queries.push(term);
    await collect(storefront, term, lang, 15);
    const matched = selectMatch(track, [...candidates.values()], localized, opts);
    if (matched) {
      return {
        match: matched,
        audit: { reason: matched.basis, mode: opts.mode, explicitPreference: opts.explicitPreference, storefront, queries, regionUnavailable: false, candidates: [] },
      };
    }
  }

  // Step 4: Cross-storefront ID localization fallback
  if (pivots.length && candidates.size && typeof catalogClient.lookupByIds === 'function') {
    const eligible = [...candidates.values()].filter((row) => {
      const r = assess(track, row, localized, { mode: opts.mode }).reason;
      return r === 'title_mismatch' || r === 'credit_mismatch' || r === 'primary_artist_mismatch';
    }).slice(0, 8);
    if (eligible.length) {
      const ids = eligible.map((r) => String(r.id));
      for (const pivot of pivots) {
        const locRows = (await catalogClient.lookupByIds(pivot.storefront, ids, pivot.lang)) || [];
        for (const row of eligible) {
          localized.push(...verifiedLocalizations(row, locRows));
        }
        const matched = selectMatch(track, [...candidates.values()], localized, opts);
        if (matched) {
          return {
            match: matched,
            audit: { reason: matched.basis, mode: opts.mode, explicitPreference: opts.explicitPreference, storefront, queries, regionUnavailable: false, candidates: [] },
          };
        }
      }
    }
  }

  return {
    match: null,
    audit: {
      reason: candidates.size ? 'unmatched' : 'no_candidates',
      mode: opts.mode,
      explicitPreference: opts.explicitPreference,
      storefront,
      queries,
      regionUnavailable: false,
      candidates: topCandidates(track, [...candidates.values()], 3),
    },
  };
}
