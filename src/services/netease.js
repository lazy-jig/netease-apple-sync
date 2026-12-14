/**
 * NetEase Cloud Music API client (QR login, daily recommendations, user playlists,
 * arbitrary playlist parsing/pagination, and artist alias enrichment).
 */

async function requestJson(url, options = {}) {
  const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(25000) });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from NetEase API (${res.status})`);
  }
  if (!res.ok) {
    throw new Error(data?.message || data?.msg || `NetEase API HTTP ${res.status}`);
  }
  return data;
}

/**
 * Extract numeric NetEase playlist ID from a raw ID or share URL.
 * Supports:
 * - "123456789"
 * - "https://music.163.com/#/playlist?id=123456789"
 * - "https://music.163.com/playlist?id=123456789&userid=..."
 * - "https://y.music.163.com/m/playlist?id=123456789"
 */
export function parseNeteasePlaylistId(input) {
  const raw = String(input || '').trim();
  if (/^\d{4,20}$/.test(raw)) return raw;
  const match = raw.match(/[?&#]id=(\d{4,20})(?:\b|&|#|$)/i) || raw.match(/\/playlist\/(\d{4,20})(?:[/?#]|$)/i);
  return match ? match[1] : null;
}

function normalizeNeteaseSong(song) {
  return {
    id: String(song.id),
    title: String(song.name || '').trim(),
    artist: (song.ar || song.artists || []).map((a) => a.name).filter(Boolean).join(' / '),
    artists: (song.ar || song.artists || []).map((a) => ({
      id: a.id ? String(a.id) : '',
      name: String(a.name || '').trim(),
      aliases: [...(a.alias || []), ...(a.tns || [])].filter(Boolean),
    })),
    album: String(song.al?.name || song.album?.name || '').trim(),
    durationMs: Number(song.dt || song.duration || 0) || null,
    coverUrl: song.al?.picUrl || song.album?.picUrl || '',
    titleAliases: [...(song.alia || []), ...(song.tns || [])].filter(Boolean),
  };
}

export function createNeteaseClient({ baseUrl, cookie = '' }) {
  const root = String(baseUrl || 'http://127.0.0.1:3001').replace(/\/$/, '');

  async function call(endpoint, params = {}, { withCookie = true } = {}) {
    const body = { ...params };
    if (withCookie && cookie) body.cookie = cookie;
    const sep = endpoint.includes('?') ? '&' : '?';
    return requestJson(`${root}${endpoint}${sep}timestamp=${Date.now()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function enrichAliases(songs, aliasCache = {}, { maxFetch = 40 } = {}) {
    let fetched = 0;
    for (const song of songs) {
      for (const artist of song.artists) {
        if (!artist.id || artist.aliases.length > 0) continue;
        if (Array.isArray(aliasCache[artist.id])) {
          artist.aliases = aliasCache[artist.id];
          continue;
        }
        if (fetched >= maxFetch) continue;
        fetched += 1;
        try {
          const detail = await call('/artist/detail', { id: artist.id });
          const info = detail?.data?.artist || {};
          const extra = [...new Set([...(info.alias || []), ...(info.transNames || [])].filter(Boolean))];
          aliasCache[artist.id] = extra;
          artist.aliases = extra;
        } catch {
          aliasCache[artist.id] = [];
        }
      }
    }
    return songs;
  }

  return {
    async startQrLogin() {
      const keyRes = await call('/login/qr/key', {}, { withCookie: false });
      const key = keyRes?.data?.unikey;
      if (!key) throw new Error('Failed to create NetEase QR login key');
      const qrRes = await call('/login/qr/create', { key, qrimg: true }, { withCookie: false });
      return { key, qrimg: qrRes?.data?.qrimg, qrurl: qrRes?.data?.qrurl };
    },

    async checkQrLogin(key) {
      return call('/login/qr/check', { key }, { withCookie: false });
    },

    async getLoginStatus() {
      const res = await call('/login/status');
      const profile = res?.data?.profile;
      if (!profile?.userId) return { loggedIn: false, userId: '', nickname: '' };
      return { loggedIn: true, userId: String(profile.userId), nickname: String(profile.nickname || '') };
    },

    async getDailyRecommendations({ aliasCache = {} } = {}) {
      const body = await call('/recommend/songs');
      const rawSongs = body?.data?.dailySongs || body?.recommend || [];
      const songs = rawSongs.map(normalizeNeteaseSong);
      return enrichAliases(songs, aliasCache);
    },

    async getUserPlaylists() {
      const profile = await this.getLoginStatus();
      if (!profile.loggedIn) throw new Error('请先扫码登录网易云音乐');
      const body = await call('/user/playlist', { uid: profile.userId, limit: 100, offset: 0 });
      return (body?.playlist || []).map((pl) => ({
        id: String(pl.id),
        name: String(pl.name || '').trim(),
        trackCount: Number(pl.trackCount || 0),
        coverUrl: pl.coverImgUrl || '',
        creator: pl.creator?.nickname || '',
        owned: String(pl.userId || '') === profile.userId,
      }));
    },

    async getPlaylistWithTracks(playlistInput, { aliasCache = {}, maxTracks = 1000 } = {}) {
      const id = parseNeteasePlaylistId(playlistInput);
      if (!id) throw new Error('无效的网易云歌单链接或 ID');
      const detail = await call('/playlist/detail', { id });
      const pl = detail?.playlist;
      if (!pl?.id) throw new Error('未找到该网易云歌单，请确认链接有效或歌单未设为私密');
      const total = Math.min(Number(pl.trackCount || 0) || maxTracks, maxTracks);

      const allRaw = [];
      const pageSize = 200;
      for (let offset = 0; offset < total; offset += pageSize) {
        const page = await call('/playlist/track/all', { id, limit: pageSize, offset });
        const chunk = page?.songs || [];
        if (!chunk.length) break;
        allRaw.push(...chunk);
        if (chunk.length < pageSize) break;
      }

      const unique = [...new Map(allRaw.map((s) => [String(s.id), normalizeNeteaseSong(s)])).values()];
      await enrichAliases(unique, aliasCache, { maxFetch: 60 });
      return {
        id: String(pl.id),
        name: String(pl.name || `网易云歌单 ${id}`).trim(),
        description: String(pl.description || '').trim(),
        trackCount: unique.length,
        coverUrl: pl.coverImgUrl || '',
        songs: unique,
      };
    },
  };
}
