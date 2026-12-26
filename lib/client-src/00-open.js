window.__ModuleLoader__.load({
  id: '@goodandready/dsh-cron',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = window.React || require('react');
    const ReactDOM = window.ReactDOM || (function() {
      try { return require('react-dom/client'); } catch (_e) { noteSuppressed('react-dom.probe', _e); }
      try { return require('react-dom'); } catch (_e) { noteSuppressed('react-dom.probe', _e); }
      return null;
    })();

    // Settings namespace, locale namespace and plugin marker share the same
    // canonical identifier — the settings.plugin.item slot key MUST match the
    // namespace registered on the server ('dsh-cron', Issue #85).
    const PLUGIN_ID = '@goodandready/dsh-cron';
    const NS = 'dsh-cron';
    // Plugins page row seat (DSH 0.1.6-alpha.2): key = '<package name>#<row id>'.
    const ROW_ID = 'dsh-cron';
    const ROW_CONFIG_KEY = PLUGIN_ID + '#' + ROW_ID;
    const PANEL = 'cron';
    const ACTIVATE_EVENT = 'dsh-panel-activate';
    const ACTIVE_ATTR = 'data-dsh-cron-active';
    const ENTRY_ATTR = 'data-dsh-cron-entry';
    // Set by the sidebar job list (#34) so the panel can highlight the task the
    // user clicked; cleared once the panel has scrolled to it.
    let pendingTaskHighlight = null;
    let pendingTaskPreset = null;
    const VIEW_ATTR = 'data-dsh-cron-view';
    const COLUMN_SELECTOR = '[data-pane=conversation], [class*=centerCol]';
    const PANEL_OWNED_SELECTOR = '[' + VIEW_ATTR + '], [data-dsh-plugin="dsh-cron"]';
    const SCRIPT_CONFIRM_HEADER = 'x-dsh-cron-confirm';
    const CLS_FORM_GROUP = 'dsh-cron-form-group';

    // Icons live in client.css masks; the JS bundle only carries class names.
    const ico = (n) => '<span class="dsh-cron-ico dsh-cron-ico-' + n + '"></span>';
    const BACK_ICON = ico('back');
    const ICON_TIMER = ico('timer');
    const ICON_PLAY = ico('play');
    const ICON_PAUSE = ico('pause');
    const ICON_TRASH = ico('trash');
    const ICON_SEARCH = ico('search');
    const ICON_CHEVRON_DOWN = ico('chevron');
    const ICON_BELL = ico('bell');
    const ICON_CLIPBOARD = ico('clipboard');
    const ICON_ACTIVITY = ico('activity');
    const ICON_EDIT = ico('edit');
    const ICON_SEND = ico('send');
    const ICON_COPY = ico('copy');
    const ICON_TUNE = ico('tune');
    const ICON_DOWNLOAD = ico('download');
    const ICON_UPLOAD = ico('upload');
    const ICON_TELEGRAM = ico('telegram');

    // Locale dictionary: English is the canonical source language (Issue #87).
    // Russian and other languages are provided at runtime by the translation
    // plugin; no per-language duplicates are stored here.
    // Core chevron primitive when the build ships it; own SVG fallback otherwise.
    let CoreChevron = null;
    try {
      const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
      CoreChevron = primitives && primitives.IconChevronDownOutline14;
    } catch (e) { noteSuppressed('open.probe', e); }
    const chevronNode = () => (CoreChevron ? React.createElement(CoreChevron) : React.createElement('span', { style: { display: 'flex', alignItems: 'center' }, dangerouslySetInnerHTML: { __html: ICON_CHEVRON_DOWN } }));

    // Own React error boundary (#106): the core's SlotErrorBoundary renders an
    // empty div on crash, so a slot failure would silently vanish. Ours keeps
    // the failure visible with a retry.
