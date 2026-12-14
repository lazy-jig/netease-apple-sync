/**
 * NetEase Cloud Music API client (QR login, daily recommendations, artist alias enrichment).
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
      const songs = rawSongs.map((song) => ({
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
      }));

      // Enrich missing artist aliases with bounded cache
      for (const song of songs) {
        for (const artist of song.artists) {
          if (!artist.id || artist.aliases.length > 0) continue;
          if (Array.isArray(aliasCache[artist.id])) {
            artist.aliases = aliasCache[artist.id];
            continue;
          }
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
    },
  };
}
