import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNeteasePlaylistId } from '../src/services/netease.js';
import { runPlaylistTransfer } from '../src/services/transfer.js';

function makeMockApple({ existingIds = [], catalogMap = {} } = {}) {
  const addedBatches = [];
  let searchCalls = 0;
  return {
    storefront: 'tr',
    get searchCalls() {
      return searchCalls;
    },
    addedBatches,
    createCatalogClient() {
      return {
        async searchSongs(sf, term) {
          searchCalls += 1;
          for (const [key, rows] of Object.entries(catalogMap)) {
            if (term.toLowerCase().includes(key.toLowerCase())) return rows;
          }
          return [];
        },
        async lookupByIsrc() {
          return [];
        },
      };
    },
    async findPlaylistByMarker() {
      return null;
    },
    async createPlaylist(name) {
      return { id: 'p.new123', name };
    },
    async getPlaylistTrackIds() {
      return new Set(existingIds);
    },
    async addTracksToPlaylist(id, ids) {
      addedBatches.push({ id, ids });
    },
  };
}

test('parseNeteasePlaylistId extracts IDs from raw IDs and all NetEase share URL formats', () => {
  assert.equal(parseNeteasePlaylistId('88240192'), '88240192');
  assert.equal(parseNeteasePlaylistId('https://music.163.com/#/playlist?id=88240192'), '88240192');
  assert.equal(parseNeteasePlaylistId('https://music.163.com/playlist?id=88240192&userid=12345'), '88240192');
  assert.equal(parseNeteasePlaylistId('https://y.music.163.com/m/playlist?id=88240192&creatorId=99'), '88240192');
  assert.equal(parseNeteasePlaylistId('https://example.com/not-a-playlist'), null);
});

test('runPlaylistTransfer creates playlist, deduplicates existing tracks, and resumes from ledger', async () => {
  const apple = makeMockApple({
    existingIds: ['1001'],
    catalogMap: {
      'song a': [{ id: '1001', attributes: { name: 'Song A', artistName: 'Artist A', durationInMillis: 180000, isrc: 'USAAA2400001' } }],
      'song b': [{ id: '1002', attributes: { name: 'Song B', artistName: 'Artist B', durationInMillis: 200000, isrc: 'USAAA2400002' } }],
    },
  });

  let savedLedger = null;
  const sourcePlaylist = {
    id: '555',
    name: 'My Mix',
    songs: [
      { id: '1', title: 'Song A', artist: 'Artist A', artists: [{ name: 'Artist A', aliases: [] }], durationMs: 180000 },
      { id: '2', title: 'Song B', artist: 'Artist B', artists: [{ name: 'Artist B', aliases: [] }], durationMs: 200000 },
    ],
  };

  const r1 = await runPlaylistTransfer({
    sourcePlaylist,
    targetMode: 'create',
    targetName: 'Custom Mix',
    appleService: apple,
    matchingOptions: { mode: 'balanced', explicitPreference: 'explicit', crossStorefront: true },
    loadLedger: async () => savedLedger,
    saveLedger: async (v) => { savedLedger = structuredClone(v); },
  });

  assert.equal(r1.status, 'completed');
  assert.equal(r1.playlist.name, 'Custom Mix');
  assert.equal(r1.matched, 2);
  assert.equal(r1.added, 1); // 1001 was already in existingIds, so only 1002 added!
  assert.equal(r1.skippedExisting, 1);
  assert.deepEqual(apple.addedBatches, [{ id: 'p.new123', ids: ['1002'] }]);

  // Re-running with saved ledger should NOT make any new catalog search calls
  const callsBefore = apple.searchCalls;
  const r2 = await runPlaylistTransfer({
    sourcePlaylist,
    targetMode: 'append',
    targetPlaylistId: 'p.existing99',
    appleService: apple,
    matchingOptions: { mode: 'balanced' },
    loadLedger: async () => savedLedger,
    saveLedger: async (v) => { savedLedger = structuredClone(v); },
  });
  assert.equal(apple.searchCalls, callsBefore);
  assert.equal(r2.playlist.id, 'p.existing99');
});

test('runPlaylistTransfer supports cooperative cancellation via AbortSignal', async () => {
  const controller = new AbortController();
  controller.abort();
  const apple = makeMockApple();
  let saved = null;
  const res = await runPlaylistTransfer({
    sourcePlaylist: {
      id: '999',
      name: 'Big List',
      songs: [{ id: '1', title: 'Song A', artist: 'Artist A', artists: [{ name: 'Artist A', aliases: [] }], durationMs: 180000 }],
    },
    appleService: apple,
    signal: controller.signal,
    loadLedger: async () => saved,
    saveLedger: async (v) => { saved = v; },
  });
  assert.equal(res.status, 'cancelled');
  assert.equal(apple.searchCalls, 0);
});
