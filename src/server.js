/**
 * Standalone HTTP server, daily auto-scheduler, and arbitrary playlist transfer service.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { normalizeOptions, MATCHER_REVISION } from './matcher/index.js';
import { createNeteaseClient, parseNeteasePlaylistId } from './services/netease.js';
import { AppleService } from './services/apple.js';
import { localDateString, runDailyImport } from './services/importer.js';
import { runPlaylistTransfer } from './services/transfer.js';
import {
  computeNextRunAt,
  evaluateScheduleTick,
  nextRetryState,
  normalizeScheduleConfig,
} from './services/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(rootDir, 'data'));
const port = Number(process.env.PORT || 5175);
const host = process.env.HOST || '127.0.0.1';
const demoMode = process.env.DEMO_MODE === 'true';
const timeZone = process.env.TZ || 'Asia/Shanghai';

const configPath = path.join(dataDir, 'config.json');
const statePath = path.join(dataDir, 'state.json');
const transferStatePath = path.join(dataDir, 'transfer-state.json');
const aliasCachePath = path.join(dataDir, 'artist-aliases.json');
const manualPath = path.join(dataDir, 'manual-matches.json');
const importsDir = path.join(dataDir, 'imports');
const transfersDir = path.join(dataDir, 'transfers');

const csrfToken = randomUUID();
const sseClients = new Set();
let activeRun = null;
let activeTransfer = null;
let activeTransferAbort = null;

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
}

async function loadConfig() {
  const saved = await readJson(configPath, {});
  return {
    neteaseApiBaseUrl: process.env.NETEASE_API_BASE_URL || saved.neteaseApiBaseUrl || 'http://127.0.0.1:3001',
    neteaseCookie: process.env.NETEASE_COOKIE || saved.neteaseCookie || '',
    neteaseNickname: saved.neteaseNickname || '',
    appleStorefront: (process.env.APPLE_STOREFRONT || saved.appleStorefront || 'cn').toLowerCase(),
    matching: normalizeOptions({
      mode: saved.matching?.mode ?? process.env.MATCHING_MODE,
      explicitPreference: saved.matching?.explicitPreference ?? process.env.MATCHING_EXPLICIT_PREFERENCE,
      crossStorefront:
        saved.matching?.crossStorefront ??
        (process.env.MATCHING_CROSS_STOREFRONT ? process.env.MATCHING_CROSS_STOREFRONT !== 'false' : true),
    }),
    schedule: normalizeScheduleConfig({
      enabled: saved.schedule?.enabled ?? (process.env.SYNC_ENABLED ? process.env.SYNC_ENABLED !== 'false' : true),
      hour: saved.schedule?.hour ?? Number(process.env.SYNC_HOUR ?? 6),
      minute: saved.schedule?.minute ?? Number(process.env.SYNC_MINUTE ?? 30),
      catchUpOnStart:
        saved.schedule?.catchUpOnStart ??
        (process.env.CATCH_UP_ON_START ? process.env.CATCH_UP_ON_START !== 'false' : true),
      retentionMode: saved.schedule?.retentionMode ?? process.env.RETENTION_MODE ?? 'archive_daily',
    }),
  };
}

function buildDemoTransferState() {
  return {
    running: false,
    progress: null,
    lastTransfer: {
      sourceId: '88240192',
      sourceName: '深夜写代码循环 · R&B / Hip-Hop',
      status: 'partial_success',
      total: 86,
      matched: 81,
      added: 81,
      skippedExisting: 0,
      playlist: { id: 'p.demo-transfer', name: '深夜写代码循环 · R&B / Hip-Hop' },
      finishedAt: new Date(Date.now() - 180000).toISOString(),
      unmatched: [
        {
          id: '3001',
          title: '富士山下（粤语现场版）',
          artist: '陈奕迅',
          audit: {
            reason: 'not_available_in_storefront',
            regionUnavailable: true,
            pivotStorefront: 'cn',
            candidates: [],
          },
        },
        {
          id: '3002',
          title: 'Starboy (Kygo Remix)',
          artist: 'The Weeknd / Daft Punk',
          audit: {
            reason: 'unmatched',
            regionUnavailable: false,
            candidates: [
              { id: '1440871397', name: 'Starboy (feat. Daft Punk)', artist: 'The Weeknd', album: 'Starboy', durationMs: 230453, score: 0.92 },
              { id: '1440871401', name: 'Starboy (Kygo Remix) [feat. Daft Punk]', artist: 'The Weeknd', album: 'Starboy (Remixes)', durationMs: 244100, score: 0.89 },
            ],
          },
        },
      ],
    },
    history: [
      { sourceId: '88240192', sourceName: '深夜写代码循环 · R&B / Hip-Hop', targetName: '深夜写代码循环 · R&B / Hip-Hop', matched: 81, total: 86, added: 81, status: 'partial_success', finishedAt: new Date(Date.now() - 180000).toISOString() },
      { sourceId: '10094521', sourceName: '我喜欢的音乐', targetName: '网易云红心迁移', matched: 214, total: 228, added: 196, status: 'partial_success', finishedAt: '2026-12-12T14:22:10.000Z' },
      { sourceId: '77412098', sourceName: '开车必听华语经典', targetName: '开车必听华语经典', matched: 48, total: 48, added: 48, status: 'completed', finishedAt: '2026-12-10T09:15:40.000Z' },
    ],
  };
}

function buildDemoState(cfg) {
  const today = localDateString(new Date(), timeZone);
  return {
    demoMode: true,
    running: false,
    progress: '',
    lastScheduledDate: today,
    nextRunAt: computeNextRunAt(new Date(), cfg.schedule, today, timeZone),
    retryState: null,
    summary: { total: 30, matched: 27, failed: 3 },
    lastRun: {
      date: today,
      reason: 'scheduled',
      startedAt: new Date(Date.now() - 42000).toISOString(),
      finishedAt: new Date(Date.now() - 4000).toISOString(),
      status: 'partial_success',
      playlist: { id: 'p.demo-today', name: `网易云每日推荐 ${today}` },
      retention: {
        mode: cfg.schedule.retentionMode,
        archivedCount: 1,
        deletedCount: 1,
        archivePlaylist: { id: 'p.demo-archive', name: '网易云每日推荐 · 历史归档', trackCount: 418 },
        keptCount: cfg.schedule.retentionMode === 'keep_7_days' ? 7 : 1,
      },
      failed: [
        {
          id: '2001',
          title: '晴天（独立翻唱 Demo）',
          artist: 'Indie Cover Artist',
          audit: { reason: 'not_available_in_storefront', regionUnavailable: true, pivotStorefront: 'cn', candidates: [] },
        },
        {
          id: '2002',
          title: 'Aftertaste (Live Session)',
          artist: 'DEAN & Anderson .Paak',
          audit: {
            reason: 'unmatched',
            regionUnavailable: false,
            candidates: [
              { id: '1801001', name: 'Aftertaste', artist: 'DEAN & Anderson .Paak', album: 'K-POPS! - Single', durationMs: 183906, score: 0.91 },
              { id: '1801002', name: 'Aftertaste (Acoustic)', artist: 'DEAN', album: 'K-POPS! Sessions', durationMs: 192000, score: 0.74 },
            ],
          },
        },
        {
          id: '2003',
          title: 'Night Drive (Club Edit)',
          artist: 'Synthwave Collective',
          audit: {
            reason: 'unmatched',
            regionUnavailable: false,
            candidates: [
              { id: '1802001', name: 'Night Drive (Extended Mix)', artist: 'Synthwave Collective', album: 'Midnight EP', durationMs: 245000, score: 0.86 },
            ],
          },
        },
      ],
    },
    history: [
      { date: today, reason: 'scheduled', matched: 27, total: 30, failed: 3, status: 'partial_success', retentionMode: cfg.schedule.retentionMode, finishedAt: new Date(Date.now() - 4000).toISOString() },
      { date: '2026-12-13', reason: 'scheduled', matched: 29, total: 30, failed: 1, status: 'partial_success', retentionMode: 'archive_daily', finishedAt: '2026-12-12T22:31:12.000Z' },
      { date: '2026-12-12', reason: 'scheduled', matched: 30, total: 30, failed: 0, status: 'success', retentionMode: 'archive_daily', finishedAt: '2026-12-11T22:30:55.000Z' },
      { date: '2026-12-11', reason: 'startup-catchup', matched: 26, total: 29, failed: 3, status: 'partial_success', retentionMode: 'archive_daily', finishedAt: '2026-12-11T01:12:04.000Z' },
      { date: '2026-12-10', reason: 'scheduled', matched: 28, total: 30, failed: 2, status: 'partial_success', retentionMode: 'archive_daily', finishedAt: '2026-12-09T22:31:08.000Z' },
    ],
  };
}

function redactConfig(cfg, apple) {
  return {
    neteaseLoggedIn: demoMode ? true : Boolean(cfg.neteaseCookie),
    neteaseNickname: demoMode ? 'Demo Listener' : cfg.neteaseNickname,
    apple: demoMode ? { authorized: true, storefront: cfg.appleStorefront || 'tr', loginActive: false } : apple.status(),
    matching: cfg.matching,
    schedule: cfg.schedule,
    matcherRevision: MATCHER_REVISION,
    timeZone,
    demoMode,
  };
}

const defaultState = {
  running: false,
  lastScheduledDate: '',
  progress: '',
  retryState: null,
  summary: { total: 0, matched: 0, failed: 0 },
  lastRun: null,
  history: [],
};

const defaultTransferState = {
  running: false,
  progress: null,
  lastTransfer: null,
  history: [],
};

function broadcast(event, payload) {
  const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function parseBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 512 * 1024) throw new Error('Payload too large');
  }
  return raw ? JSON.parse(raw) : {};
}

await mkdir(importsDir, { recursive: true });
await mkdir(transfersDir, { recursive: true });
const initialCfg = await loadConfig();
const appleService = new AppleService({
  dataDir,
  storefront: initialCfg.appleStorefront,
  developerToken: process.env.APPLE_DEVELOPER_TOKEN || '',
  musicUserToken: process.env.APPLE_MUSIC_USER_TOKEN || '',
});
await appleService.initialize();

async function runSync({ reason = 'manual' } = {}) {
  if (demoMode) {
    const cfg = await loadConfig();
    return buildDemoState(cfg);
  }
  if (activeRun) return activeRun;
  activeRun = (async () => {
    const date = localDateString(new Date(), timeZone);
    const startedAt = new Date().toISOString();
    const prev = await readJson(statePath, defaultState);
    const state = { ...prev, running: true, progress: '正在获取网易云每日推荐…' };
    await writeJson(statePath, state);
    broadcast('state', state);
    try {
      const cfg = await loadConfig();
      if (!cfg.neteaseCookie) throw new Error('请先扫码登录网易云音乐');
      if (!appleService.isAuthorized()) throw new Error('请先连接 Apple Music');
      const netease = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl, cookie: cfg.neteaseCookie });
      const aliasCache = await readJson(aliasCachePath, {});
      const songs = await netease.getDailyRecommendations({ aliasCache });
      await writeJson(aliasCachePath, aliasCache);
      if (!songs.length) throw new Error('网易云未返回每日推荐歌曲');

      const ledgerPath = path.join(importsDir, `${date}.json`);
      const manualMap = await readJson(manualPath, {});
      const result = await runDailyImport({
        date,
        songs,
        appleService,
        matchingOptions: cfg.matching,
        retentionMode: cfg.schedule.retentionMode,
        manualMap,
        loadLedger: () => readJson(ledgerPath, null),
        saveLedger: (v) => writeJson(ledgerPath, v),
        onProgress: (msg) => {
          state.progress = msg;
          broadcast('progress', { message: msg });
        },
      });

      const finishedAt = new Date().toISOString();
      const status = result.imported ? (result.unmatched.length ? 'partial_success' : 'success') : 'no_matches';
      const historyItem = {
        date,
        reason,
        matched: result.imported,
        total: result.total,
        failed: result.unmatched.length,
        status,
        retentionMode: cfg.schedule.retentionMode,
        finishedAt,
      };
      const history = [historyItem, ...(prev.history || []).filter((h) => h.date !== date)].slice(0, 14);
      const done = {
        ...prev,
        running: false,
        progress: '',
        lastScheduledDate: date,
        retryState: null,
        summary: { total: result.total, matched: result.imported, failed: result.unmatched.length },
        lastRun: {
          date,
          reason,
          startedAt,
          finishedAt,
          status,
          playlist: result.playlist,
          retention: result.retention,
          failed: result.unmatched,
        },
        history,
      };
      await writeJson(statePath, done);
      broadcast('state', done);
      return done;
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const isAuthErr = error.code === 'apple_login_required';
      const retry = isAuthErr ? null : nextRetryState(date, prev.retryState);
      const failed = {
        ...prev,
        running: false,
        progress: '',
        retryState: retry,
        lastRun: {
          date,
          reason,
          startedAt,
          finishedAt,
          status: isAuthErr ? 'awaiting_apple_login' : 'failed',
          error: error.message,
          failed: [],
        },
      };
      await writeJson(statePath, failed);
      broadcast('state', failed);
      return failed;
    } finally {
      activeRun = null;
    }
  })();
  return activeRun;
}

async function startTransfer({ sourceInput, targetMode = 'create', targetName = '', targetPlaylistId = '' } = {}) {
  if (demoMode) {
    return buildDemoTransferState();
  }
  if (activeTransfer) throw new Error('已有歌单迁移任务正在运行，请等待完成或先停止当前任务');
  const sourceId = parseNeteasePlaylistId(sourceInput);
  if (!sourceId) throw new Error('请从列表选择网易云歌单，或粘贴有效的网易云歌单链接 / ID');

  const controller = new AbortController();
  activeTransferAbort = controller;

  activeTransfer = (async () => {
    const prev = await readJson(transferStatePath, defaultTransferState);
    const live = {
      ...prev,
      running: true,
      progress: { phase: 'loading', current: 0, total: 0, matched: 0, unmatched: 0, message: '正在拉取网易云歌单曲目…' },
    };
    await writeJson(transferStatePath, live);
    broadcast('transfer', live);

    try {
      const cfg = await loadConfig();
      if (!appleService.isAuthorized()) throw new Error('请先连接 Apple Music');
      const netease = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl, cookie: cfg.neteaseCookie });
      const aliasCache = await readJson(aliasCachePath, {});
      const sourcePlaylist = await netease.getPlaylistWithTracks(sourceId, { aliasCache });
      await writeJson(aliasCachePath, aliasCache);

      const ledgerPath = path.join(transfersDir, `${sourcePlaylist.id}.json`);
      const manualMap = await readJson(manualPath, {});
      const result = await runPlaylistTransfer({
        sourcePlaylist,
        targetMode: targetMode === 'append' ? 'append' : 'create',
        targetName: String(targetName || '').trim(),
        targetPlaylistId: String(targetPlaylistId || '').trim(),
        appleService,
        matchingOptions: cfg.matching,
        manualMap,
        loadLedger: () => readJson(ledgerPath, null),
        saveLedger: (v) => writeJson(ledgerPath, v),
        signal: controller.signal,
        onProgress: (p) => {
          live.progress = p;
          broadcast('transfer', live);
        },
      });

      const finishedAt = new Date().toISOString();
      const historyItem = {
        sourceId: result.sourceId,
        sourceName: result.sourceName,
        targetName: result.playlist?.name || targetName || result.sourceName,
        matched: result.matched,
        total: result.total,
        added: result.added,
        status: result.status,
        finishedAt,
      };
      const done = {
        running: false,
        progress: null,
        lastTransfer: { ...result, finishedAt },
        history: [historyItem, ...(prev.history || []).filter((h) => !(h.sourceId === result.sourceId && h.finishedAt === finishedAt))].slice(0, 15),
      };
      await writeJson(transferStatePath, done);
      broadcast('transfer', done);
      return done;
    } catch (error) {
      const failed = {
        ...prev,
        running: false,
        progress: null,
        lastTransfer: {
          sourceId,
          sourceName: targetName || `歌单 ${sourceId}`,
          status: 'failed',
          error: error.message,
          total: 0,
          matched: 0,
          added: 0,
          unmatched: [],
          finishedAt: new Date().toISOString(),
        },
      };
      await writeJson(transferStatePath, failed);
      broadcast('transfer', failed);
      return failed;
    } finally {
      activeTransfer = null;
      activeTransferAbort = null;
    }
  })();

  return activeTransfer;
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method === 'POST') {
      if (req.headers['x-local-token'] !== csrfToken) {
        sendJson(res, 403, { error: '会话令牌无效，请刷新页面重试' });
        return;
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const cfg = await loadConfig();
      const state = demoMode ? buildDemoState(cfg) : await readJson(statePath, defaultState);
      const transfer = demoMode ? buildDemoTransferState() : await readJson(transferStatePath, defaultTransferState);
      const nextRunAt = computeNextRunAt(new Date(), cfg.schedule, state.lastScheduledDate || '', timeZone);
      sendJson(res, 200, {
        ...state,
        running: Boolean(activeRun),
        nextRunAt,
        transfer: { ...transfer, running: Boolean(activeTransfer) },
        csrfToken,
        config: redactConfig(cfg, appleService),
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/matching-config') {
      const cfg = await loadConfig();
      sendJson(res, 200, { matching: cfg.matching, storefront: appleService.storefront });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/matching-config') {
      const body = await parseBody(req);
      const saved = await readJson(configPath, {});
      const matching = normalizeOptions({ ...(saved.matching || {}), ...body });
      await writeJson(configPath, { ...saved, matching });
      sendJson(res, 200, { ok: true, matching, storefront: appleService.storefront });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/schedule-config') {
      const cfg = await loadConfig();
      const state = await readJson(statePath, defaultState);
      sendJson(res, 200, {
        schedule: cfg.schedule,
        nextRunAt: computeNextRunAt(new Date(), cfg.schedule, state.lastScheduledDate || '', timeZone),
        timeZone,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/schedule-config') {
      const body = await parseBody(req);
      const saved = await readJson(configPath, {});
      const schedule = normalizeScheduleConfig({ ...(saved.schedule || {}), ...body });
      await writeJson(configPath, { ...saved, schedule });
      const state = await readJson(statePath, defaultState);
      const nextRunAt = computeNextRunAt(new Date(), schedule, state.lastScheduledDate || '', timeZone);
      sendJson(res, 200, { ok: true, schedule, nextRunAt, timeZone });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/netease/playlists') {
      if (demoMode) {
        sendJson(res, 200, {
          playlists: [
            { id: '10094521', name: '我喜欢的音乐', trackCount: 228, owned: true },
            { id: '88240192', name: '深夜写代码循环 · R&B / Hip-Hop', trackCount: 86, owned: true },
            { id: '77412098', name: '开车必听华语经典', trackCount: 48, owned: true },
            { id: '55192044', name: '日系 City Pop 精选', trackCount: 64, owned: false },
          ],
        });
        return;
      }
      const cfg = await loadConfig();
      if (!cfg.neteaseCookie) {
        sendJson(res, 200, { playlists: [] });
        return;
      }
      const netease = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl, cookie: cfg.neteaseCookie });
      sendJson(res, 200, { playlists: await netease.getUserPlaylists() });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/apple/playlists') {
      if (demoMode) {
        sendJson(res, 200, {
          playlists: [
            { id: 'p.demo-archive', name: '网易云每日推荐 · 历史归档', canEdit: true },
            { id: 'p.demo-transfer', name: '深夜写代码循环 · R&B / Hip-Hop', canEdit: true },
            { id: 'p.demo-drive', name: '通勤车载歌单', canEdit: true },
          ],
        });
        return;
      }
      if (!appleService.isAuthorized()) {
        sendJson(res, 200, { playlists: [] });
        return;
      }
      sendJson(res, 200, { playlists: await appleService.listSimplePlaylists() });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/transfer/status') {
      const transfer = demoMode ? buildDemoTransferState() : await readJson(transferStatePath, defaultTransferState);
      sendJson(res, 200, { ...transfer, running: Boolean(activeTransfer) });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/transfer/start') {
      const body = await parseBody(req);
      if (demoMode) {
        sendJson(res, 202, { accepted: true, demo: true });
        return;
      }
      void startTransfer(body).catch(() => {});
      sendJson(res, 202, { accepted: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/transfer/cancel') {
      activeTransferAbort?.abort();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/manual-match') {
      const body = await parseBody(req);
      const songId = String(body.songId || '');
      const appleId = String(body.appleId || '');
      if (!/^\d+$/.test(songId) || !/^\d+$/.test(appleId)) {
        sendJson(res, 400, { error: '无效的歌曲 ID' });
        return;
      }
      const manual = await readJson(manualPath, {});
      manual[songId] = { id: appleId, name: String(body.name || ''), artist: String(body.artist || ''), updatedAt: new Date().toISOString() };
      await writeJson(manualPath, manual);

      // Optional one-click immediate backfill into the target Apple Music playlist
      let backfilled = false;
      const playlistId = String(body.playlistId || '');
      if (!demoMode && /^p\.[\w.-]+$/.test(playlistId) && appleService.isAuthorized()) {
        const existing = await appleService.getPlaylistTrackIds(playlistId);
        if (!existing.has(appleId)) {
          await appleService.addTracksToPlaylist(playlistId, [appleId]);
        }
        backfilled = true;
      }
      sendJson(res, 200, { ok: true, backfilled });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/netease/qr/start') {
      const cfg = await loadConfig();
      const netease = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl });
      sendJson(res, 200, await netease.startQrLogin());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/netease/qr/check') {
      const body = await parseBody(req);
      const cfg = await loadConfig();
      const netease = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl });
      const result = await netease.checkQrLogin(body.key);
      if (result.code === 803 && result.cookie) {
        const authed = createNeteaseClient({ baseUrl: cfg.neteaseApiBaseUrl, cookie: result.cookie });
        const profile = await authed.getLoginStatus().catch(() => ({ nickname: '' }));
        const saved = await readJson(configPath, {});
        await writeJson(configPath, { ...saved, neteaseCookie: result.cookie, neteaseNickname: profile.nickname || '' });
      }
      sendJson(res, 200, { code: result.code, message: result.message });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/apple/login') {
      sendJson(res, 200, await appleService.beginBrowserLogin());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/apple/finish') {
      sendJson(res, 200, await appleService.finishBrowserLogin());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/apple/close') {
      await appleService.closeBrowser();
      sendJson(res, 200, appleService.status());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/apple/screen') {
      const jpg = await appleService.screenshot();
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      res.end(jpg);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/apple/input') {
      await appleService.handleInput(await parseBody(req));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sync') {
      void runSync({ reason: 'manual' });
      sendJson(res, 202, { accepted: true });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write('\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const safeRel = path.normalize(decodeURIComponent(reqPath)).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(publicDir, safeRel);
    if (path.relative(publicDir, filePath).startsWith('..')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const ext = path.extname(filePath);
    const stream = createReadStream(filePath);
    stream.on('open', () => {
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      stream.pipe(res);
    });
    stream.on('error', () => {
      res.writeHead(404);
      res.end('Not found');
    });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

async function tickScheduler(isStartup = false) {
  if (demoMode || activeRun) return;
  const cfg = await loadConfig();
  const state = await readJson(statePath, defaultState);
  const decision = evaluateScheduleTick({
    now: new Date(),
    schedule: cfg.schedule,
    lastScheduledDate: state.lastScheduledDate || '',
    retryState: state.retryState || null,
    isStartup,
    timeZone,
  });
  if (!decision.shouldRun) return;
  void runSync({ reason: decision.reason });
}

if (!demoMode) {
  setTimeout(() => void tickScheduler(true), 12000);
  setInterval(() => void tickScheduler(false), 30000);
}

server.listen(port, host, () => {
  console.log(`netease-apple-sync listening on http://${host}:${port}${demoMode ? ' (DEMO MODE)' : ''}`);
});
