const $ = (id) => document.getElementById(id);
let csrfToken = '';
let qrTimer = null;
let screenTimer = null;
let currentRetention = 'archive_daily';
let playlistsLoaded = false;

const RETENTION_LABELS = {
  archive_daily: '合并归档',
  keep_7_days: '保留 7 天',
  keep_today: '仅保留当天',
  keep_all: '全部保留',
};

const REASON_LABELS = {
  scheduled: '每日定时',
  'startup-catchup': '开机补跑',
  manual: '手动触发',
};

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      ...(opts.method === 'POST' ? { 'Content-Type': 'application/json', 'X-Local-Token': csrfToken } : {}),
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatDateTime(iso) {
  if (!iso) return '已暂停';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

function pad2(n) {
  return String(Number(n) || 0).padStart(2, '0');
}

function selectRetentionUI(mode) {
  currentRetention = mode;
  document.querySelectorAll('#retentionGrid .retention-card').forEach((btn) => {
    const active = btn.dataset.retention === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
}

function switchTab(tab) {
  const isTransfer = tab === 'transfer';
  $('tabDaily').hidden = isTransfer;
  $('tabTransfer').hidden = !isTransfer;
  $('tabDailyBtn').classList.toggle('active', !isTransfer);
  $('tabDailyBtn').setAttribute('aria-selected', String(!isTransfer));
  $('tabTransferBtn').classList.toggle('active', isTransfer);
  $('tabTransferBtn').setAttribute('aria-selected', String(isTransfer));
  if (isTransfer && !playlistsLoaded) {
    void loadPlaylists();
  }
}

function renderUnmatched(listEl, songs, targetPlaylistId = '') {
  listEl.replaceChildren();
  for (const song of songs || []) {
    const li = document.createElement('li');
    const isUnavail = Boolean(song.audit?.regionUnavailable);
    const pillClass = isUnavail ? 'pill pill-warn' : 'pill';
    const tagText = isUnavail ? '当前地区无版权' : '未自动匹配';
    const head = document.createElement('div');
    head.className = 'unmatched-head';
    head.innerHTML = `<div><strong>${escapeHtml(song.title)}</strong><span class="muted"> · ${escapeHtml(song.artist)}</span></div><span class="${pillClass}">${tagText}</span>`;
    li.append(head);

    const cands = song.audit?.candidates || [];
    if (cands.length) {
      const box = document.createElement('div');
      box.className = 'cand-list';
      for (const c of cands) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm';
        btn.textContent = `选用并补录：${c.name} — ${c.artist}`;
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const r = await api('/api/manual-match', {
              method: 'POST',
              body: JSON.stringify({
                songId: song.id,
                appleId: c.id,
                name: c.name,
                artist: c.artist,
                playlistId: targetPlaylistId || '',
              }),
            });
            btn.textContent = r.backfilled ? '已保存并补录进歌单' : '已保存映射';
            btn.classList.add('btn-good');
          } catch (err) {
            btn.disabled = false;
            btn.textContent = `失败：${err.message}`;
          }
        };
        box.append(btn);
      }
      li.append(box);
    }
    listEl.append(li);
  }
}

