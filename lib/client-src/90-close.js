    // Set only when the desktop shell's overlay actually has layout. A slot can
    // be mounted and still paint nothing (GH #29), and suppressing the panel on
    // a mere mount produced a blank page with no diagnostics.
    let shellOverlayPainted = false;
    // Lets the overlay remove the legacy DOM container once it is confirmed painted.
    let legacyOverlayTeardown = null;
    // One warning is enough when the host layout has no conversation column
    // anchor; the panel then mounts as a fixed body overlay (GH #28).
    let bodyFallbackWarned = false;

    // The painted latch is valid only while the shell overlay is actually
    // still mounted: a host that unmounts its shell.overlay slot would
    // otherwise leave both the legacy mount and CronMainPage suppressed
    // until reload (audit 2026-11-29).
    const shellOverlayStillMounted = () => {
      if (!shellOverlayPainted) return false;
      const node = document.querySelector('.dsh-cron-shell-overlay');
      if (!node || !node.isConnected) {
        shellOverlayPainted = false;
        console.warn('[dsh-cron] shell.overlay left the DOM; falling back to the conversation-column mount (GH #29)');
        return false;
      }
      return true;
    };

    function mountCronScreen(ctx, toggle) {
      if (typeof document === 'undefined') return () => {};
      let root;
      let container;

      const teardownPanel = () => {
        if (root !== undefined) {
          try { root.unmount(); } catch (e) { noteSuppressed('settings.register', e); }
          root = undefined;
        }
        if (container !== undefined) {
          try { container.remove(); } catch (e) { noteSuppressed('close.container-remove', e); }
          container = undefined;
        }
      };

      // The painted latch is valid only while the shell overlay is actually
      // still mounted: a host that unmounts its shell.overlay slot would
      // otherwise leave both the legacy mount and CronMainPage suppressed
      // until reload (audit 2026-11-29).

      const ensure = () => {
        if (!toggle.isOpen()) {
          teardownPanel();
          return;
        }
        if (shellOverlayStillMounted()) {
          teardownPanel();
          return;
        }
        // The host may replace the conversation column node (navigation in
        // desktop builds): the old React root then keeps polling on a detached
        // tree forever. Tear it down before mounting a fresh container
        // (audit 2026-11-29).
        if (container !== undefined && !container.isConnected) {
          teardownPanel();
        }
        if (container !== undefined && container.isConnected) return;
        const column = document.querySelector(COLUMN_SELECTOR);
        // Some desktop builds expose neither [data-pane=conversation] nor a
        // centerCol class (GH #28). Bailing out here made every open path a
        // silent no-op, so fall back to a fixed body overlay instead.
        const useBodyFallback = column === null;
        const host = useBodyFallback ? document.body : column;
        if (host === null || host === undefined) return;
        container = document.createElement('div');
        container.setAttribute(VIEW_ATTR, '');
        container.setAttribute('data-dsh-plugin', 'dsh-cron');
        if (useBodyFallback) {
          container.className = 'dsh-cron-overlay-fixed';
          if (!bodyFallbackWarned) {
            bodyFallbackWarned = true;
            console.warn('[dsh-cron] conversation column anchor not found; mounting the panel as a fixed overlay');
          }
        }
        host.appendChild(container);
        if (ReactDOM && typeof ReactDOM.createRoot === 'function') {
          root = ReactDOM.createRoot(container);
          root.render(React.createElement(ErrorBoundary, null, React.createElement(CronScreen, { ctx, toggle, onClose: () => toggle.set(false), t: translate })));
        } else if (ReactDOM && typeof ReactDOM.render === 'function') {
          ReactDOM.render(React.createElement(CronScreen, { ctx, toggle, onClose: () => toggle.set(false), t: translate }), container);
        }
      };

      const applyActive = () => {
        if (toggle.isOpen()) {
          // Repair a dropped stylesheet before the panel paints, so opening the
          // screen never shows an unstyled page (see startStyleSelfHeal).
          ensureStyles();
          document.documentElement.setAttribute(ACTIVE_ATTR, '');
          document.dispatchEvent(new CustomEvent(ACTIVATE_EVENT, { detail: PANEL }));
          ensure();
        } else {
          document.documentElement.removeAttribute(ACTIVE_ATTR);
          teardownPanel();
        }
      };

      const onOtherActivate = (event) => {
        if (event.detail !== PANEL && toggle.isOpen()) toggle.set(false);
      };
      const onOutsideClick = (event) => {
        // The shell owns the surface and its own navigation while its overlay is
        // actually visible; a document-level dismissal here would close the
        // panel on the first click inside it (GH #27, GH #29).
        if (shellOverlayStillMounted()) return;
        if (!toggle.isOpen()) return;
        if (!shouldDismissPanel(event.target)) return;
        toggle.set(false);
      };

      // The shell overlay calls this once it is confirmed to have layout, so the
      // legacy container disappears instead of stacking a second panel (GH #29).
      legacyOverlayTeardown = teardownPanel;

      const waitObserver = new MutationObserver(ensure);
      waitObserver.observe(document.body, { childList: true, subtree: true });
      document.addEventListener(ACTIVATE_EVENT, onOtherActivate);
      document.addEventListener('click', onOutsideClick, true);
      const unsubscribe = toggle.subscribe(applyActive);
      applyActive();
      ensure();

      return () => {
        waitObserver.disconnect();
        document.removeEventListener(ACTIVATE_EVENT, onOtherActivate);
        document.removeEventListener('click', onOutsideClick, true);
        unsubscribe();
        document.documentElement.removeAttribute(ACTIVE_ATTR);
        if (legacyOverlayTeardown === teardownPanel) legacyOverlayTeardown = null;
        teardownPanel();
      };
    }

    /**
     * Register a card into a DSH mount point. Mount points are populated via
     * ctx.slots.inject(mount, cb) — a direct slots.register does not throw but
     * also never appears in the target surface (settings plugins tab, header),
     * so the inject contract is mandatory (#85).
     */
    function registerIntoMount(ctx, mountName, entry, component) {
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return false;
      try {
        return !!ctx.slots.inject(mountName, () => {
          ctx.slots.register(entry, component);
        });
      } catch (err) {
        console.warn('[dsh-cron] slot injection skipped:', mountName, '-', err && err.message);
        return false;
      }
    }

    function apply(ctx) {
      const stopStyleSelfHeal = startStyleSelfHeal();

      // Register the English canonical strings; rebinding the translator lets
      // the translation plugin drive the active language at runtime (#87).
      // Own the dictionary as an effect: fiber dispose/HMR removes exactly this
      // registration, so a re-applied plugin registers again instead of throwing
      // "locale namespace ... already has locale ..." into a swallowed catch and
      // leaving the previously registered (stale) dictionary in place.
      try {
        if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => ctx.locale.register(NS, STRINGS), 'dsh-cron: locale dictionaries');
        } else if (ctx.locale && typeof ctx.locale.register === 'function') {
          ctx.locale.register(NS, STRINGS);
        }
      } catch (e) {
        // A plain re-registration in the same session throws; the effect form above avoids it.
        noteSuppressed('settings.register', e);
      }
      try {
        if (ctx.locale && typeof ctx.locale.bind === 'function') {
          translate = ctx.locale.bind(NS);
        }
      } catch (err) { noteSuppressed('disposer.toggle', err); }

      const toggle = createToggle();

      // The settings card lives ONLY in the plugins settings tab (#102): no
      // top-level section fallback — the flat sidebar list is a shared core
      // resource, and the card slot is proven on current builds (#85).
      function SettingsCardWithBoundary(props) {
        return React.createElement(ErrorBoundary, null, CronSettingsCard(props));
      }
      // List seat (plugins.item): the seat the Plugins page renders as the plugin's own
      // page with its configuration. The label is a static string on purpose — it is
      // resolved while the page renders, and a locale lookup there would take the whole
      // client batch down with it.
      const itemOk = registerIntoMount(ctx, 'plugins.item', {
        name: 'plugins.item',
        id: ROW_ID,
        order: 60,
        label: () => 'Cron',
        locale: NS,
        inject: () => ({ ctx, toggle }),
      }, SettingsCardWithBoundary);
      if (!itemOk) {
        console.warn('[dsh-cron] plugins.item slot unavailable — plugin page card not registered');
      }
      // Row seat and the legacy settings.plugin.item seat stay as fallbacks
      // (#102: still no top-level section fallback).
      const rowOk = registerIntoMount(ctx, 'plugins.row.config', {
        name: 'plugins.row.config',
        key: ROW_CONFIG_KEY,
        locale: NS,
        inject: () => ({ ctx, toggle }),
      }, SettingsCardWithBoundary);
      const cardOk = registerIntoMount(ctx, 'settings.plugin.item', {
        name: 'settings.plugin.item',
        key: NS,
        locale: NS,
        inject: () => ({ ctx, toggle }),
      }, SettingsCardWithBoundary);
      if (!cardOk) {
        console.warn('[dsh-cron] settings.plugin.item slot unavailable — settings card not registered');
      }

      const chipOk = registerIntoMount(ctx, 'conversation.session.header.utilities', {
        name: 'conversation.session.header.utilities',
        id: PLUGIN_ID + '.chip',
        order: 27,
        locale: NS,
        inject: () => ({ ctx, toggle }),
      }, CronChip);
      const cardSlot = cardOk ? 'settings.plugin.item' : undefined;
      const chipSlot = chipOk ? 'conversation.session.header.utilities' : undefined;

      function CronNavIcon(props) {
        const size = (props && props.size) || 16;
        return React.createElement('span', {
          className: 'dsh-cron-nav-icon',
          'data-dsh-cron-entry': '',
          'data-dsh-plugin': 'dsh-cron',
          style: { width: size, height: size },
          // The panellist row is rendered by the host; when its selection does
          // not reach the layout service, clicking our own icon still opens the
          // panel.
          onClick: () => toggle.set(true),
          dangerouslySetInnerHTML: { __html: ICON_TIMER }
        });
      }

      const navOk = registerIntoMount(ctx, 'sidebar.panellist', {
        name: 'sidebar.panellist',
        id: 'dsh-cron',
        order: 12,
        label: () => translate('sidebar.label'),
        locale: NS,
      }, CronNavIcon);

      function CronMainPage(props) {
        const navToggle = props.toggle || toggle;
        const open = useToggleOpen(navToggle);
        // While the toggle is open the injected conversation-column view (or the
        // painted shell overlay) already paints this screen; otherwise the main
        // slot owns it. Rendering it here with `pinned` fills the central pane
        // the moment a sidebar row selects the panel, even before the selection
        // reaches the toggle (issue #480).
        if (open || (shellOverlayPainted && shellOverlayStillMounted())) return null;
        return React.createElement(ErrorBoundary, null, React.createElement(CronScreen, {
          ...props,
          ctx: props.ctx || ctx,
          toggle: navToggle,
          pinned: true,
          t: translate,
          onClose: () => {
            const layoutService = optionalService(ctx, 'layout');
            if (layoutService && typeof layoutService.selectPanel === 'function') {
              layoutService.selectPanel(null);
            }
            toggle.set(false);
          }
        }));
      }

      const mainOk = registerIntoMount(ctx, 'main', {
        name: 'main',
        key: 'dsh-cron',
        locale: NS,
        inject: () => ({ ctx, toggle }),
      }, CronMainPage);

      /**
       * The desktop shell renders `shell.overlay`, but some builds mount it
       * without layout (GH #29). The panel only counts as rendered when the root
       * actually has a box; until then the legacy conversation-column mount stays
       * in charge, so a broken overlay cannot produce a blank page.
       */
      function CronShellOverlay() {
        const [open, setOpen] = React.useState(toggle.isOpen());
        const rootRef = React.useRef(null);
        React.useEffect(() => {
          const off = toggle.subscribe(setOpen);
          setOpen(toggle.isOpen());
          return () => { off(); };
        }, []);
        React.useEffect(() => {
          if (!open) return;
          const node = rootRef.current;
          if (!node || typeof node.getBoundingClientRect !== 'function') return;
          const rect = node.getBoundingClientRect();
          if (!rect || rect.width <= 0 || rect.height <= 0) {
            console.warn('[dsh-cron] shell.overlay mounted without layout; keeping the conversation-column mount (GH #29)');
            return;
          }
          shellOverlayPainted = true;
          if (typeof legacyOverlayTeardown === 'function') legacyOverlayTeardown();
        }, [open]);
        if (!open) return null;
        return React.createElement('div', {
          ref: rootRef,
          className: 'dsh-cron-shell-overlay',
          'data-dsh-plugin': 'dsh-cron',
          [VIEW_ATTR]: '',
        }, React.createElement('div', { className: 'dsh-cron-shell-overlay-inner' },
          React.createElement(ErrorBoundary, null, React.createElement(CronScreen, {
            ctx,
            toggle,
            pinned: true,
            t: translate,
            onClose: () => {
              const layoutService = optionalService(ctx, 'layout');
              if (layoutService && typeof layoutService.selectPanel === 'function') {
                layoutService.selectPanel(null);
              }
              toggle.set(false);
            },
          }))));
      }

      const isDesktopShell = (() => {
        try {
          if (typeof location !== 'undefined') {
            if (location.protocol === 'dsh-app:') return true;
            if (String(location.host || '').toLowerCase() === 'app') return true;
          }
          // Official Electron builds may serve the renderer from http/file and
          // still ignore third-party `main` entries (GH #28).
          if (typeof navigator !== 'undefined' && /electron/i.test(String(navigator.userAgent || ''))) return true;
          if (typeof window !== 'undefined' && window.process && window.process.versions
            && window.process.versions.electron) return true;
          return false;
        } catch (err) {
          return false;
        }
      })();
      if (isDesktopShell) {
        console.warn('[dsh-cron] desktop shell detected: registering the panel into shell.overlay');
        registerIntoMount(ctx, 'shell.overlay', {
          name: 'shell.overlay',
          id: PLUGIN_ID,
          order: 900,
          locale: NS,
          inject: () => ({ ctx, toggle }),
        }, CronShellOverlay);
      }

      // The layout service may arrive after this plugin's apply (issue #480):
      // the one-shot lookup missed it, the sidebar row's selection never
      // reached the toggle, and the central pane stayed blank. Wire the
      // toggle<->panel sync through ctx.inject when the host offers it, and
      // keep the one-shot path as a fallback for older contexts.
      const wireLayoutSync = (layoutService, registerDisposer) => {
        if (!layoutService || typeof layoutService.selectPanel !== 'function') return;
        const offToggle = toggle.subscribe((isOpen) => {
          if (isOpen) {
            layoutService.selectPanel('dsh-cron');
          } else if (layoutService.panelInfo && typeof layoutService.panelInfo.getSnapshot === 'function') {
            if (layoutService.panelInfo.getSnapshot()?.activePanelId === 'dsh-cron') {
              layoutService.selectPanel(null);
            }
          }
        });
        if (typeof registerDisposer === 'function') {
          registerDisposer(() => { try { offToggle(); } catch (err) { noteSuppressed('disposer.panel', err); } });
        }
        if (layoutService.panelInfo && typeof layoutService.panelInfo.subscribe === 'function') {
          const offPanel = layoutService.panelInfo.subscribe(() => {
            const active = layoutService.panelInfo.getSnapshot()?.activePanelId === 'dsh-cron';
            if (toggle.isOpen() !== active) {
              toggle.set(active);
            }
          });
          if (typeof registerDisposer === 'function') {
            registerDisposer(() => { try { if (typeof offPanel === 'function') offPanel(); } catch (err) { noteSuppressed('settings.locale-bind', err); } });
          }
        }
      };
      if (ctx && typeof ctx.inject === 'function') {
        ctx.inject(['layout'], (scope) => {
          if (!scope) return;
          wireLayoutSync(scope.layout, (dispose) => {
            if (typeof scope.effect === 'function') scope.effect(() => dispose);
          });
        });
      } else {
        wireLayoutSync(optionalService(ctx, 'layout'));
      }

      const barOk = registerIntoMount(ctx, 'conversation.session.header.actions', {
        name: 'conversation.session.header.actions',
        id: PLUGIN_ID + '.sessionBar',
        order: 28,
        locale: NS,
        inject: (slotParam) => {
          const sid = typeof slotParam === 'string' ? slotParam : (slotParam && (slotParam.sessionId || slotParam.id));
          const extra = (typeof slotParam === 'object' && slotParam !== null) ? slotParam : {};
          return { ctx, toggle, sessionId: sid, ...extra };
        },
      }, function QuickBarBoundary(props) {
        return React.createElement(ErrorBoundary, null, React.createElement(SessionQuickActionBar, props));
      });
      const barSlot = barOk ? 'conversation.session.header.actions' : undefined;

      function CronChip(props) {
        const visible = useHeaderVisibility('showChatHeaderButton');
        if (!visible) return null;
        const chipT = props.t || translate;
        return React.createElement('button', {
          type: 'button',
          'data-dsh-plugin': 'dsh-cron',
          style: { background: 'none', border: 'none', color: 'var(--dsw-alias-label-secondary, #999)', cursor: 'pointer', padding: '4px', display: 'inline-flex', alignItems: 'center' },
          title: T_KEY(chipT, 'chip.title'),
          'aria-label': T_KEY(chipT, 'chip.title'),
          onClick: () => toggle.toggle(),
          dangerouslySetInnerHTML: { __html: ICON_TIMER }
        });
      }

      ctx.effect(() => {
        const off = [
          mountSidebarJobs(toggle, translate('sidebar.jobsTitle'), (taskId) => { pendingTaskHighlight = taskId; }),
          mountCronScreen(ctx, toggle)
        ];
        return () => { for (const dispose of off) dispose(); stopStyleSelfHeal(); };
      }, 'dsh-cron: client overlay');

      exports.slots = { card: cardSlot, chip: chipSlot, sessionBar: barSlot, nav: navOk ? 'sidebar.panellist' : undefined, main: mainOk ? 'main' : undefined };
      module.exports.panelDismissRule = shouldDismissPanel;
      module.exports.sidebarJobsSeatIsCurrent = sidebarJobsSeatIsCurrent;
      module.exports.updateHeaderSettings = updateHeaderSettings;
      module.exports.useHeaderVisibility = useHeaderVisibility;
      module.exports.getHeaderSettings = () => currentHeaderSettings;
    }

    module.exports = { apply, inject: ['slots', 'locale'] };
    return module.exports;
  }
})
