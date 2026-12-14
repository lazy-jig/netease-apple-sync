/**
 * Idempotent daily recommendation importer using the v5 matching engine.
 */
import { resolveTrack } from '../matcher/index.js';
import { applyPlaylistRetention } from './retention.js';

export function localDateString(date = new Date(), timeZone = process.env.TZ || 'Asia/Shanghai') {
  return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(date);
}

export function isScheduleDue(now, lastDate, hour = 6, minute = 30, timeZone = process.env.TZ || 'Asia/Shanghai') {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return date !== lastDate && Number(parts.hour) * 60 + Number(parts.minute) >= hour * 60 + minute ? date : null;
}

export async function runDailyImport({
  date,
  songs,
  appleService,
  matchingOptions,
  retentionMode = 'archive_daily',
  manualMap = {},
  loadLedger,
  saveLedger,
  onProgress = () => {},
}) {
  const ledger = (await loadLedger()) || {
    date,
    playlist: null,
    matches: {},
    audits: {},
    imported: {},
    status: 'matching',
  };

  const uniqueSongs = [...new Map(songs.map((s) => [String(s.id), s])).values()];
  const catalogClient = appleService.createCatalogClient();
  const unmatched = [];

  for (const song of uniqueSongs) {
    const key = String(song.id);
    if (manualMap[key]) {
      ledger.matches[key] = { id: String(manualMap[key].id), basis: 'manual', name: manualMap[key].name || song.title };
      ledger.audits[key] = { reason: 'manual', regionUnavailable: false, candidates: [] };
      continue;
    }
    if (!ledger.matches[key]) {
      onProgress(`正在匹配：${song.title} — ${song.artist}`);
      const { match, audit } = await resolveTrack(song, catalogClient, {
        storefront: appleService.storefront,
        ...matchingOptions,
      });
      ledger.audits[key] = audit;
      if (match) ledger.matches[key] = match;
      await saveLedger(ledger);
    }
    if (!ledger.matches[key]) {
      unmatched.push({ ...song, audit: ledger.audits[key] || null });
    }
  }

  const matchedSongs = uniqueSongs.filter((s) => ledger.matches[String(s.id)]);
  if (!matchedSongs.length) {
    ledger.status = 'no_matches';
    ledger.updatedAt = new Date().toISOString();
    await saveLedger(ledger);
    return { playlist: null, imported: 0, total: uniqueSongs.length, unmatched };
  }

  const marker = `netease-apple-sync:${date}`;
  const playlistName = `网易云每日推荐 ${date}`;
  if (!ledger.playlist) {
    ledger.status = 'creating';
    await saveLedger(ledger);
    ledger.playlist =
      (await appleService.findPlaylistByMarker(playlistName, marker)) ||
      (await appleService.createPlaylist(playlistName, `Synced from NetEase Cloud Music (${marker})`));
    await saveLedger(ledger);
  }

  const existing = await appleService.getPlaylistTrackIds(ledger.playlist.id);
  const toAdd = [...new Set(matchedSongs.map((s) => String(ledger.matches[String(s.id)].id)))].filter((id) => !existing.has(id));

  if (toAdd.length) {
    ledger.status = 'adding';
    await saveLedger(ledger);
    await appleService.addTracksToPlaylist(ledger.playlist.id, toAdd);
  }

  for (const s of matchedSongs) {
    ledger.imported[String(s.id)] = String(ledger.matches[String(s.id)].id);
  }

  let retention = { mode: retentionMode, archivedCount: 0, deletedCount: 0, archivePlaylist: null, keptCount: 1 };
  try {
    retention = await applyPlaylistRetention({
      todayDate: date,
      retentionMode,
      service: appleService,
      onProgress,
    });
  } catch (err) {
    retention = { ...retention, error: err.message };
  }

  ledger.retention = retention;
  ledger.status = unmatched.length ? 'partial_success' : 'success';
  ledger.updatedAt = new Date().toISOString();
  await saveLedger(ledger);

  return {
    playlist: ledger.playlist,
    retention,
    imported: matchedSongs.length,
    total: uniqueSongs.length,
    unmatched,
  };
}
