/**
 * @fileoverview Frontend logic for `live-progress` control panel sidecar.
 */
(function () {
  const params = new URLSearchParams(window.location.search);
  const state = {
    conversationId: window.sidecar?.conversationId || params.get('conversationId') || '',
    hostConversationId: window.sidecar?.conversationId || '',
    etag: '',
    conversations: [],
    data: null,
    toastTimer: null,
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    effectiveBadge: $('effective-badge'),
    sessionPicker: $('session-picker'),
    sessionTitleHint: $('session-title-hint'),
    sessionModes: $('session-modes'),
    globalModes: $('global-modes'),
    thresholdValue: $('threshold-value'),
    thresholdSlider: $('threshold-slider'),
    statTurns: $('stat-turns'),
    statBatches: $('stat-batches'),
    statInterleaved: $('stat-interleaved'),
    statStreak: $('stat-streak'),
    toast: $('toast'),
  };

  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncScheme();
  new MutationObserver(syncScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  function secureFetch(url, options) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(url, options);
    }
    const token = params.get('token');
    const headers = new Headers(options?.headers || {});
    headers.set('Content-Type', 'application/json');
    if (token) headers.set('X-Sidecar-Token', token);
    return fetch(url, { ...options, headers });
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2400);
  }

  const MODE_BADGE = {
    standard: '🟢 标准播报已开启',
    detailed: '🔵 高频详细播报中',
    off: '⚪ 已关闭（静默折叠）',
  };

  function renderSessionPicker() {
    const picker = els.sessionPicker;
    picker.textContent = '';

    const list = [...(state.conversations || [])];
    if (state.conversationId && !list.some((c) => c.conversationId === state.conversationId)) {
      list.unshift({
        conversationId: state.conversationId,
        title: state.data?.title || state.conversationId.slice(0, 8),
      });
    }

    if (list.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无会话';
      picker.appendChild(opt);
      return;
    }

    for (const item of list) {
      const opt = document.createElement('option');
      opt.value = item.conversationId;
      const star = item.conversationId === state.hostConversationId ? '★ ' : '';
      opt.textContent = `${star}${item.title || item.conversationId.slice(0, 8)}`;
      if (item.conversationId === state.conversationId) {
        opt.selected = true;
      }
      picker.appendChild(opt);
    }
  }

  function renderState(data) {
    state.data = data;
    if (data?.hostConversationId) state.hostConversationId = data.hostConversationId;
    if (data?.conversationId && data.conversationId !== state.conversationId) {
      state.conversationId = data.conversationId;
    }
    renderSessionPicker();

    const st = data?.status || {};
    const effectiveMode = st.effectiveMode || 'standard';
    els.effectiveBadge.className = `status-badge ${effectiveMode}`;
    els.effectiveBadge.textContent = MODE_BADGE[effectiveMode] || effectiveMode;

    els.sessionTitleHint.textContent = data?.title || '未选中会话';

    for (const btn of els.sessionModes.querySelectorAll('[data-session-mode]')) {
      const isSelected = btn.getAttribute('data-session-mode') === (st.sessionOverride || 'inherit');
      btn.classList.toggle('active', isSelected);
      btn.disabled = !state.conversationId;
    }

    for (const btn of els.globalModes.querySelectorAll('[data-global-mode]')) {
      const isSelected = btn.getAttribute('data-global-mode') === (st.globalMode || 'standard');
      btn.classList.toggle('active', isSelected);
    }

    const th = st.silentThreshold || 5;
    els.thresholdSlider.value = String(th);
    els.thresholdValue.textContent = `${th} 步`;

    const tel = data?.telemetry || {};
    els.statTurns.textContent = String(tel.totalTurns || 0);
    els.statBatches.textContent = String(tel.totalToolBatches || 0);
    els.statInterleaved.textContent = String(tel.interleavedUpdates || 0);
    els.statStreak.textContent = String(tel.currentSilentStreak || 0);
  }

  async function fetchConversations() {
    try {
      const res = await secureFetch('/api/conversations?limit=30', { method: 'GET' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.conversations)) {
        state.conversations = data.conversations;
        renderSessionPicker();
      }
    } catch {
      // Retry on next interval.
    }
  }

  async function pollState(force = false) {
    try {
      const qs = new URLSearchParams();
      if (state.conversationId) qs.set('conversationId', state.conversationId);
      if (!force && state.etag) qs.set('etag', state.etag);
      const res = await secureFetch(`/api/state?${qs.toString()}`, { method: 'GET' });
      if (!res.ok) return;
      const payload = await res.json();
      if (payload.unchanged) return;
      if (payload.etag) state.etag = payload.etag;
      renderState(payload);
    } catch {
      // Quietly retry on next poll tick.
    }
  }

  async function saveConfig(patch, toastText) {
    try {
      const res = await secureFetch('/api/config', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: state.conversationId,
          ...patch,
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        throw new Error(payload?.error || `保存失败 (${res.status})`);
      }
      if (payload.etag) state.etag = payload.etag;
      renderState({
        ...state.data,
        conversationId: payload.conversationId,
        status: payload.status,
        telemetry: payload.telemetry,
      });
      if (toastText) showToast(toastText);
    } catch (err) {
      showToast(`切换失败：${err?.message || String(err)}`);
    }
  }

  els.sessionPicker.addEventListener('change', () => {
    const nextId = els.sessionPicker.value;
    if (!nextId) return;
    state.conversationId = nextId;
    state.etag = '';
    pollState(true);
  });

  els.sessionModes.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-session-mode]');
    if (!btn || !state.conversationId) return;
    const mode = btn.getAttribute('data-session-mode');
    saveConfig({ sessionMode: mode }, `已更新当前会话为：${btn.querySelector('.mode-name')?.textContent || mode}`);
  });

  els.globalModes.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-global-mode]');
    if (!btn) return;
    const mode = btn.getAttribute('data-global-mode');
    saveConfig({ globalMode: mode }, `已更新全局默认：${btn.querySelector('.mode-name')?.textContent || mode}`);
  });

  els.thresholdSlider.addEventListener('input', () => {
    els.thresholdValue.textContent = `${els.thresholdSlider.value} 步`;
  });
  els.thresholdSlider.addEventListener('change', () => {
    const val = Number(els.thresholdSlider.value) || 5;
    saveConfig({ silentThreshold: val }, `防黑盒提醒阈值已设为连续 ${val} 步静默`);
  });

  fetchConversations();
  pollState(true);
  setInterval(() => pollState(false), 2500);
  setInterval(fetchConversations, 15000);
})();
