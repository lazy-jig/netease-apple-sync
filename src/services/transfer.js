/**
 * Arbitrary NetEase playlist -> Apple Music transfer engine.
 *
 * Features:
 * - Reuses the full v5 cross-storefront ISRC matching engine
 * - Supports creating a new Apple Music playlist OR appending (deduplicated) to an existing one
 * - Resumable per-playlist ledger so interrupted large transfers don't re-search matched tracks
 * - Supports clean cooperative cancellation via AbortSignal
 * - Supports one-click backfill after manual candidate selection
 */
import { resolveTrack } from '../matcher/index.js';

export async function runPlaylistTransfer({
  sourcePlaylist,
  targetMode = 'create',
  targetName = '',
  targetPlaylistId = '',
  appleService,
  matchingOptions,
  manualMap = {},
  loadLedger,
  saveLedger,
  signal = null,
  onProgress = () => {},
}) {
  const songs = [...new Map((sourcePlaylist?.songs || []).map((s) => [String(s.id), s])).values()];
  if (!songs.length) throw new Error('该网易云歌单为空，没有可导入的歌曲');

  const ledger = (await loadLedger()) || {
    sourceId: String(sourcePlaylist.id),
    sourceName: sourcePlaylist.name,
    playlist: null,
    matches: {},
    audits: {},
    imported: {},
    status: 'matching',
    updatedAt: new Date().toISOString(),
  };

  const catalogClient = appleService.createCatalogClient();
  const unmatched = [];
  let matchedCount = 0;
  let cancelled = false;

  for (let i = 0; i < songs.length; i++) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const song = songs[i];
    const key = String(song.id);

    if (manualMap[key]) {
      ledger.matches[key] = {
        id: String(manualMap[key].id),
        basis: 'manual',
        name: manualMap[key].name || song.title,
        artist: manualMap[key].artist || song.artist,
      };
      ledger.audits[key] = { reason: 'manual', regionUnavailable: false, candidates: [] };
    } else if (!ledger.matches[key]) {
      onProgress({
        phase: 'matching',
        current: i + 1,
        total: songs.length,
        matched: matchedCount,
        unmatched: unmatched.length,
        message: `正在匹配 (${i + 1}/${songs.length})：${song.title} — ${song.artist}`,
      });
      const { match, audit } = await resolveTrack(song, catalogClient, {
        storefront: appleService.storefront,
        ...matchingOptions,
      });
      ledger.audits[key] = audit;
      if (match) ledger.matches[key] = match;
      ledger.updatedAt = new Date().toISOString();
      await saveLedger(ledger);
    }

    if (ledger.matches[key]) {
      matchedCount += 1;
    } else {
      unmatched.push({ ...song, audit: ledger.audits[key] || null });
    }
  }

  const matchedSongs = songs.filter((s) => ledger.matches[String(s.id)]);
  if (cancelled) {
    ledger.status = 'cancelled';
    ledger.updatedAt = new Date().toISOString();
    await saveLedger(ledger);
    return {
      status: 'cancelled',
      playlist: ledger.playlist,
      sourceId: String(sourcePlaylist.id),
      sourceName: sourcePlaylist.name,
      total: songs.length,
      matched: matchedSongs.length,
      added: 0,
      skippedExisting: 0,
      unmatched,
    };
  }

  if (!matchedSongs.length) {
    ledger.status = 'no_matches';
    ledger.updatedAt = new Date().toISOString();
    await saveLedger(ledger);
    return {
      status: 'no_matches',
      playlist: null,
      sourceId: String(sourcePlaylist.id),
      sourceName: sourcePlaylist.name,
      total: songs.length,
      matched: 0,
      added: 0,
      skippedExisting: 0,
      unmatched,
    };
  }

  onProgress({
    phase: 'writing',
    current: songs.length,
    total: songs.length,
    matched: matchedSongs.length,
    unmatched: unmatched.length,
    message: '正在准备目标 Apple Music 歌单并写入曲目…',
  });

  let playlist = null;
  if (targetMode === 'append' && /^p\.[\w.-]+$/.test(String(targetPlaylistId || ''))) {
    playlist = { id: String(targetPlaylistId), name: targetName || targetPlaylistId };
  } else if (ledger.playlist?.id && targetMode === 'create' && (!targetName || ledger.playlist.name === targetName)) {
    playlist = ledger.playlist;
  } else {
    const finalName = String(targetName || sourcePlaylist.name || `网易云歌单 ${sourcePlaylist.id}`).trim();
    const marker = `netease-apple-sync:playlist:${sourcePlaylist.id}`;
    playlist =
      (await appleService.findPlaylistByMarker(finalName, marker)) ||
      (await appleService.createPlaylist(finalName, `Imported from NetEase playlist ${sourcePlaylist.id} (${marker})`));
  }
  ledger.playlist = playlist;
  await saveLedger(ledger);

  const existing = await appleService.getPlaylistTrackIds(playlist.id);
  const uniqueTargetIds = [...new Set(matchedSongs.map((s) => String(ledger.matches[String(s.id)].id)))];
  const toAdd = uniqueTargetIds.filter((id) => !existing.has(id));
  const skippedExisting = uniqueTargetIds.length - toAdd.length;

  if (toAdd.length) {
    await appleService.addTracksToPlaylist(playlist.id, toAdd);
  }

  for (const s of matchedSongs) {
    ledger.imported[String(s.id)] = String(ledger.matches[String(s.id)].id);
  }
  ledger.status = unmatched.length ? 'partial_success' : 'completed';
  ledger.updatedAt = new Date().toISOString();
  await saveLedger(ledger);

  return {
    status: ledger.status,
    playlist,
    sourceId: String(sourcePlaylist.id),
    sourceName: sourcePlaylist.name,
    total: songs.length,
    matched: matchedSongs.length,
    added: toAdd.length,
    skippedExisting,
    unmatched,
  };
}
