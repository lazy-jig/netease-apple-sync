/**
 * Apple Music Catalog & Library Client.
 *
 * Supports two authentication modes:
 * 1. Official Apple Music API tokens (`APPLE_DEVELOPER_TOKEN` + `APPLE_MUSIC_USER_TOKEN`)
 * 2. Persistent Chromium browser session via Playwright (auto-extracts amp-api headers & storefront)
 */
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const APPLE_API_BASE = 'https://amp-api.music.apple.com';

export class AppleService {
  constructor({ dataDir, storefront = 'cn', developerToken = '', musicUserToken = '' } = {}) {
    this.dataDir = dataDir;
    this.storefront = String(storefront || 'cn').toLowerCase();
    this.developerToken = developerToken;
    this.musicUserToken = musicUserToken;
    this.sessionFile = path.join(dataDir, 'apple-session.json');
    this.profileDir = path.join(dataDir, 'apple-browser');
    this.browserContext = null;
    this.page = null;
    this.loginActive = false;
  }

  async initialize() {
    await mkdir(this.dataDir, { recursive: true });
    try {
      const saved = JSON.parse(await readFile(this.sessionFile, 'utf8'));
      if (saved.storefront) this.storefront = String(saved.storefront).toLowerCase();
      if (!this.developerToken && saved.developerToken) this.developerToken = saved.developerToken;
      if (!this.musicUserToken && saved.musicUserToken) this.musicUserToken = saved.musicUserToken;
    } catch {
      // No saved session yet
    }
  }

  isAuthorized() {
    return Boolean(this.developerToken && this.musicUserToken);
  }

  status() {
    return {
      authorized: this.isAuthorized(),
      storefront: this.storefront,
      loginActive: this.loginActive,
    };
  }

