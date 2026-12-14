/**
 * Managed daily playlist retention & archive engine.
 *
 * Supported retention modes:
 * - `archive_daily` (default): Keep today's daily playlist; merge older daily playlists
 *   (deduplicated) into one archive playlist, verify track presence, then remove old daily playlists.
 * - `keep_7_days`: Keep daily playlists from the last 7 calendar days (including today); remove older managed daily playlists.
 * - `keep_today`: Keep only today's daily playlist; remove all older managed daily playlists once today's import succeeds.
 * - `keep_all`: Keep every daily playlist forever without archiving or deleting.
 *
 * Safety invariant: Only playlists whose description contains `netease-apple-sync:YYYY-MM-DD`
 * AND whose title matches `网易云每日推荐 YYYY-MM-DD` are ever managed or deleted.
 */

export const VALID_RETENTION_MODES = ['archive_daily', 'keep_7_days', 'keep_today', 'keep_all'];
export const ARCHIVE_PLAYLIST_NAME = '网易云每日推荐 · 历史归档';
export const ARCHIVE_MARKER = 'netease-apple-sync:archive:v1';

export function normalizeRetentionMode(mode) {
  return VALID_RETENTION_MODES.includes(mode) ? mode : 'archive_daily';
}

export function parseManagedDailyPlaylist(playlist) {
  const desc = playlist?.attributes?.description?.standard || playlist?.attributes?.description || playlist?.description || '';
  const name = playlist?.attributes?.name || playlist?.name || '';
  const id = String(playlist?.id || '');
  const markerMatch = String(desc).match(/netease-apple-sync:(\d{4}-\d{2}-\d{2})/);
  if (!markerMatch) return null;
  const date = markerMatch[1];
  if (name !== `网易云每日推荐 ${date}`) return null;
  if (!/^p\.[\w.-]+$/.test(id)) return null;
  return { id, name, date };
}

export function calendarDaysDiff(fromDateStr, toDateStr) {
  const a = Date.parse(`${fromDateStr}T00:00:00Z`);
  const b = Date.parse(`${toDateStr}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/**
 * Determine which managed daily playlists should be merged/deleted for a given retention mode.
 */
export function planRetentionActions(managedPlaylists, todayDate, retentionMode) {
  const mode = normalizeRetentionMode(retentionMode);
  const older = managedPlaylists
    .filter((p) => p.date < todayDate)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  if (mode === 'keep_all') {
    return { mode, toArchive: [], toDelete: [], kept: managedPlaylists };
  }
  if (mode === 'archive_daily') {
    return { mode, toArchive: older, toDelete: older, kept: managedPlaylists.filter((p) => p.date >= todayDate) };
  }
  if (mode === 'keep_today') {
    return { mode, toArchive: [], toDelete: older, kept: managedPlaylists.filter((p) => p.date >= todayDate) };
  }
  // keep_7_days: keep today + previous 6 days (7 calendar days total, diff 0..6)
  const expired = older.filter((p) => calendarDaysDiff(p.date, todayDate) >= 7);
  const kept = managedPlaylists.filter((p) => calendarDaysDiff(p.date, todayDate) < 7);
  return { mode, toArchive: [], toDelete: expired, kept };
}

/**
 * Execute playlist retention safely against an AppleService-compatible client.
 *
 * `service` must implement:
 * - listLibraryPlaylists()
 * - findPlaylistByMarker(name, marker)
 * - createPlaylist(name, description)
 * - getPlaylistTrackIds(playlistId)
 * - addTracksToPlaylist(playlistId, songIds)
 * - deletePlaylist(playlistId)
 */
export async function applyPlaylistRetention({
  todayDate,
  retentionMode = 'archive_daily',
  service,
  onProgress = () => {},
}) {
  const mode = normalizeRetentionMode(retentionMode);
  if (mode === 'keep_all') {
    return { mode, archivedCount: 0, deletedCount: 0, archivePlaylist: null, keptCount: 0 };
  }

  const allLibrary = await service.listLibraryPlaylists();
  const managed = allLibrary.map(parseManagedDailyPlaylist).filter(Boolean);
  const plan = planRetentionActions(managed, todayDate, mode);

  let archivePlaylist = null;
  let archivedCount = 0;
  let deletedCount = 0;

  if (plan.toArchive.length > 0) {
    onProgress(`正在合并 ${plan.toArchive.length} 张往日歌单至历史归档…`);
    archivePlaylist =
      (await service.findPlaylistByMarker(ARCHIVE_PLAYLIST_NAME, ARCHIVE_MARKER)) ||
      (await service.createPlaylist(ARCHIVE_PLAYLIST_NAME, `Auto-archived daily playlists (${ARCHIVE_MARKER})`));

    let archiveExisting = await service.getPlaylistTrackIds(archivePlaylist.id);
    for (const src of plan.toArchive) {
      const srcTracks = [...(await service.getPlaylistTrackIds(src.id))];
      const missing = srcTracks.filter((id) => !archiveExisting.has(id));
      if (missing.length) {
        await service.addTracksToPlaylist(archivePlaylist.id, missing);
        archiveExisting = await service.getPlaylistTrackIds(archivePlaylist.id);
      }
      // Safety verification: only delete old daily playlist once all its tracks are confirmed in archive!
      const verified = srcTracks.every((id) => archiveExisting.has(id));
      if (verified) {
        await service.deletePlaylist(src.id);
        archivedCount += 1;
        deletedCount += 1;
      }
    }
    return {
      mode,
      archivedCount,
      deletedCount,
      archivePlaylist: { ...archivePlaylist, trackCount: archiveExisting.size },
      keptCount: plan.kept.length,
    };
  }

  if (plan.toDelete.length > 0) {
    onProgress(`正在按「${mode === 'keep_today' ? '仅保留当天' : '保留近 7 天'}」策略清理 ${plan.toDelete.length} 张过期歌单…`);
    for (const src of plan.toDelete) {
      await service.deletePlaylist(src.id);
      deletedCount += 1;
    }
  }

  return { mode, archivedCount, deletedCount, archivePlaylist, keptCount: plan.kept.length };
}
