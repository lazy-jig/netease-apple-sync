import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHIVE_MARKER,
  ARCHIVE_PLAYLIST_NAME,
  applyPlaylistRetention,
  parseManagedDailyPlaylist,
  planRetentionActions,
} from '../src/services/retention.js';

function makeLibraryPlaylist(id, date, { unmanaged = false } = {}) {
  return {
    id,
    attributes: {
      name: unmanaged ? `My Personal Playlist ${date}` : `网易云每日推荐 ${date}`,
      description: {
        standard: unmanaged ? 'hand-crafted favorites' : `Synced from NetEase Cloud Music (netease-apple-sync:${date})`,
      },
    },
  };
}

test('parseManagedDailyPlaylist strictly ignores user-owned non-managed playlists', () => {
  assert.equal(parseManagedDailyPlaylist(makeLibraryPlaylist('p.user1', '2026-12-10', { unmanaged: true })), null);
  const ok = parseManagedDailyPlaylist(makeLibraryPlaylist('p.d1', '2026-12-10'));
  assert.deepEqual(ok, { id: 'p.d1', name: '网易云每日推荐 2026-12-10', date: '2026-12-10' });
});

test('planRetentionActions handles all 4 modes accurately', () => {
  const managed = [
    { id: 'p.1', name: '网易云每日推荐 2026-12-05', date: '2026-12-05' }, // 9 days old
    { id: 'p.2', name: '网易云每日推荐 2026-12-07', date: '2026-12-07' }, // 7 days old -> expires in keep_7_days
    { id: 'p.3', name: '网易云每日推荐 2026-12-08', date: '2026-12-08' }, // 6 days old -> kept in keep_7_days
    { id: 'p.4', name: '网易云每日推荐 2026-12-13', date: '2026-12-13' }, // 1 day old -> kept in keep_7_days
    { id: 'p.5', name: '网易云每日推荐 2026-12-14', date: '2026-12-14' }, // today
  ];

  const pAll = planRetentionActions(managed, '2026-12-14', 'keep_all');
  assert.equal(pAll.toArchive.length, 0);
  assert.equal(pAll.toDelete.length, 0);

  const pToday = planRetentionActions(managed, '2026-12-14', 'keep_today');
  assert.deepEqual(pToday.toDelete.map((p) => p.date), ['2026-12-05', '2026-12-07', '2026-12-08', '2026-12-13']);
  assert.deepEqual(pToday.kept.map((p) => p.date), ['2026-12-14']);

  const p7 = planRetentionActions(managed, '2026-12-14', 'keep_7_days');
  assert.deepEqual(p7.toDelete.map((p) => p.date), ['2026-12-05', '2026-12-07']);
  assert.deepEqual(p7.kept.map((p) => p.date), ['2026-12-08', '2026-12-13', '2026-12-14']);

  const pArch = planRetentionActions(managed, '2026-12-14', 'archive_daily');
  assert.deepEqual(pArch.toArchive.map((p) => p.date), ['2026-12-05', '2026-12-07', '2026-12-08', '2026-12-13']);
});

test('applyPlaylistRetention archives deduplicated tracks and verifies before deleting old playlists', async () => {
  const tracks = new Map([
    ['p.old1', new Set(['101', '102'])],
    ['p.old2', new Set(['102', '103'])],
    ['p.today', new Set(['104'])],
    ['p.user', new Set(['999'])],
  ]);
  const deleted = [];
  let archiveCreated = null;

  const mockService = {
    async listLibraryPlaylists() {
      return [
        makeLibraryPlaylist('p.old1', '2026-12-10'),
        makeLibraryPlaylist('p.old2', '2026-12-13'),
        makeLibraryPlaylist('p.today', '2026-12-14'),
        makeLibraryPlaylist('p.user', '2026-12-10', { unmanaged: true }),
      ];
    },
    async findPlaylistByMarker() {
      return archiveCreated;
    },
    async createPlaylist(name, desc) {
      assert.equal(name, ARCHIVE_PLAYLIST_NAME);
      assert.ok(desc.includes(ARCHIVE_MARKER));
      archiveCreated = { id: 'p.archive', name };
      tracks.set('p.archive', new Set());
      return archiveCreated;
    },
    async getPlaylistTrackIds(id) {
      return new Set(tracks.get(id) || []);
    },
    async addTracksToPlaylist(id, ids) {
      const set = tracks.get(id);
      for (const x of ids) set.add(x);
    },
    async deletePlaylist(id) {
      deleted.push(id);
      tracks.delete(id);
    },
  };

  const res = await applyPlaylistRetention({ todayDate: '2026-12-14', retentionMode: 'archive_daily', service: mockService });
  assert.equal(res.archivedCount, 2);
  assert.equal(res.deletedCount, 2);
  assert.deepEqual(deleted, ['p.old1', 'p.old2']);
  assert.deepEqual([...tracks.get('p.archive')].sort(), ['101', '102', '103']);
  assert.ok(tracks.has('p.today'));
  assert.ok(tracks.has('p.user'));
});