  async saveSession(patch) {
    Object.assign(this, patch);
    await writeFile(
      this.sessionFile,
      JSON.stringify(
        {
          storefront: this.storefront,
          developerToken: this.developerToken,
          musicUserToken: this.musicUserToken,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  async beginBrowserLogin() {
    const { chromium } = await import('playwright');
    await mkdir(this.profileDir, { recursive: true });
    this.browserContext = await chromium.launchPersistentContext(this.profileDir, {
      headless: true,
      viewport: { width: 1100, height: 760 },
      locale: 'en-US',
    });
    this.page = this.browserContext.pages()[0] || (await this.browserContext.newPage());
    this.page.on('request', (req) => {
      const headers = req.headers();
      if (req.url().includes('amp-api.music.apple.com')) {
        const auth = headers['authorization'] || '';
        const mut = headers['music-user-token'] || headers['media-user-token'] || '';
        const sfMatch = req.url().match(/\/v1\/catalog\/([a-z]{2})\//i);
        if (auth.startsWith('Bearer ') && mut) {
          void this.saveSession({
            developerToken: auth.slice(7).trim(),
            musicUserToken: mut.trim(),
            ...(sfMatch ? { storefront: sfMatch[1].toLowerCase() } : {}),
          });
        }
      }
    });
    await this.page.goto('https://music.apple.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    this.loginActive = true;
    return this.status();
  }

  async screenshot() {
    if (!this.page) throw new Error('Apple Music login window is not open');
    return this.page.screenshot({ type: 'jpeg', quality: 75 });
  }

  async handleInput(action) {
    if (!this.page) throw new Error('Apple Music login window is not open');
    if (action.type === 'click') await this.page.mouse.click(Number(action.x) || 0, Number(action.y) || 0);
    else if (action.type === 'text') await this.page.keyboard.insertText(String(action.text || ''));
    else if (action.type === 'key') await this.page.keyboard.press(String(action.key || 'Enter'));
    else if (action.type === 'scroll') await this.page.mouse.wheel(0, Number(action.y) || 0);
  }

  async finishBrowserLogin() {
    if (this.page) {
      await this.page.reload({ waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
    }
    if (this.isAuthorized()) await this.closeBrowser();
    return this.status();
  }

  async closeBrowser() {
    this.loginActive = false;
    if (this.browserContext) {
      await this.browserContext.close().catch(() => {});
      this.browserContext = null;
      this.page = null;
    }
  }

  async apiRequest(method, route, { params = {}, body = undefined, ok404 = false } = {}) {
    if (!this.isAuthorized()) {
      const err = new Error('Apple Music is not connected. Please sign in first.');
      err.code = 'apple_login_required';
      throw err;
    }
    const url = new URL(route, APPLE_API_BASE);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.developerToken}`,
        'Music-User-Token': this.musicUserToken,
        Origin: 'https://music.apple.com',
        Referer: 'https://music.apple.com/',
        'Content-Type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25000),
    });
    if (res.status === 404 && ok404) return null;
    if (res.status === 401 || res.status === 403) {
      const err = new Error('Apple Music session expired. Please reconnect.');
      err.code = 'apple_login_required';
      throw err;
    }
    if (!res.ok) {
      throw new Error(`Apple Music API HTTP ${res.status}`);
    }
    if (res.status === 204) return {};
    return res.json();
  }

  createCatalogClient() {
    return {
      searchSongs: async (storefront, term, lang, limit = 15) => {
        const data = await this.apiRequest('GET', `/v1/catalog/${storefront}/search`, {
          params: { term, types: 'songs', limit, l: lang },
          ok404: true,
        });
        return data?.results?.songs?.data || [];
      },
      lookupByIsrc: async (storefront, isrc, lang) => {
        const data = await this.apiRequest('GET', `/v1/catalog/${storefront}/songs`, {
          params: { 'filter[isrc]': isrc, l: lang },
          ok404: true,
        });
        return data?.data || [];
      },
      lookupByIds: async (storefront, ids, lang) => {
        const data = await this.apiRequest('GET', `/v1/catalog/${storefront}/songs`, {
          params: { ids: ids.join(','), l: lang },
          ok404: true,
        });
        return data?.data || [];
      },
    };
  }

  async listLibraryPlaylists() {
    const out = [];
    let next = '/v1/me/library/playlists?limit=100';
    for (let page = 0; page < 10 && next; page++) {
      const data = await this.apiRequest('GET', next, { ok404: true });
      if (!data) break;
      out.push(...(data.data || []));
      next = data.next || null;
    }
    return out;
  }

  async deletePlaylist(playlistId) {
    if (!/^p\.[\w.-]+$/.test(String(playlistId || ''))) {
      throw new Error('Refusing to delete non-library playlist ID');
    }
    await this.apiRequest('DELETE', `/v1/me/library/playlists/${playlistId}`, { ok404: true });
  }

  async findPlaylistByMarker(name, marker) {
    const playlists = await this.listLibraryPlaylists();
    for (const pl of playlists) {
      const desc = pl?.attributes?.description?.standard || '';
      if (desc.includes(marker) || pl?.attributes?.name === name) {
        return { id: pl.id, name: pl.attributes?.name || name };
      }
    }
    return null;
  }

  async createPlaylist(name, description) {
    const data = await this.apiRequest('POST', '/v1/me/library/playlists', {
      body: { attributes: { name, description } },
    });
    const pl = data?.data?.[0];
    if (!pl?.id) throw new Error('Apple Music did not return a playlist ID');
    return { id: pl.id, name: pl.attributes?.name || name };
  }

  async getPlaylistTrackIds(playlistId) {
    const ids = new Set();
    let next = `/v1/me/library/playlists/${playlistId}/tracks?include=catalog&limit=100`;
    for (let page = 0; page < 30 && next; page++) {
      const data = await this.apiRequest('GET', next, { ok404: true });
      if (!data) break;
      for (const item of data.data || []) {
        const catalogId =
          item?.attributes?.playParams?.catalogId ||
          item?.relationships?.catalog?.data?.[0]?.id ||
          (/^\d+$/.test(String(item?.id || '')) ? item.id : null);
        // Safely skip delisted/grayed-out Apple Music library tracks (i.xxxx with no catalogId)
        if (catalogId && /^\d+$/.test(String(catalogId))) {
          ids.add(String(catalogId));
        }
      }
      next = data.next || null;
    }
    return ids;
  }

  async listSimplePlaylists() {
    const raw = await this.listLibraryPlaylists();
    return raw
      .filter((p) => /^p\.[\w.-]+$/.test(String(p?.id || '')))
      .map((p) => ({
        id: String(p.id),
        name: String(p?.attributes?.name || p.id),
        canEdit: p?.attributes?.canEdit !== false,
      }));
  }

  async addTracksToPlaylist(playlistId, songIds) {
    for (let i = 0; i < songIds.length; i += 100) {
      const batch = songIds.slice(i, i + 100).map((id) => ({ id: String(id), type: 'songs' }));
      await this.apiRequest('POST', `/v1/me/library/playlists/${playlistId}/tracks`, {
        body: { data: batch },
      });
    }
  }
}
