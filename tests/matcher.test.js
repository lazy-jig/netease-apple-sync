import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assess,
  selectMatch,
  resolveTrack,
  pivotStorefronts,
  storefrontLanguage,
  topCandidates,
  keys,
  cleanInput,
} from '../src/matcher/index.js';

function makeTrack({
  title = 'Song',
  artists = ['Example Artist'],
  durationMs = 180000,
  album = '',
  isrc = '',
  explicit = undefined,
  titleAliases = [],
} = {}) {
  return {
    id: '1',
    title,
    artist: artists.join(' / '),
    artists: artists.map((name) => ({ name, aliases: [] })),
    durationMs,
    album,
    isrc,
    explicit,
    titleAliases,
  };
}

function makeAppleSong({
  id = '100',
  name = 'Song',
  artistName = 'Example Artist',
  durationInMillis = 180001,
  albumName = '',
  isrc = 'USABC2400001',
  contentRating = undefined,
} = {}) {
  return {
    id,
    attributes: {
      name,
      artistName,
      durationInMillis,
      albumName,
      isrc,
      ...(contentRating ? { contentRating } : {}),
    },
  };
}

test('Explicit / Clean deterministic disambiguation honors user preference', () => {
  const src = makeTrack({ title: 'Revolving door', artists: ['Tate McRae'], durationMs: 180062, album: 'So Close To What' });
  const exp = makeAppleSong({ id: '101', name: 'Revolving door', artistName: 'Tate McRae', durationInMillis: 180033, albumName: 'So Close To What', isrc: 'USRC12403577', contentRating: 'explicit' });
  const cln = makeAppleSong({ id: '102', name: 'Revolving door', artistName: 'Tate McRae', durationInMillis: 180033, albumName: 'So Close To What', isrc: 'USRC12500300', contentRating: 'clean' });

  assert.equal(selectMatch(src, [cln, exp], [], { explicitPreference: 'explicit' })?.id, '101');
  assert.equal(selectMatch(src, [cln, exp], [], { explicitPreference: 'clean' })?.id, '102');
});

test('Explicit vs Clean conflict is blocked when source explicitly specifies rating', () => {
  assert.equal(assess(makeTrack({ explicit: true }), makeAppleSong({ contentRating: 'clean' })).accepted, false);
  assert.equal(assess(makeTrack({ explicit: false }), makeAppleSong({ contentRating: 'explicit' })).accepted, false);
});

test('Leading article, number-word artists, and HTML entities normalize cleanly', () => {
  const src = makeTrack({ title: 'Dirty Cash (Money Talks)', artists: ['PAWSA', 'Adventures Of Stevie V'], durationMs: 221448 });
  const cand = makeAppleSong({ name: 'Dirty Cash (Money Talks)', artistName: 'PAWSA & The Adventures of Stevie V', durationInMillis: 221448 });
  assert.equal(assess(src, cand).accepted, true);
  assert.equal(cleanInput('A &amp; B'), 'A & B');

  const k1 = keys(['Nine Muses'], { isArtist: true });
  const k2 = keys(['9MUSES'], { isArtist: true });
  assert.equal([...k1].some((v) => k2.has(v)), true);
});

test('Remixer-first NetEase artist ordering resolves cleanly', () => {
  const src = makeTrack({ title: "Fashion Week (it's different Remix)", artists: ["it's different", 'Blackbear'], durationMs: 155340 });
  const cand = makeAppleSong({ name: "fashion week (It's Different Remix)", artistName: 'blackbear', durationInMillis: 153090 });
  assert.equal(assess(src, cand).accepted, true);

  const src2 = makeTrack({ title: 'Lordly (feat. Alex Aiono) [MDZN Remix]', artists: ['Alex Aiono', 'Feder', 'MDZN'], durationMs: 277440 });
  const cand2 = makeAppleSong({ name: 'Lordly (feat. Alex Aiono) [MDZN Remix]', artistName: 'Feder', durationInMillis: 277440 });
  assert.equal(assess(src2, cand2).accepted, true);
});

test('Swapped guest artist is strictly rejected in both balanced and high_recall modes', () => {
  const src = makeTrack({ title: 'Attachments', artists: ['Pressa', 'Coi Leray'], durationMs: 171177, album: 'Gardner Express (Deluxe)' });
  const wrong = makeAppleSong({ id: '1', name: 'Attachments', artistName: 'Pressa & Taliban Glizzy', durationInMillis: 171000, albumName: 'Gardner Express (Deluxe)' });
  const right = makeAppleSong({ id: '2', name: 'Attachments (feat. Coi Leray)', artistName: 'Pressa', durationInMillis: 171000, albumName: 'Gardner Express (Deluxe)' });

  assert.equal(assess(src, wrong, [], { mode: 'balanced' }).accepted, false);
  assert.equal(assess(src, wrong, [], { mode: 'high_recall' }).accepted, false);
  assert.equal(selectMatch(src, [wrong, right])?.id, '2');
});

