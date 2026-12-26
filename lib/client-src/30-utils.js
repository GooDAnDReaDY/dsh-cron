    /** Records a deliberately suppressed UI failure without swallowing it silently. */
    function noteSuppressed(label, err) {
      if (typeof console === 'undefined' || typeof console.debug !== 'function') return;
      console.debug('[dsh-cron] suppressed (' + label + '):', (err && err.message) || err);
    }

    function createErrorBoundary() {
      if (!React || typeof React.Component !== 'function') {
        return function NoopBoundary(props) { return (props && props.children) || null; };
      }
      return class ErrorBoundary extends React.Component {
        constructor(props) {
          super(props);
          this.state = { hasError: false, error: null };
        }
        static getDerivedStateFromError(error) {
          return { hasError: true, error };
        }
        componentDidCatch(error, errorInfo) {
          console.error('[dsh-cron] React error:', error, errorInfo);
        }
        render() {
          if (this.state.hasError) {
            return React.createElement('div', { className: 'dsh-cron-status-banner', 'data-type': 'error', style: { margin: '12px 0' } },
              React.createElement('div', { style: { fontWeight: 600, marginBottom: '6px' } }, '⚠️ Cron UI error:'),
              React.createElement('div', { style: { fontSize: '12px', wordBreak: 'break-all' } }, String((this.state.error && this.state.error.message) || this.state.error)),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                style: { marginTop: '10px', fontSize: '12px', padding: '4px 10px' },
                onClick: () => this.setState({ hasError: false, error: null })
              }, 'Retry')
            );
          }
          return (this.props && this.props.children) || null;
        }
      };
    }
    const ErrorBoundary = createErrorBoundary();

    const AGENT_FORM_TYPES = ['llm', 'skill', 'workflow'];
    const CODE_FORM_TYPES = ['script', 'node', 'python', 'ssh', 'docker'];

    // Delivery channels (#26) — must stay in sync with lib/channels.js.
    const DELIVERY_CHANNELS = ['feishu', 'telegram', 'kanban', 'discord', 'slack', 'ntfy', 'bark', 'pushplus', 'tts', 'gitea'];
    const CHANNEL_LABEL_KEYS = {
      feishu: 'form.channelFeishu',
      telegram: 'form.channelTelegram',
      kanban: 'form.channelKanban',
      discord: 'form.channelDiscord',
      slack: 'form.channelSlack',
      ntfy: 'form.channelNtfy',
      bark: 'form.channelBark',
      pushplus: 'form.channelPushplus',
      tts: 'form.channelTts',
      gitea: 'form.channelGitea',
    };

    // Non-secret delivery settings shown in the settings panel. Secrets are
    // referenced by credential name only (#51) — never typed as values.
    const DELIVERY_SETTING_FIELDS = [
      { key: 'botTokenRef', labelKey: 'settings.botTokenRefLabel', placeholderKey: 'settings.botTokenRefPlaceholder', group: 'secrets' },
      { key: 'feishuSecretRef', labelKey: 'settings.feishuSecretRefLabel', placeholderKey: 'settings.feishuSecretRefPlaceholder', group: 'secrets' },
      { key: 'ntfyTokenRef', labelKey: 'settings.ntfyTokenRefLabel', group: 'secrets' },
      { key: 'pushplusTokenRef', labelKey: 'settings.pushplusTokenRefLabel', group: 'secrets' },
      { key: 'giteaTokenRef', labelKey: 'settings.giteaTokenRefLabel', group: 'secrets' },
      // The external API is the one surface where a typed secret is the point:
      // a CI job cannot present a credential reference (#54).
      { key: 'apiToken', labelKey: 'settings.apiTokenLabel', placeholderKey: 'settings.apiTokenPlaceholder', group: 'secrets' },
      { key: 'discordWebhookUrl', labelKey: 'settings.discordLabel', group: 'channels' },
      { key: 'slackWebhookUrl', labelKey: 'settings.slackLabel', group: 'channels' },
      { key: 'ntfyUrl', labelKey: 'settings.ntfyUrlLabel', group: 'channels' },
      { key: 'ntfyTopic', labelKey: 'settings.ntfyTopicLabel', group: 'channels' },
      { key: 'barkServerUrl', labelKey: 'settings.barkServerLabel', group: 'channels' },
      { key: 'barkKey', labelKey: 'settings.barkKeyLabel', group: 'channels' },
      { key: 'pushplusUrl', labelKey: 'settings.pushplusUrlLabel', group: 'channels' },
      { key: 'ttsBaseUrl', labelKey: 'settings.ttsBaseUrlLabel', group: 'channels' },
      { key: 'giteaBaseUrl', labelKey: 'settings.giteaBaseUrlLabel', group: 'channels' },
      { key: 'giteaRepo', labelKey: 'settings.giteaRepoLabel', group: 'channels' },
      { key: 'deliveryTimeoutMs', labelKey: 'settings.deliveryTimeoutMsLabel', group: 'channels', numeric: true, defaultValue: 15000, min: 1000 },
      { key: 'deliveryMode', labelKey: 'settings.deliveryModeLabel', group: 'automation', defaultValue: 'immediate', select: [
        { value: 'immediate', labelKey: 'settings.deliveryModeImmediate' },
        { value: 'digest', labelKey: 'settings.deliveryModeDigest' },
      ] },
      { key: 'quietHours', labelKey: 'settings.quietHoursLabel', placeholderKey: 'settings.quietHoursPlaceholder', group: 'automation' },
      { key: 'digestSchedule', labelKey: 'settings.digestScheduleLabel', placeholderKey: 'settings.digestSchedulePlaceholder', group: 'automation' },
      { key: 'silentRuleModel', labelKey: 'settings.silentRuleModelLabel', group: 'automation' },
      { key: 'inspectorModel', labelKey: 'settings.inspectorModelLabel', group: 'automation' },
    ];
    const DELIVERY_SETTING_KEYS = DELIVERY_SETTING_FIELDS.map((f) => f.key);
    // The global template plus the per-channel override map (server model).
    const TEMPLATE_SETTING_KEYS = ['template', 'channelTemplates'];

    /** Collect every delivery key the settings endpoints may return. */
    function parseEnvText(text) {
      const env = {};
      for (const rawLine of String(text || '').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const idx = line.indexOf('=');
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        const value = line.slice(idx + 1).trim();
        if (key) env[key] = value;
      }
      return Object.keys(env).length ? env : undefined;
    }

    function formatEnvText(env) {
      if (!env || typeof env !== 'object') return '';
      return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
    }

    // Status colors: core semantic state tokens first (same set dsh-clinebot
    // uses), plugin fallbacks as a single point of change (#105).
    
    function shouldDismissPanel(target) {
      if (target === null || target === undefined) return false;
      if (typeof target.closest !== 'function') return false;
      return target.closest(PANEL_OWNED_SELECTOR) === null;
    }

    function resolveSidebarAnchor() {
      if (typeof document === 'undefined') return null;
      const marker = document.querySelector('[' + ENTRY_ATTR + ']');
      if (!marker) return null;
      return marker.closest('div[class*="panelEntry"]') || marker.closest('button') || marker.parentElement || marker;
    }

    function sidebarJobsSeatIsCurrent(state, entry) {
      const root = state && state.root;
      const anchor = (entry && typeof entry.closest === 'function') ? (entry.closest('div[class*="panelEntry"]') || entry.closest('button') || entry.parentElement || entry) : entry;
      return root !== undefined && root.isConnected && anchor !== null && root.previousElementSibling === anchor;
    }

    // Subscribe a component to the panel toggle (issue #480). useSyncExternalStore
    // is the React 18 primitive the host uses for its own panel state; the state
    // fallback keeps older React builds working.
    const useToggleOpen = (React && typeof React.useSyncExternalStore === 'function')
      ? (toggle) => React.useSyncExternalStore(
        (onChange) => toggle.subscribe(onChange),
        () => toggle.isOpen(),
      )
      : (toggle) => {
        const [open, setOpen] = React.useState(toggle.isOpen());
        React.useEffect(() => toggle.subscribe(setOpen), [toggle]);
        return open;
      };

    function createToggle() {
      let open = false;
      const listeners = new Set();
      return {
        isOpen: () => open,
        set: (v) => {
          const next = !!v;
          if (open === next) {
            for (const fn of listeners) fn(open);
            return;
          }
          open = next;
          for (const fn of listeners) fn(open);
        },
        toggle: () => {
          open = !open;
          for (const fn of listeners) fn(open);
        },
        subscribe: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        }
      };
    }

    /**
     * Read an optional service without declaring it in `inject`.
     * A direct `ctx.<service>` access throws "cannot get property ... without
     * inject" in the DSH client, so optional services must go through
     * `ctx.get()`, which is documented as the inject-free read path (GH #26).
     */
    function optionalService(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') return ctx.get(name);
      } catch (err) { noteSuppressed('optional-service.get', err); }
      return undefined;
    }

    async function openSession(ctx, sessionId) {
      if (!sessionId) return false;
      const getSessions = () => (ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : (ctx && ctx.sessions));
      let sessions = getSessions();

      // 1. Try sessions.open(sessionId) immediately
      if (sessions && typeof sessions.open === 'function') {
        try {
          sessions.open(sessionId);
          return true;
        } catch (err) { noteSuppressed('sessions.open', err); }
      }

      // 2. If the session is not in manager.summaries yet, refresh from the backend
      if (sessions && typeof sessions.refresh === 'function') {
        try {
          await sessions.refresh();
          sessions.open(sessionId);
          return true;
        } catch (err) { noteSuppressed('sessions.refresh', err); }
      }

      // 3. Async retries until the WebSocket/SSE event adds the session to the list
      for (let i = 0; i < 15; i++) {
        await new Promise(resolve => setTimeout(resolve, 120));
        sessions = getSessions();
        if (sessions && typeof sessions.open === 'function') {
          try {
            sessions.open(sessionId);
            return true;
          } catch (err) { noteSuppressed('sessions.open-retry', err); }
        }
        // DOM fallback: click the session in the sidebar if it has rendered
        if (typeof document !== 'undefined') {
          const safeSessionId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(sessionId) : sessionId;
          const domItem = document.querySelector('[data-session-id="' + safeSessionId + '"], [role="treeitem"][data-id="' + safeSessionId + '"], [data-id="' + safeSessionId + '"]');
          if (domItem) {
            domItem.click();
            return true;
          }
        }
      }
      console.warn('[dsh-cron] could not open session in workspace:', sessionId);
      return false;
    }

    function statusLabel(t, status) {
      if (status === 'success') return T_KEY(t, 'history.statusSuccess');
      if (status === 'validation_failed') return T_KEY(t, 'history.statusValidationFailed');
      if (status === 'skipped') return T_KEY(t, 'history.statusSkipped');
      if (status === 'missed') return T_KEY(t, 'history.statusMissed');
      if (status === 'timeout') return T_KEY(t, 'history.statusTimeout');
      if (status === 'uncertain') return T_KEY(t, 'history.statusUncertain');
      return T_KEY(t, 'history.statusFailed');
    }

    /**
     * A config-declared task is owned by the profile config file (#50): the
     * panel shows it, but editing, pausing or deleting it here would be undone
     * at the next start, so the row keeps the source label instead of the
     * actions that cannot stick.
     */
    function isConfigManaged(task) {
      return Boolean(task) && task.managedBy === 'config';
    }
    function T_KEY(t, key, vars) {
      return (typeof t === 'function' ? t : translate)(key, vars);
    }

    /**
     * Issue #307: universal fetch with AbortController timeout (default 15s).
     * Connects with caller signal if supplied and fails closed on timeouts.
     */
    const fetchWithTimeout = async (url, options = {}, timeoutMs = 15000) => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      if (options && options.signal && controller) {
        if (options.signal.aborted) {
          controller.abort();
        } else {
          options.signal.addEventListener('abort', () => controller.abort(), { once: true });
        }
      }
      try {
        const res = await fetch(url, {
          credentials: 'same-origin',
          ...options,
          signal: controller ? controller.signal : (options ? options.signal : undefined),
        });
        return res;
      } catch (err) {
        if (err && (err.name === 'AbortError' || controller?.signal?.aborted)) {
          const timeoutErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
          timeoutErr.isTimeout = true;
          throw timeoutErr;
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    /**
     * Issue #307: universal JSON fetch helper with timeout and aborted body protection.
     */
    const fetchJsonWithTimeout = async (url, options = {}, timeoutMs = 15000) => {
      const res = await fetchWithTimeout(url, options, timeoutMs);
      let data = {};
      try {
        data = await res.json();
      } catch (jsonErr) {
        if (jsonErr && jsonErr.name === 'AbortError') {
          throw jsonErr;
        }
      }
      return { res, data };
    };


    // --- UI VISIBILITY SETTINGS (Issue #422, run debug UI) ---
    const HEADER_SETTINGS_STORAGE_KEY = 'dsh-cron:header-settings';
    const UI_VISIBILITY_KEYS = ['showChatHeaderButton', 'showChatHeaderActions', 'showRunCompare', 'showRunReplay', 'showSemanticBadge', 'showSemanticDiff', 'showDagBuilder', 'showGitOpsSync'];

    let currentHeaderSettings = (function initHeaderSettings() {
      const defaults = {};
      for (const key of UI_VISIBILITY_KEYS) defaults[key] = true;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const raw = window.localStorage.getItem(HEADER_SETTINGS_STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            for (const key of UI_VISIBILITY_KEYS) defaults[key] = parsed[key] !== false;
          }
        }
      } catch (_e) {
        noteSuppressed('session.probe', _e);
      }
      return defaults;
    })();

    const headerSettingsListeners = new Set();

    function updateHeaderSettings(patch) {
      if (!patch || typeof patch !== 'object') return currentHeaderSettings;
      let changed = false;
      const next = Object.assign({}, currentHeaderSettings);
      for (const key of UI_VISIBILITY_KEYS) {
        if (patch[key] !== undefined) {
          const val = Boolean(patch[key]);
          if (next[key] !== val) {
            next[key] = val;
            changed = true;
          }
        }
      }
      if (changed) {
        currentHeaderSettings = next;
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(HEADER_SETTINGS_STORAGE_KEY, JSON.stringify(next));
          }
        } catch (_e) {
          noteSuppressed('session.probe', _e);
        }
        for (const fn of headerSettingsListeners) {
          try {
            fn(currentHeaderSettings);
          } catch (_err) {
            noteSuppressed('session.probe', _err);
          }
        }
      }
      return currentHeaderSettings;
    }

    let headerSettingsSynced = false;
    let headerSettingsSyncing = null;

    function syncHeaderSettingsFromServer() {
      if (headerSettingsSyncing) return headerSettingsSyncing;
      headerSettingsSyncing = fetchJsonWithTimeout('/dsh-cron/settings')
        .then(({ data }) => {
          headerSettingsSynced = true;
          if (data && data.ok && data.settings) {
            const patch = {};
            for (const key of UI_VISIBILITY_KEYS) patch[key] = data.settings[key] !== false;
            updateHeaderSettings(patch);
          }
        })
        .catch((_err) => {
          noteSuppressed('session.probe', _err);
        })
        .finally(() => {
          headerSettingsSyncing = null;
        });
      return headerSettingsSyncing;
    }

    function useHeaderVisibility(key) {
      if (typeof React === 'undefined' || typeof React.useState !== 'function') {
        return Boolean(currentHeaderSettings[key] !== false);
      }
      const [visible, setVisible] = React.useState(Boolean(currentHeaderSettings[key] !== false));
      if (typeof React.useEffect === 'function') {
        React.useEffect(() => {
          if (!headerSettingsSynced) {
            syncHeaderSettingsFromServer();
          }
          const listener = (newSettings) => {
            setVisible(Boolean(newSettings[key] !== false));
          };
          headerSettingsListeners.add(listener);
          return () => {
            headerSettingsListeners.delete(listener);
          };
        }, [key]);
      }
      return visible;
    }
    function cronBtn(label, onClick, opts) {
      const o = opts || {};
      return React.createElement('button', {
        type: 'button',
        className: o.primary ? 'dsh-cron-btn-primary' : 'dsh-cron-btn-secondary',
        disabled: Boolean(o.disabled),
        onClick,
      }, label);
    }
    function cronDialog(title, closeLabel, onClose, body) {
      return React.createElement('div', {
        className: 'dsh-cron-modal-overlay',
        onClick: (e) => { if (e.target === e.currentTarget) onClose(); },
      },
        React.createElement('div', {
          className: 'dsh-cron-modal dsh-cron-modal-md',
          role: 'dialog',
          'aria-modal': 'true',
          onClick: (e) => e.stopPropagation(),
        },
          React.createElement('div', { className: 'dsh-cron-modal-head' },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, title),
            cronBtn('✕', onClose)
          ),
          body,
          React.createElement('div', { className: 'dsh-cron-modal-foot dsh-cron-modal-foot-tight' },
            cronBtn(closeLabel, onClose, { primary: true })
          )
        )
      );
    }
    function cronField(label, child) {
      return React.createElement('div', { className: 'dsh-cron-form-group' },
        React.createElement('label', null, label),
        child
      );
    }
    function cronPre(label, text) {
      return [
        React.createElement('div', { key: label + ':l', className: 'dsh-cron-hint' }, label),
        React.createElement('pre', { key: label + ':p', className: 'dsh-cron-code-box' }, text),
      ];
    }