function renderTransfer(tr) {
  if (!tr) return;
  const running = Boolean(tr.running);
  $('startTransferBtn').disabled = running;
  $('startTransferBtn').textContent = running ? '导入进行中…' : '开始导入歌单';
  $('cancelTransferBtn').hidden = !running;

  const p = tr.progress;
  const pBox = $('transferProgressBox');
  if (running && p) {
    pBox.hidden = false;
    const pct = p.total > 0 ? Math.min(100, Math.round((p.current * 100) / p.total)) : 0;
    $('transferProgressMsg').textContent = p.message || '正在处理…';
    $('transferProgressPct').textContent = p.total > 0 ? `${p.current} / ${p.total} (${pct}%)` : '读取中';
    $('transferProgressFill').style.width = `${pct}%`;
  } else {
    pBox.hidden = true;
  }

  const last = tr.lastTransfer;
  const link = $('transferPlaylistLink');
  if (!last) {
    $('transferResultMsg').textContent = '还没有歌单迁移记录。选择歌单或粘贴链接后点击「开始导入歌单」。';
    link.hidden = true;
    $('transferUnmatchedList').replaceChildren();
  } else if (last.error) {
    $('transferResultMsg').textContent = `导入未完成：${last.error}`;
    link.hidden = true;
    $('transferUnmatchedList').replaceChildren();
  } else {
    const rate = last.total ? Math.round((last.matched * 100) / last.total) : 0;
    const statusText = last.status === 'cancelled' ? '已中止（已匹配曲目已缓存，下次可续传）' : `命中 ${last.matched} / ${last.total} 首（${rate}%），新写入 ${last.added} 首`;
    $('transferResultMsg').textContent = `《${last.sourceName}》：${statusText}`;
    if (last.playlist?.id) {
      link.href = `https://music.apple.com/library/playlist/${encodeURIComponent(last.playlist.id)}`;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
    const ul = $('transferUnmatchedList');
    renderUnmatched(ul, last.unmatched || [], last.playlist?.id || '');
    if (!(last.unmatched || []).length && last.status !== 'cancelled') {
      const empty = document.createElement('li');
      empty.className = 'empty-item';
      empty.textContent = '该歌单全部曲目已匹配完成，无待处理歌曲。';
      ul.append(empty);
    }
  }

  const tbody = $('transferHistoryTable');
  tbody.replaceChildren();
  const history = tr.history || [];
  if (!history.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">暂无迁移记录</td></tr>';
  } else {
    for (const h of history.slice(0, 8)) {
      const row = document.createElement('tr');
      const ok = h.status === 'completed' || h.status === 'partial_success';
      const label = h.status === 'completed' ? '全部命中' : h.status === 'partial_success' ? '已导入' : h.status === 'cancelled' ? '已中止' : '失败';
      row.innerHTML = `
        <td class="title-cell">${escapeHtml(h.sourceName)}</td>
        <td class="mono">${h.matched} / ${h.total}</td>
        <td class="mono">+${h.added ?? 0}</td>
        <td><span class="pill ${ok ? 'pill-good' : 'pill-warn'}">${label}</span></td>
      `;
      tbody.append(row);
    }
  }
}

function renderState(state) {
  if (state.csrfToken) csrfToken = state.csrfToken;
  const cfg = state.config || {};
  const apple = cfg.apple || {};
  const sched = cfg.schedule || {};

  $('demoBadge').hidden = !cfg.demoMode;
  $('neteaseStat').textContent = cfg.neteaseLoggedIn ? (cfg.neteaseNickname || '已连接') : '未连接';
  $('neteaseSub').textContent = cfg.neteaseLoggedIn ? '凭证有效 · 自动获取日推与歌单' : '点击下方扫码登录';

  const sf = (apple.storefront || '').toUpperCase();
  $('appleStat').textContent = apple.authorized ? `已连接${sf ? ' · ' + sf : ''}` : '未连接';
  $('appleSub').textContent = apple.authorized
    ? (sf === 'CN' ? '国区直连模式' : '已启用跨区 ISRC 枢纽')
    : '等待连接 Apple Music';

  if (state.summary?.total) {
    const rate = Math.round((state.summary.matched * 100) / state.summary.total);
    $('summaryStat').textContent = `${state.summary.matched} / ${state.summary.total}`;
    $('summarySub').textContent = `命中率 ${rate}% · 待处理 ${state.summary.failed} 首`;
  } else {
    $('summaryStat').textContent = '-';
    $('summarySub').textContent = '等待首次同步';
  }

  $('nextRunStat').textContent = sched.enabled ? formatDateTime(state.nextRunAt) : '已暂停';
  $('nextRunSub').textContent = sched.enabled
    ? `每日 ${pad2(sched.hour)}:${pad2(sched.minute)} · ${RETENTION_LABELS[sched.retentionMode] || '合并归档'}`
    : '开启后自动按时导入';

  $('syncBtn').disabled = Boolean(state.running);
  $('syncBtn').textContent = state.running ? '同步中…' : '立即同步今日推荐';

  $('scheduleEnabledSelect').value = sched.enabled === false ? 'off' : 'on';
  $('scheduleTimeInput').value = `${pad2(sched.hour ?? 6)}:${pad2(sched.minute ?? 30)}`;
  $('catchUpSelect').value = sched.catchUpOnStart === false ? 'off' : 'on';
  selectRetentionUI(sched.retentionMode || 'archive_daily');

  const m = cfg.matching || {};
  $('modeSelect').value = m.mode === 'high_recall' ? 'high_recall' : 'balanced';
  $('explicitSelect').value = m.explicitPreference === 'clean' ? 'clean' : 'explicit';
  $('crossSelect').value = m.crossStorefront === false ? 'off' : 'on';
  if (sf) {
    $('storefrontNote').textContent = `当前 Apple Music 地区：${sf} · 修改策略即时生效，无需重启`;
  }

  const run = state.lastRun;
  const ret = run?.retention;
  const retText = ret?.archivePlaylist?.trackCount
    ? ` · 历史归档共 ${ret.archivePlaylist.trackCount} 首`
    : ret?.deletedCount
      ? ` · 已清理 ${ret.deletedCount} 张旧歌单`
      : '';

  $('statusMsg').textContent = state.running
    ? (state.progress || '正在同步中…')
    : !run
      ? '尚未执行同步，点击右上角「立即同步今日推荐」或等待定时任务触发。'
      : run.error
        ? `同步未完成：${run.error}`
        : `${run.date} 已导入 ${state.summary?.matched || 0} / ${state.summary?.total || 0} 首${retText}`;

  const plLink = $('playlistLink');
  if (run?.playlist?.id) {
    plLink.href = `https://music.apple.com/library/playlist/${encodeURIComponent(run.playlist.id)}`;
    plLink.hidden = false;
  } else {
    plLink.hidden = true;
  }

  const archLink = $('archiveLink');
  if (ret?.archivePlaylist?.id) {
    archLink.href = `https://music.apple.com/library/playlist/${encodeURIComponent(ret.archivePlaylist.id)}`;
    archLink.textContent = `历史归档 · ${ret.archivePlaylist.trackCount || 0} 首`;
    archLink.hidden = false;
  } else {
    archLink.hidden = true;
  }

  const list = $('unmatchedList');
  renderUnmatched(list, run?.failed || [], run?.playlist?.id || '');
  if (!(run?.failed || []).length && run && !run.error) {
    const empty = document.createElement('li');
    empty.className = 'empty-item';
    empty.textContent = '今日推荐全部命中，无待处理歌曲。';
    list.append(empty);
  }

  const tbody = $('historyTable');
  tbody.replaceChildren();
  const history = state.history || [];
  if (!history.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无运行记录</td></tr>';
  } else {
    for (const h of history.slice(0, 7)) {
      const tr = document.createElement('tr');
      const ok = h.status === 'success' || h.status === 'partial_success';
      const statusLabel = h.status === 'success' ? '全部命中' : h.status === 'partial_success' ? '已导入' : '失败';
      const reasonLabel = REASON_LABELS[h.reason] || (String(h.reason || '').startsWith('retry') ? '自动重试' : h.reason || '-');
      tr.innerHTML = `
        <td class="mono">${escapeHtml(h.date)}</td>
        <td>${escapeHtml(reasonLabel)}</td>
        <td class="mono">${h.matched} / ${h.total}</td>
        <td>${escapeHtml(RETENTION_LABELS[h.retentionMode] || '-')}</td>
        <td><span class="pill ${ok ? 'pill-good' : 'pill-warn'}">${statusLabel}</span></td>
      `;
      tbody.append(tr);
    }
  }

  if (state.transfer) renderTransfer(state.transfer);

  $('applePanel').hidden = !apple.loginActive;
  if (apple.loginActive) startScreen();
  else stopScreen();
}

async function loadPlaylists() {
  playlistsLoaded = true;
  const [neRes, apRes] = await Promise.allSettled([api('/api/netease/playlists'), api('/api/apple/playlists')]);

  const neSel = $('neteasePlaylistSelect');
  neSel.replaceChildren();
  neSel.append(new Option('请选择我的网易云歌单（或在右侧粘贴链接）', ''));
  if (neRes.status === 'fulfilled') {
    for (const pl of neRes.value.playlists || []) {
      neSel.append(new Option(`${pl.name}（${pl.trackCount} 首）`, pl.id));
    }
  }

  const apSel = $('applePlaylistSelect');
  apSel.replaceChildren();
  apSel.append(new Option('请选择目标 Apple Music 歌单', ''));
  if (apRes.status === 'fulfilled') {
    for (const pl of apRes.value.playlists || []) {
      if (pl.canEdit !== false) apSel.append(new Option(pl.name, pl.id));
    }
  }
}

async function loadStatus() {
  renderState(await api('/api/status'));
}

async function saveSchedule(overrideRetention) {
  const [hh, mm] = ($('scheduleTimeInput').value || '06:30').split(':').map(Number);
  const payload = {
    enabled: $('scheduleEnabledSelect').value === 'on',
    hour: Number.isFinite(hh) ? hh : 6,
    minute: Number.isFinite(mm) ? mm : 30,
    catchUpOnStart: $('catchUpSelect').value === 'on',
    retentionMode: overrideRetention || currentRetention,
  };
  const res = await api('/api/schedule-config', { method: 'POST', body: JSON.stringify(payload) });
  selectRetentionUI(res.schedule.retentionMode);
  $('nextRunStat').textContent = res.schedule.enabled ? formatDateTime(res.nextRunAt) : '已暂停';
  $('nextRunSub').textContent = res.schedule.enabled
    ? `每日 ${pad2(res.schedule.hour)}:${pad2(res.schedule.minute)} · ${RETENTION_LABELS[res.schedule.retentionMode]}`
    : '开启后自动按时导入';
  $('scheduleSaved').hidden = false;
  setTimeout(() => { $('scheduleSaved').hidden = true; }, 2200);
}

async function saveStrategy() {
  await api('/api/matching-config', {
    method: 'POST',
    body: JSON.stringify({
      mode: $('modeSelect').value,
      explicitPreference: $('explicitSelect').value,
      crossStorefront: $('crossSelect').value === 'on',
    }),
  });
  $('strategySaved').hidden = false;
  setTimeout(() => { $('strategySaved').hidden = true; }, 2200);
}

// Tab switching
document.querySelectorAll('.tab-btn').forEach((btn) =>
  btn.addEventListener('click', () => switchTab(btn.dataset.tab)),
);

// Target mode toggle (create vs append)
$('targetModeSelect').addEventListener('change', () => {
  const append = $('targetModeSelect').value === 'append';
  $('targetNameField').hidden = append;
  $('targetPlaylistField').hidden = !append;
});

$('reloadPlaylistsBtn').addEventListener('click', () => void loadPlaylists());

$('startTransferBtn').addEventListener('click', async () => {
  const sourceInput = $('neteaseUrlInput').value.trim() || $('neteasePlaylistSelect').value;
  if (!sourceInput) {
    $('transferHint').textContent = '请先选择一个网易云歌单，或粘贴有效的网易云歌单链接 / ID';
    return;
  }
  const targetMode = $('targetModeSelect').value;
  const targetName = $('targetNameInput').value.trim();
  const targetPlaylistId = $('applePlaylistSelect').value;
  if (targetMode === 'append' && !targetPlaylistId) {
    $('transferHint').textContent = '请选择要追加的目标 Apple Music 歌单';
    return;
  }
  try {
    await api('/api/transfer/start', {
      method: 'POST',
      body: JSON.stringify({ sourceInput, targetMode, targetName, targetPlaylistId }),
    });
    $('transferHint').textContent = '已提交迁移任务，正在执行…';
    renderTransfer(await api('/api/transfer/status'));
  } catch (err) {
    $('transferHint').textContent = err.message;
  }
});

$('cancelTransferBtn').addEventListener('click', async () => {
  await api('/api/transfer/cancel', { method: 'POST', body: '{}' });
  $('transferHint').textContent = '正在停止当前迁移任务…';
});

['scheduleEnabledSelect', 'scheduleTimeInput', 'catchUpSelect'].forEach((id) =>
  $(id).addEventListener('change', () => void saveSchedule()),
);
document.querySelectorAll('#retentionGrid .retention-card').forEach((btn) =>
  btn.addEventListener('click', () => void saveSchedule(btn.dataset.retention)),
);
['modeSelect', 'explicitSelect', 'crossSelect'].forEach((id) =>
  $(id).addEventListener('change', () => void saveStrategy()),
);

$('refreshBtn').addEventListener('click', () => {
  void loadStatus();
  if (!$('tabTransfer').hidden) void loadPlaylists();
});
$('syncBtn').addEventListener('click', async () => {
  await api('/api/sync', { method: 'POST', body: '{}' });
  await loadStatus();
});

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('themeBtn').textContent = theme === 'dark' ? '浅色模式' : '深色模式';
}
applyTheme(localStorage.getItem('nas_theme') || 'light');
$('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('nas_theme', next);
  applyTheme(next);
});

