/**
 * @fileoverview Frontend logic for `Codex Studio` & `Live Progress` panel (v2.0.0).
 */
(function () {
  const params = new URLSearchParams(window.location.search);
  const state = {
    conversationId: window.sidecar?.conversationId || params.get('conversationId') || '',
    hostConversationId: window.sidecar?.conversationId || '',
    isSidebarView: params.get('view') === 'sidebar',
    etag: '',
    conversations: [],
    payload: null,
    composerMode: 'reply', // 'reply' | 'new'
    stickToBottom: true,
    stepsCollapsed: false,
    manualTheme: null,
    sending: false,
    toastTimer: null,
    collapsedCards: new Set(),
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    shell: $('shell'),
    taskRail: $('task-rail'),
    railList: $('rail-list'),
    railNewBtn: $('rail-new-btn'),
    runDot: $('run-dot'),
    sessionPicker: $('session-picker'),
    focusPill: $('focus-pill'),
    themeBtn: $('theme-btn'),
    drawerToggleBtn: $('drawer-toggle-btn'),
    modePillLabel: $('mode-pill-label'),
    settingsDrawer: $('settings-drawer'),
    drawerSessionName: $('drawer-session-name'),
    sessionModes: $('session-modes'),
    globalModes: $('global-modes'),
    thresholdValue: $('threshold-value'),
    thresholdSlider: $('threshold-slider'),
    statTurns: $('stat-turns'),
    statBatches: $('stat-batches'),
    statInterleaved: $('stat-interleaved'),
    statStreak: $('stat-streak'),
    toast: $('toast'),
    stepsStrip: $('steps-strip'),
    stepsToggle: $('steps-toggle'),
    stepsCountLabel: $('steps-count-label'),
    stepsCollapseArrow: $('steps-collapse-arrow'),
    stepsList: $('steps-list'),
    streamContainer: $('stream-container'),
    jumpLiveBtn: $('jump-live-btn'),
    targetToggleBtn: $('target-toggle-btn'),
    targetChipText: $('target-chip-text'),
    promptInput: $('prompt-input'),
    sendBtn: $('send-btn'),
    sbModel: $('sb-model'),
    sbCtx: $('sb-ctx'),
    sbTtl: $('sb-ttl'),
    sbTools: $('sb-tools'),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toFileUri(filePath) {
    const clean = String(filePath || '').replace(/\\/g, '/');
    if (!clean) return '';
    if (clean.startsWith('file://')) return clean;
    if (/^[a-zA-Z]:\//.test(clean)) return `file:///${clean}`;
    return `file://${clean.startsWith('/') ? '' : '/'}${clean}`;
  }

  function formatCompactNumber(num) {
    const n = Number(num || 0);
    if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }

  function formatInlineMarkdown(escapedLine) {
    return escapedLine
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|file:\/\/[^\s)]+)\)/g, (_m, label, url) => {
        return `<a href="${url}" data-ext-url="${url}">${label}</a>`;
      });
  }

  function renderSafeMarkdown(rawText) {
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inFence = false;
    let fenceBuf = [];
    let listBuf = [];

    const flushList = () => {
      if (listBuf.length > 0) {
        out.push(`<ul>${listBuf.join('')}</ul>`);
        listBuf = [];
      }
    };

    for (const rawLine of lines) {
      if (/^```/.test(rawLine.trim())) {
        flushList();
        if (!inFence) {
          inFence = true;
          fenceBuf = [];
        } else {
          out.push(`<pre><code>${escapeHtml(fenceBuf.join('\n'))}</code></pre>`);
          inFence = false;
          fenceBuf = [];
        }
        continue;
      }

      if (inFence) {
        fenceBuf.push(rawLine);
        continue;
      }

      const trimmed = rawLine.trim();
      if (!trimmed) {
        flushList();
        continue;
      }

      const listMatch = /^[-*]\s+(.+)$/.exec(trimmed);
      if (listMatch) {
        listBuf.push(`<li>${formatInlineMarkdown(escapeHtml(listMatch[1]))}</li>`);
        continue;
      }

      flushList();
      const headingMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        out.push(`<p><strong>${formatInlineMarkdown(escapeHtml(headingMatch[1]))}</strong></p>`);
      } else {
        out.push(`<p>${formatInlineMarkdown(escapeHtml(rawLine))}</p>`);
      }
    }

    flushList();
    if (inFence && fenceBuf.length > 0) {
      out.push(`<pre><code>${escapeHtml(fenceBuf.join('\n'))}</code></pre>`);
    }
    return out.join('');
  }

  function syncScheme() {
    if (state.manualTheme) {
      document.documentElement.dataset.theme = state.manualTheme;
      return;
    }
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #0c0d10)';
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

  function updateResponsiveRail() {
    const showRail = state.isSidebarView || window.innerWidth >= 760;
    els.shell.classList.toggle('with-rail', showRail);
  }
  updateResponsiveRail();
  window.addEventListener('resize', updateResponsiveRail);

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
    state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2600);
  }

  const MODE_LABEL = {
    standard: '标准播报',
    detailed: '高频详细',
    off: '静默折叠',
  };

  function renderSessionLists() {
    const picker = els.sessionPicker;
    picker.textContent = '';

    const list = [...(state.conversations || [])];
    if (state.conversationId && !list.some((c) => c.conversationId === state.conversationId)) {
      list.unshift({
        conversationId: state.conversationId,
        title: state.payload?.title || state.conversationId.slice(0, 8),
        notFullyIdle: Boolean(state.payload?.stream?.isTurnRunning),
        stepCount: 0,
      });
    }

    if (list.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无会话';
      picker.appendChild(opt);
    } else {
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.conversationId;
        const star = item.conversationId === state.hostConversationId ? '★ ' : '';
        const dot = item.notFullyIdle ? '● ' : '';
        opt.textContent = `${star}${dot}${item.title || item.conversationId.slice(0, 8)}`;
        if (item.conversationId === state.conversationId) {
          opt.selected = true;
        }
        picker.appendChild(opt);
      }
    }

    // Populate Left Task Rail
    const rail = els.railList;
    rail.textContent = '';
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rail-empty';
      empty.textContent = '暂无历史任务';
      rail.appendChild(empty);
      return;
    }

    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `rail-item${item.conversationId === state.conversationId ? ' active' : ''}`;
      btn.dataset.convId = item.conversationId;

      const dot = document.createElement('span');
      dot.className = `run-dot ${item.notFullyIdle ? 'running' : 'idle'}`;
      btn.appendChild(dot);

      const title = document.createElement('span');
      title.className = 'rail-item-title';
      title.textContent = item.title || item.conversationId.slice(0, 8);
      btn.appendChild(title);

      if (item.stepCount > 0) {
        const badge = document.createElement('span');
        badge.className = 'rail-item-badge';
        badge.textContent = String(item.stepCount);
        btn.appendChild(badge);
      }

      rail.appendChild(btn);
    }
  }

  function renderStepsStrip(steps) {
    if (!Array.isArray(steps) || steps.length === 0) {
      els.stepsStrip.classList.add('hidden');
      return;
    }
    els.stepsStrip.classList.remove('hidden');
    els.stepsStrip.classList.toggle('collapsed', state.stepsCollapsed);
    const doneCount = steps.filter((s) => s.status === 'done').length;
    els.stepsCountLabel.textContent = `${doneCount}/${steps.length} 步骤`;
    els.stepsCollapseArrow.textContent = state.stepsCollapsed ? '▸' : '▾';

    els.stepsList.textContent = '';
    for (const st of steps) {
      const chip = document.createElement('span');
      chip.className = `step-chip ${st.status || 'pending'}`;
      const glyph = st.status === 'done' ? '✓' : st.status === 'in_progress' ? '●' : st.status === 'failed' ? '✕' : '○';
      chip.textContent = `${glyph} ${st.title}`;
      els.stepsList.appendChild(chip);
    }
  }

  function createCmdCard(item) {
    const cardId = `cmd-${item.stepIndex}-${item.commandLine.slice(0, 24)}`;
    const collapsed = state.collapsedCards.has(cardId);
    const card = document.createElement('div');
    card.className = `cmd-card${collapsed ? ' collapsed' : ''}`;

    const head = document.createElement('div');
    head.className = 'cmd-head';
    head.title = item.commandLine;

    const dollar = document.createElement('span');
    dollar.className = 'cmd-dollar';
    dollar.textContent = '$';
    head.appendChild(dollar);

    const cmdText = document.createElement('span');
    cmdText.className = 'cmd-text';
    cmdText.textContent = item.commandLine || item.toolSummary || '(command)';
    head.appendChild(cmdText);

    const badge = document.createElement('span');
    if (item.isRunning) {
      badge.className = 'cmd-badge running';
      badge.textContent = '● running';
    } else if (item.exitCode === 0) {
      badge.className = 'cmd-badge ok';
      badge.textContent = '✓ 0';
    } else if (item.exitCode !== null && item.exitCode !== undefined) {
      badge.className = 'cmd-badge err';
      badge.textContent = `✕ ${item.exitCode}`;
    } else {
      badge.className = 'cmd-badge ok';
      badge.textContent = item.toolSummary || 'done';
    }
    head.appendChild(badge);
    card.appendChild(head);

    if (item.output) {
      const pre = document.createElement('pre');
      pre.className = 'cmd-output';
      pre.textContent = item.output;
      card.appendChild(pre);
    }

    head.addEventListener('click', () => {
      if (!item.output) return;
      if (state.collapsedCards.has(cardId)) {
        state.collapsedCards.delete(cardId);
        card.classList.remove('collapsed');
      } else {
        state.collapsedCards.add(cardId);
        card.classList.add('collapsed');
      }
    });

    return card;
  }

  function createDiffCard(item) {
    const cardId = `diff-${item.stepIndex}-${item.fileName}`;
    const defaultCollapsed = !state.collapsedCards.has(`open:${cardId}`) && (item.lines?.length || 0) > 16 && state.collapsedCards.has(cardId);
    const card = document.createElement('div');
    card.className = `diff-card${defaultCollapsed ? ' collapsed' : ''}`;

    const head = document.createElement('div');
    head.className = 'diff-head';

    const left = document.createElement('div');
    left.className = 'diff-file-left';

    const tag = document.createElement('span');
    tag.className = `diff-tag ${item.mode === 'A' ? 'A' : 'M'}`;
    tag.textContent = item.mode === 'A' ? 'A' : 'M';
    left.appendChild(tag);

    const fileBtn = document.createElement('button');
    fileBtn.type = 'button';
    fileBtn.className = 'diff-filename';
    fileBtn.title = item.filePath || item.fileName;
    fileBtn.textContent = item.fileName || 'file';
    fileBtn.addEventListener('click', () => {
      const uri = toFileUri(item.filePath);
      if (uri && window.sidecar?.ui?.toggleAuxPane) {
        window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
        showToast(`已在右侧打开 ${item.fileName}`);
      } else if (item.filePath) {
        showToast(item.filePath);
      }
    });
    left.appendChild(fileBtn);
    head.appendChild(left);

    const stats = document.createElement('div');
    stats.className = 'diff-stats';
    const addSpan = document.createElement('span');
    addSpan.className = 'diff-add-stat';
    addSpan.textContent = `+${item.added || 0}`;
    stats.appendChild(addSpan);

    if ((item.removed || 0) > 0) {
      const delSpan = document.createElement('span');
      delSpan.className = 'diff-del-stat';
      delSpan.textContent = `-${item.removed}`;
      stats.appendChild(delSpan);
    }

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'diff-toggle-btn';
    toggleBtn.textContent = defaultCollapsed ? '展开' : '折叠';
    toggleBtn.addEventListener('click', () => {
      const isCol = card.classList.toggle('collapsed');
      if (isCol) {
        state.collapsedCards.add(cardId);
      } else {
        state.collapsedCards.delete(cardId);
        state.collapsedCards.add(`open:${cardId}`);
      }
      toggleBtn.textContent = isCol ? '展开' : '折叠';
    });
    stats.appendChild(toggleBtn);

    head.appendChild(stats);
    card.appendChild(head);

    const body = document.createElement('div');
    body.className = 'diff-body';
    for (const line of item.lines || []) {
      const row = document.createElement('div');
      row.className = `diff-line ${line.type || 'ctx'}`;

      const ln = document.createElement('span');
      ln.className = 'diff-ln';
      ln.textContent = String(line.newLine ?? line.oldLine ?? '');
      row.appendChild(ln);

      const sigil = document.createElement('span');
      sigil.className = 'diff-sigil';
      sigil.textContent = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
      row.appendChild(sigil);

      const code = document.createElement('span');
      code.className = 'diff-code';
      code.textContent = line.text;
      row.appendChild(code);

      body.appendChild(row);
    }
    if (item.truncated) {
      const trunc = document.createElement('div');
      trunc.className = 'diff-line ctx';
      trunc.textContent = '      … (diff preview truncated)';
      body.appendChild(trunc);
    }
    card.appendChild(body);
    return card;
  }

  function renderStream(stream) {
    const container = els.streamContainer;
    const prevScrollHeight = container.scrollHeight;
    const wasNearBottom = state.stickToBottom || (container.scrollHeight - container.scrollTop - container.clientHeight < 48);

    container.textContent = '';
    const turns = stream?.turns || [];
    if (!stream?.exists || turns.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML =
        '<div class="empty-icon">⌘</div>' +
        '<div class="empty-title">Codex Studio · 零注入原生工作台</div>' +
        '<div class="empty-desc">等待当前会话工具轨迹，或直接在下方输入指令发送给 Antigravity。</div>';
      container.appendChild(empty);
      return;
    }

    for (const turn of turns) {
      const block = document.createElement('section');
      block.className = 'turn-block';

      if (turn.userPrompt) {
        const uCard = document.createElement('div');
        uCard.className = 'user-card';
        const prefix = document.createElement('span');
        prefix.className = 'user-prefix';
        prefix.textContent = '>';
        const text = document.createElement('div');
        text.className = 'user-text';
        text.textContent = turn.userPrompt;
        uCard.appendChild(prefix);
        uCard.appendChild(text);
        block.appendChild(uCard);
      }

      for (const item of turn.items || []) {
        if (item.kind === 'thought') {
          const det = document.createElement('details');
          det.className = 'thought-chip';
          const sum = document.createElement('summary');
          const g = document.createElement('span');
          g.className = 'thought-glyph';
          g.textContent = '✻';
          const m = document.createElement('span');
          m.className = 'thought-meta';
          m.textContent = item.durationSec !== null ? `Thought · ${item.durationSec}s` : 'Thought';
          const p = document.createElement('span');
          p.className = 'thought-preview';
          p.textContent = item.preview;
          sum.appendChild(g);
          sum.appendChild(m);
          sum.appendChild(p);
          det.appendChild(sum);

          const body = document.createElement('div');
          body.className = 'thought-body';
          body.textContent = item.fullText;
          det.appendChild(body);
          block.appendChild(det);
        } else if (item.kind === 'tool_group') {
          const grp = document.createElement('div');
          grp.className = 'tool-group';
          for (const pill of item.pills || []) {
            const sp = document.createElement(pill.filePath ? 'button' : 'span');
            sp.className = `tool-pill${pill.filePath ? ' clickable' : ''}`;
            if (pill.filePath) {
              sp.type = 'button';
              sp.title = pill.filePath;
              sp.addEventListener('click', () => {
                const uri = toFileUri(pill.filePath);
                if (uri && window.sidecar?.ui?.toggleAuxPane) {
                  window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri });
                }
              });
            }
            sp.textContent = pill.label;
            grp.appendChild(sp);
          }
          block.appendChild(grp);
        } else if (item.kind === 'command') {
          block.appendChild(createCmdCard(item));
        } else if (item.kind === 'diff') {
          block.appendChild(createDiffCard(item));
        } else if (item.kind === 'message') {
          const msg = document.createElement('div');
          msg.className = `msg-block${item.isFinal ? '' : ' interim'}`;
          msg.innerHTML = renderSafeMarkdown(item.text);
          msg.addEventListener('click', (e) => {
            const a = e.target.closest('a[data-ext-url]');
            if (!a) return;
            const url = a.getAttribute('data-ext-url') || '';
            if (url.startsWith('file://') && window.sidecar?.ui?.toggleAuxPane) {
              e.preventDefault();
              window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: url });
            }
          });
          block.appendChild(msg);
        }
      }

      container.appendChild(block);
    }

    if (wasNearBottom || container.scrollHeight !== prevScrollHeight && state.stickToBottom) {
      container.scrollTop = container.scrollHeight;
      els.jumpLiveBtn.classList.add('hidden');
    }
  }

  function updateCacheTtlBar() {
    const tokenStats = state.payload?.stream?.tokenStats;
    const tel = state.payload?.telemetry || {};

    els.sbModel.textContent = tokenStats?.model ? tokenStats.model.replace(/^gemini-/, 'g-') : 'antigravity';
    els.sbTools.textContent = `tools ${tel.totalToolBatches || 0}`;

    if (tokenStats && tokenStats.contextTokens > 0) {
      const hitStr = tokenStats.cacheHitRate !== null ? ` (${tokenStats.cacheHitRate}% hit)` : '';
      els.sbCtx.textContent = `ctx ${formatCompactNumber(tokenStats.contextTokens)}${hitStr}`;
    } else {
      els.sbCtx.textContent = `turns ${tel.totalTurns || 0}`;
    }

    const lastIso = tokenStats?.lastResponseAt;
    if (!lastIso) {
      els.sbTtl.className = 'sb-cell mono';
      els.sbTtl.textContent = 'cache --';
      return;
    }

    const elapsedSec = Math.max(0, Math.floor((Date.now() - Date.parse(lastIso)) / 1000));
    if (!Number.isFinite(elapsedSec)) {
      els.sbTtl.textContent = 'cache --';
      return;
    }

    const mins = Math.floor(elapsedSec / 60);
    const secs = elapsedSec % 60;
    const fmt = `${mins}m${String(secs).padStart(2, '0')}s`;
    if (elapsedSec < 180) {
      els.sbTtl.className = 'sb-cell mono hot';
      els.sbTtl.textContent = `cache ● ${fmt}`;
    } else if (elapsedSec < 240) {
      els.sbTtl.className = 'sb-cell mono warm';
      els.sbTtl.textContent = `cache ◐ ${fmt}`;
    } else if (elapsedSec < 300) {
      els.sbTtl.className = 'sb-cell mono expiring';
      els.sbTtl.textContent = `cache ⚠ ${fmt}`;
    } else {
      els.sbTtl.className = 'sb-cell mono';
      els.sbTtl.textContent = `cache ○ cold (${mins}m)`;
    }
  }

  function renderAll(payload) {
    state.payload = payload;
    if (payload?.hostConversationId) state.hostConversationId = payload.hostConversationId;
    if (payload?.conversationId && payload.conversationId !== state.conversationId) {
      state.conversationId = payload.conversationId;
    }

    renderSessionLists();

    const st = payload?.status || {};
    const effectiveMode = st.effectiveMode || 'standard';
    els.drawerToggleBtn.className = `mode-pill ${effectiveMode}`;
    els.modePillLabel.textContent = MODE_LABEL[effectiveMode] || effectiveMode;

    const running = Boolean(payload?.stream?.isTurnRunning);
    els.runDot.className = `run-dot ${running ? 'running' : 'idle'}`;
    els.runDot.title = running ? 'Agent 正在执行中' : '空闲就绪';

    const focusText = payload?.stream?.latestFocus || '';
    if (focusText) {
      els.focusPill.textContent = focusText;
      els.focusPill.classList.remove('hidden');
    } else {
      els.focusPill.classList.add('hidden');
    }

    els.drawerSessionName.textContent = `目标会话：${payload?.title || '未选中'}`;

    for (const btn of els.sessionModes.querySelectorAll('[data-session-mode]')) {
      btn.classList.toggle('active', btn.getAttribute('data-session-mode') === (st.sessionOverride || 'inherit'));
      btn.disabled = !state.conversationId;
    }
    for (const btn of els.globalModes.querySelectorAll('[data-global-mode]')) {
      btn.classList.toggle('active', btn.getAttribute('data-global-mode') === (st.globalMode || 'standard'));
    }

    const th = st.silentThreshold || 5;
    els.thresholdSlider.value = String(th);
    els.thresholdValue.textContent = `${th} 步`;

    const tel = payload?.telemetry || {};
    els.statTurns.textContent = String(tel.totalTurns || 0);
    els.statBatches.textContent = String(tel.totalToolBatches || 0);
    els.statInterleaved.textContent = String(tel.interleavedUpdates || 0);
    els.statStreak.textContent = String(tel.currentSilentStreak || 0);

    renderStepsStrip(payload?.stream?.latestSteps || []);
    renderStream(payload?.stream);
    updateCacheTtlBar();
  }

  async function fetchConversations() {
    try {
      const res = await secureFetch('/api/conversations?limit=30', { method: 'GET' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.conversations)) {
        state.conversations = data.conversations;
        renderSessionLists();
      }
    } catch {
      // Retry on next tick.
    }
  }

  async function pollStream(force = false) {
    try {
      const qs = new URLSearchParams();
      if (state.conversationId) qs.set('conversationId', state.conversationId);
      if (!force && state.etag) qs.set('etag', state.etag);
      const res = await secureFetch(`/api/stream?${qs.toString()}`, { method: 'GET' });
      if (!res.ok) return;
      const payload = await res.json();
      if (payload.unchanged) return;
      if (payload.etag) state.etag = payload.etag;
      renderAll(payload);
    } catch {
      // Retry on next poll tick.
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
      state.etag = '';
      if (toastText) showToast(toastText);
      await pollStream(true);
    } catch (err) {
      showToast(`切换失败：${err?.message || String(err)}`);
    }
  }

  function switchConversation(nextId) {
    if (!nextId) return;
    state.conversationId = nextId;
    state.etag = '';
    state.stickToBottom = true;
    state.composerMode = 'reply';
    updateComposerTargetUi();
    pollStream(true);
    if (window.sidecar?.ui?.toggleConversation) {
      window.sidecar.ui.toggleConversation(nextId);
    }
  }

  function updateComposerTargetUi() {
    const isNew = state.composerMode === 'new';
    els.targetToggleBtn.className = `target-chip ${isNew ? 'new-task' : 'reply'}`;
    els.targetChipText.textContent = isNew ? '+ 新建并行任务' : '↳ 当前会话';
  }

  async function sendPrompt() {
    const text = els.promptInput.value.trim();
    if (!text || state.sending) return;
    if (!window.sidecar?.agent) {
      showToast('独立浏览器预览不支持发送消息；请在 Antigravity Sidecar 面板内使用。');
      return;
    }

    state.sending = true;
    els.sendBtn.disabled = true;
    try {
      if (state.composerMode === 'new' || !state.conversationId) {
        const res = await window.sidecar.agent.startConversation(text, '');
        els.promptInput.value = '';
        els.promptInput.style.height = 'auto';
        const newId = res?.conversationId || res?.response?.conversationId || '';
        showToast('已启动新的并行会话任务');
        state.composerMode = 'reply';
        updateComposerTargetUi();
        await fetchConversations();
        if (newId) switchConversation(newId);
      } else {
        await window.sidecar.agent.sendMessage(text, state.conversationId);
        els.promptInput.value = '';
        els.promptInput.style.height = 'auto';
        state.stickToBottom = true;
        showToast('指令已发送，正在实时监听执行轨迹…');
        setTimeout(() => pollStream(true), 400);
      }
    } catch (err) {
      showToast(`发送失败：${err?.message || String(err)}`);
    } finally {
      state.sending = false;
      els.sendBtn.disabled = false;
    }
  }

  // Event wiring
  els.sessionPicker.addEventListener('change', () => {
    switchConversation(els.sessionPicker.value);
  });

  els.railList.addEventListener('click', (e) => {
    const item = e.target.closest('.rail-item');
    if (!item) return;
    switchConversation(item.dataset.convId);
  });

  els.railNewBtn.addEventListener('click', () => {
    state.composerMode = 'new';
    updateComposerTargetUi();
    els.promptInput.focus();
  });

  els.targetToggleBtn.addEventListener('click', () => {
    state.composerMode = state.composerMode === 'reply' ? 'new' : 'reply';
    updateComposerTargetUi();
    els.promptInput.focus();
  });

  els.themeBtn.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    state.manualTheme = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = state.manualTheme;
  });

  els.drawerToggleBtn.addEventListener('click', () => {
    const willOpen = els.settingsDrawer.classList.contains('hidden');
    els.settingsDrawer.classList.toggle('hidden', !willOpen);
    els.drawerToggleBtn.setAttribute('aria-expanded', String(willOpen));
  });

  els.stepsToggle.addEventListener('click', () => {
    state.stepsCollapsed = !state.stepsCollapsed;
    els.stepsStrip.classList.toggle('collapsed', state.stepsCollapsed);
    els.stepsCollapseArrow.textContent = state.stepsCollapsed ? '▸' : '▾';
  });

  els.sessionModes.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-session-mode]');
    if (!btn || !state.conversationId) return;
    const mode = btn.getAttribute('data-session-mode');
    saveConfig({ sessionMode: mode }, `已更新当前会话为：${btn.textContent.trim()}`);
  });

  els.globalModes.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-global-mode]');
    if (!btn) return;
    const mode = btn.getAttribute('data-global-mode');
    saveConfig({ globalMode: mode }, `已更新全局默认：${btn.textContent.trim()}`);
  });

  els.thresholdSlider.addEventListener('input', () => {
    els.thresholdValue.textContent = `${els.thresholdSlider.value} 步`;
  });
  els.thresholdSlider.addEventListener('change', () => {
    const val = Number(els.thresholdSlider.value) || 5;
    saveConfig({ silentThreshold: val }, `防黑盒提醒阈值已设为连续 ${val} 步静默`);
  });

  els.streamContainer.addEventListener('scroll', () => {
    const el = els.streamContainer;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    state.stickToBottom = nearBottom;
    els.jumpLiveBtn.classList.toggle('hidden', nearBottom);
  });

  els.jumpLiveBtn.addEventListener('click', () => {
    state.stickToBottom = true;
    els.streamContainer.scrollTop = els.streamContainer.scrollHeight;
    els.jumpLiveBtn.classList.add('hidden');
  });

  els.promptInput.addEventListener('input', () => {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = `${Math.min(110, els.promptInput.scrollHeight)}px`;
  });

  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendPrompt();
    }
  });

  els.sendBtn.addEventListener('click', sendPrompt);

  fetchConversations();
  pollStream(true);
  setInterval(() => pollStream(false), 1200);
  setInterval(fetchConversations, 12000);
  setInterval(updateCacheTtlBar, 1000);
})();
