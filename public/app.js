const $ = (id) => document.getElementById(id);
let csrfToken = '';
let qrTimer = null;
let screenTimer = null;
let currentRetention = 'archive_daily';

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

function renderState(state) {
  if (state.csrfToken) csrfToken = state.csrfToken;
  const cfg = state.config || {};
  const apple = cfg.apple || {};
  const sched = cfg.schedule || {};

  $('demoBadge').hidden = !cfg.demoMode;
  $('neteaseStat').textContent = cfg.neteaseLoggedIn ? (cfg.neteaseNickname || '已连接') : '未连接';
  $('neteaseSub').textContent = cfg.neteaseLoggedIn ? '凭证有效 · 自动获取每日推荐' : '点击下方扫码登录';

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
  $('syncBtn').textContent = state.running ? '同步中…' : '立即同步';

  // Schedule controls
  $('scheduleEnabledSelect').value = sched.enabled === false ? 'off' : 'on';
  $('scheduleTimeInput').value = `${pad2(sched.hour ?? 6)}:${pad2(sched.minute ?? 30)}`;
  $('catchUpSelect').value = sched.catchUpOnStart === false ? 'off' : 'on';
  selectRetentionUI(sched.retentionMode || 'archive_daily');

  // Strategy controls
  const m = cfg.matching || {};
  $('modeSelect').value = m.mode === 'high_recall' ? 'high_recall' : 'balanced';
  $('explicitSelect').value = m.explicitPreference === 'clean' ? 'clean' : 'explicit';
  $('crossSelect').value = m.crossStorefront === false ? 'off' : 'on';
  if (sf) {
    $('storefrontNote').textContent = `当前 Apple Music 地区：${sf} · 修改策略即时生效，无需重启`;
  }

  // Sync result summary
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
      ? '尚未执行同步，点击右上角「立即同步」或等待定时任务触发。'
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

  // Unmatched list with region-unavailable badge and Top-3 quick confirm
  const list = $('unmatchedList');
  list.replaceChildren();
  const failedSongs = run?.failed || [];
  if (!failedSongs.length && run && !run.error) {
    const empty = document.createElement('li');
    empty.className = 'empty-item';
    empty.textContent = '今日推荐全部命中，无待处理歌曲。';
    list.append(empty);
  }
  for (const song of failedSongs) {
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
        btn.textContent = `选用：${c.name} — ${c.artist}`;
        btn.onclick = async () => {
          btn.disabled = true;
          await api('/api/manual-match', {
            method: 'POST',
            body: JSON.stringify({ songId: song.id, appleId: c.id, name: c.name, artist: c.artist }),
          });
          btn.textContent = '已保存映射';
          btn.classList.add('btn-good');
        };
        box.append(btn);
      }
      li.append(box);
    }
    list.append(li);
  }

  // History table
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

  $('applePanel').hidden = !apple.loginActive;
  if (apple.loginActive) startScreen();
  else stopScreen();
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

['scheduleEnabledSelect', 'scheduleTimeInput', 'catchUpSelect'].forEach((id) =>
  $(id).addEventListener('change', () => void saveSchedule()),
);
document.querySelectorAll('#retentionGrid .retention-card').forEach((btn) =>
  btn.addEventListener('click', () => void saveSchedule(btn.dataset.retention)),
);
['modeSelect', 'explicitSelect', 'crossSelect'].forEach((id) =>
  $(id).addEventListener('change', () => void saveStrategy()),
);

$('refreshBtn').addEventListener('click', () => void loadStatus());
$('syncBtn').addEventListener('click', async () => {
  await api('/api/sync', { method: 'POST', body: '{}' });
  await loadStatus();
});

// Theme toggle (light / dark)
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('themeBtn').textContent = theme === 'dark' ? '浅色模式' : '深色模式';
}
const savedTheme = localStorage.getItem('nas_theme') || 'light';
applyTheme(savedTheme);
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
$('appleFinishBtn').addEventListener('click', async () => { await api('/api/apple/finish', { method: 'POST', body: '{}' }); await loadStatus(); });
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

void loadStatus();