test('CJK+Latin glued artist and Traditional/Simplified Chinese normalize cleanly', () => {
  const src = makeTrack({ title: 'tktk', artists: ['蓝一多EDUO'], durationMs: 174315 });
  const cand = makeAppleSong({ name: 'tktk', artistName: 'EDUO', durationInMillis: 174316 });
  assert.equal(assess(src, cand).accepted, true);

  const trad = keys(['葉惠美']);
  const simp = keys(['叶惠美']);
  assert.equal([...trad].some((v) => simp.has(v)), true);
});

test('Strategy modes: balanced blocks bare Edit fallback while high_recall allows it, and both block Live/Cover', () => {
  const src = makeTrack({ title: 'Remember Where You Are (Single Edit)', artists: ['Jessie Ware'], durationMs: 209333 });
  const editCand = makeAppleSong({ name: 'Remember Where You Are (Edit)', artistName: 'Jessie Ware', durationInMillis: 209333 });
  const bareCand = makeAppleSong({ name: 'Remember Where You Are', artistName: 'Jessie Ware', durationInMillis: 210000 });
  const liveCand = makeAppleSong({ name: 'Remember Where You Are (Live)', artistName: 'Jessie Ware', durationInMillis: 209333 });

  assert.equal(assess(src, editCand, [], { mode: 'balanced' }).accepted, true);
  assert.equal(assess(src, bareCand, [], { mode: 'balanced' }).accepted, false);
  assert.equal(assess(src, bareCand, [], { mode: 'high_recall' }).accepted, true);
  assert.equal(assess(src, liveCand, [], { mode: 'high_recall' }).accepted, false);
});

test('Universal multi-storefront ISRC pivot bridges CN metadata to TR/US playable IDs and detects region-unavailable', async () => {
  const src = makeTrack({ title: '晴天', artists: ['周杰伦'], durationMs: 269747, album: '叶惠美' });
  assert.equal(storefrontLanguage('cn'), 'zh-Hans-CN');
  assert.equal(storefrontLanguage('tr'), 'en-US');
  assert.equal(pivotStorefronts(src, 'tr')[0].storefront, 'cn');
  assert.equal(pivotStorefronts(src, 'cn').some((p) => p.storefront === 'cn'), false);

  const mockCatalog = {
    async searchSongs(sf) {
      if (sf === 'tr') {
        return [makeAppleSong({ id: '1721464906', name: 'Sunny Day', artistName: 'Jay Chou', durationInMillis: 269747, albumName: 'Yeh, Hwei-Mei', isrc: 'TWK970300503' })];
      }
      if (sf === 'cn') {
        return [makeAppleSong({ id: '535824738', name: '晴天', artistName: '周杰伦', durationInMillis: 269747, albumName: '叶惠美', isrc: 'TWK970300503' })];
      }
      return [];
    },
    async lookupByIsrc(sf, isrc) {
      if (sf === 'tr' && isrc === 'TWK970300503') {
        return [makeAppleSong({ id: '1721464906', name: 'Sunny Day', artistName: 'Jay Chou', durationInMillis: 269747, albumName: 'Yeh, Hwei-Mei', isrc: 'TWK970300503' })];
      }
      return [];
    },
  };

  // TR user gets TR playable ID 1721464906 via CN ISRC pivot
  const trRes = await resolveTrack(src, mockCatalog, { storefront: 'tr' });
  assert.equal(trRes.match?.id, '1721464906');
  assert.equal(trRes.match?.basis, 'cross_storefront_isrc');

  // CN user gets CN playable ID 535824738 directly with zero pivot
  const cnRes = await resolveTrack(src, mockCatalog, { storefront: 'cn' });
  assert.equal(cnRes.match?.id, '535824738');

  // US user when track isn't licensed in US gets regionUnavailable = true
  const usRes = await resolveTrack(src, mockCatalog, { storefront: 'us' });
  assert.equal(usRes.match, null);
  assert.equal(usRes.audit.regionUnavailable, true);
  assert.equal(usRes.audit.reason, 'not_available_in_storefront');
});

test('topCandidates ranks plausible suggestions for manual UI confirmation', () => {
  const src = makeTrack({ title: 'Aftertaste', artists: ['DEAN'], durationMs: 183906 });
  const c1 = makeAppleSong({ id: '10', name: 'Aftertaste', artistName: 'DEAN', durationInMillis: 183905 });
  const c2 = makeAppleSong({ id: '20', name: 'Unrelated', artistName: 'Other', durationInMillis: 250000 });
  const top = topCandidates(src, [c2, c1], 3);
  assert.equal(top.length, 1);
  assert.equal(top[0].id, '10');
});