$('neteaseQrBtn').addEventListener('click', async () => {
  const qr = await api('/api/netease/qr/start', { method: 'POST', body: '{}' });
  $('qrImg').src = qr.qrimg;
  $('qrBox').hidden = false;
  $('qrMsg').textContent = '请用网易云音乐 App 扫码确认登录';
  clearInterval(qrTimer);
  qrTimer = setInterval(async () => {
    const r = await api('/api/netease/qr/check', { method: 'POST', body: JSON.stringify({ key: qr.key }) });
    if (r.code === 803) {
      clearInterval(qrTimer);
      $('qrMsg').textContent = '登录成功';
      playlistsLoaded = false;
      await loadStatus();
    } else if (r.code === 800) {
      clearInterval(qrTimer);
      $('qrMsg').textContent = '二维码已过期，请重新点击扫码登录';
    }
  }, 2500);
});

function startScreen() {
  if (screenTimer) return;
  const tick = () => { $('appleScreen').src = `/api/apple/screen?t=${Date.now()}`; };
  tick();
  screenTimer = setInterval(tick, 1800);
}
function stopScreen() {
  if (screenTimer) clearInterval(screenTimer);
  screenTimer = null;
}

$('appleLoginBtn').addEventListener('click', async () => { await api('/api/apple/login', { method: 'POST', body: '{}' }); await loadStatus(); });
$('appleFinishBtn').addEventListener('click', async () => { await api('/api/apple/finish', { method: 'POST', body: '{}' }); playlistsLoaded = false; await loadStatus(); });
$('appleCloseBtn').addEventListener('click', async () => { await api('/api/apple/close', { method: 'POST', body: '{}' }); await loadStatus(); });
$('remoteStage').addEventListener('click', (e) => {
  const r = $('appleScreen').getBoundingClientRect();
  void api('/api/apple/input', { method: 'POST', body: JSON.stringify({ type: 'click', x: (e.clientX - r.left) * 1100 / r.width, y: (e.clientY - r.top) * 760 / r.height }) });
});
$('remoteSendBtn').addEventListener('click', () => {
  const v = $('remoteInput').value;
  if (v) void api('/api/apple/input', { method: 'POST', body: JSON.stringify({ type: 'text', text: v }) });
  $('remoteInput').value = '';
});

const es = new EventSource('/api/events');
es.addEventListener('state', (e) => renderState(JSON.parse(e.data)));
es.addEventListener('progress', (e) => { $('statusMsg').textContent = JSON.parse(e.data).message; });
es.addEventListener('transfer', (e) => renderTransfer(JSON.parse(e.data)));

void loadStatus();
