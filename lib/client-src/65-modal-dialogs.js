        dryRunResult && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => setDryRunResult(null) },
          React.createElement('div', {
            className: 'dsh-cron-modal dsh-cron-modal-sm',
            role: 'dialog',
            'aria-modal': 'true',
            onClick: (e) => e.stopPropagation()
          },
            React.createElement('div', { className: 'dsh-cron-modal-head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              React.createElement('div', { className: 'dsh-cron-modal-title', style: { margin: 0 } }, K('dryRun.title')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-icon-btn',
                onClick: () => setDryRunResult(null)
              }, '✕')
            ),
            React.createElement('div', { style: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '13px' } },
              React.createElement('div', null, React.createElement('strong', null, K('dryRun.status') + ': '), React.createElement('span', { style: { color: dryRunResult.ok ? 'var(--dsh-cron-success)' : 'var(--dsh-cron-danger)' } }, dryRunResult.ok ? ((dryRunResult.result && dryRunResult.result.status) || dryRunResult.status || 'success') : 'failed')),
              ((dryRunResult.result && dryRunResult.result.preflight) || dryRunResult.preflight) && React.createElement('div', null, React.createElement('strong', null, K('dryRun.preflight') + ': '), React.createElement('span', null, (((dryRunResult.result && dryRunResult.result.preflight) || dryRunResult.preflight).passed) ? '✓ Passed' : '✗ Failed (' + ((((dryRunResult.result && dryRunResult.result.preflight) || dryRunResult.preflight).reason) || '') + ')')),
              React.createElement('div', null, React.createElement('strong', null, K('dryRun.duration') + ': '), React.createElement('span', null, (((dryRunResult.result && dryRunResult.result.durationMs) !== undefined ? dryRunResult.result.durationMs : dryRunResult.durationMs) || 0) + 'ms')),
              React.createElement('div', { style: { marginTop: '6px' } }, React.createElement('strong', null, K('dryRun.output') + ':')),
              React.createElement('pre', {
                style: {
                  background: 'var(--dsw-alias-bg-layer-2)',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  borderRadius: '6px',
                  padding: '10px',
                  maxHeight: '220px',
                  overflowY: 'auto',
                  fontSize: '12px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  color: 'var(--dsw-alias-label-primary)'
                }
              }, ((dryRunResult.result && dryRunResult.result.output) !== undefined ? dryRunResult.result.output : (dryRunResult.output !== undefined ? dryRunResult.output : ((dryRunResult.result && dryRunResult.result.error) || dryRunResult.error || '(no output)'))))
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot', style: { marginTop: '16px' } },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-primary',
                onClick: () => setDryRunResult(null)
              }, K('dryRun.close'))
            )
          )
        ),

        // Archive runs modal
        archiveModalOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => setArchiveModalOpen(false) },
          React.createElement('div', {
            className: 'dsh-cron-modal',
            style: { maxWidth: '700px' },
            role: 'dialog',
            'aria-modal': 'true',
            onClick: (e) => e.stopPropagation()
          },
            React.createElement('div', { className: 'dsh-cron-modal-head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              React.createElement('div', { className: 'dsh-cron-modal-title', style: { margin: 0 } }, K('archive.title') + (archiveTask ? ' - ' + archiveTask.title : '')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-icon-btn',
                onClick: () => setArchiveModalOpen(false)
              }, '✕')
            ),
            React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #999)', margin: '4px 0 12px 0' } },
              K('archive.totalRuns', { total: archiveTotal })
            ),
            archiveLoading ? React.createElement('div', { className: 'dsh-cron-history-empty' }, K('history.loading')) :
            archiveRuns.length === 0 ? React.createElement('div', { className: 'dsh-cron-history-empty' }, K('archive.empty')) :
            React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '380px', overflowY: 'auto' } },
              archiveRuns.map((r, idx) => React.createElement('div', {
                key: idx,
                style: {
                  background: 'var(--dsw-alias-bg-layer-2)',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  borderRadius: '6px',
                  padding: '8px 12px',
                  fontSize: '12px'
                }
              },
                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: '4px' } },
                  React.createElement('span', { style: { fontWeight: '600', color: r.status === 'success' ? 'var(--dsh-cron-success)' : 'var(--dsh-cron-danger)' } }, (r.status || 'unknown').toUpperCase()),
                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary, #888)' } }, (r.at || r.timestamp || r.startedAt) ? new Date(r.at || r.timestamp || r.startedAt).toLocaleString() : "")
                ),
                r.durationMs > 0 && React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary, #888)', marginBottom: '4px' } }, 'Duration: ' + r.durationMs + 'ms'),
                r.chainRunId && React.createElement('div', { style: { marginBottom: '4px' } },
                  React.createElement('button', {
                    type: 'button',
                    className: 'dsh-cron-btn-secondary',
                    style: { padding: '2px 8px', fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px' },
                    onClick: () => openChainGraphModal(null, r.chainRunId)
                  }, '🕸️ ' + K('chainGraph.viewGraph'))
                ),
                r.error && React.createElement('div', { style: { color: 'var(--dsh-cron-danger)', marginBottom: '4px' } }, 'Error: ' + r.error),
                r.output && React.createElement('div', {
                  style: {
                    color: 'var(--dsw-alias-label-primary, #ccc)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: '80px',
                    overflowY: 'auto'
                  }
                }, r.output.slice(0, 300) + (r.output.length > 300 ? '...' : ''))
              ))
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px' } },
              archiveRuns.length < archiveTotal ? React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                onClick: () => {
                  const nextOffset = archiveRuns.length;
                  if (archiveTask) openArchiveModal(archiveTask, nextOffset);
                }
              }, K('archive.loadMore', { shown: archiveRuns.length, total: archiveTotal })) : React.createElement('div', null),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-primary',
                onClick: () => setArchiveModalOpen(false)
              }, K('archive.close'))
            )
          )
        ),

                // 2. Settings modal
        settingsModalOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => setSettingsModalOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal dsh-cron-modal-scroll', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' } },
              React.createElement('div', { className: 'dsh-cron-modal-title', style: { margin: 0, display: 'flex', alignItems: 'center', gap: '8px' } },
                React.createElement('span', { className: 'dsh-cron-info-ico', ...iconHtml(ICON_TELEGRAM) }),
                K('settings.modalTitle')
              ),
              React.createElement('button', {
                type: 'button',
                style: { background: 'none', border: 'none', color: 'var(--dsw-alias-label-tertiary, #888)', cursor: 'pointer', fontSize: '18px' },
                onClick: () => setSettingsModalOpen(false)
              }, '✕')
            ),
            React.createElement('form', { onSubmit: handleSaveSettings },
              settingsLoadError && React.createElement('div', { className: 'dsh-cron-status-banner', 'data-type': 'error', style: { marginBottom: '10px' } }, K('settings.loadFailed', { error: settingsLoadError })),
              React.createElement('div', { className: CLS_FORM_GROUP },
                React.createElement('label', null, K('settings.tokenLabel')),
                React.createElement('input', {
                  type: 'password',
                  value: settingsBotToken,
                  placeholder: settingsHasDefault ? K('settings.tokenPlaceholderDefault') : K('settings.tokenPlaceholder'),
                  onChange: (e) => setSettingsBotToken(e.target.value)
                }),
                settingsHasDefault && React.createElement('div', { className: 'dsh-cron-hint' }, K('settings.defaultHint'))
              ),
              React.createElement('div', { className: CLS_FORM_GROUP },
                React.createElement('label', null, K('settings.chatIdLabel')),
                React.createElement('input', {
                  value: settingsChatId,
                  placeholder: K('settings.chatIdPlaceholder'),
                  onChange: (e) => setSettingsChatId(e.target.value)
                })
              ),
              React.createElement('div', { style: { background: 'var(--dsw-alias-bg-layer-3, color-mix(in srgb, var(--dsw-alias-label-primary) 2%, transparent))', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px' } },
                React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginBottom: '8px' } },
                  React.createElement('input', {
                    type: 'checkbox',
                    checked: settingsNotifyGlobal,
                    onChange: (e) => setSettingsNotifyGlobal(e.target.checked)
                  }),
                  React.createElement('span', null, K('settings.globalNotify'))
                ),
                React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                  React.createElement('input', {
                    type: 'checkbox',
                    checked: settingsOnlyOnFailureGlobal,
                    onChange: (e) => setSettingsOnlyOnFailureGlobal(e.target.checked)
                  }),
                  React.createElement('span', null, K('settings.globalOnlyFailure'))
                )
              ),
              ...renderDeliverySettings({
                T: (key, vars) => K(key, vars),
                values: settingsDelivery,
                onChange: updateDelivery,
                onChannelTemplate: updateChannelTemplate,
                sections: settingsSections,
                onToggleSection: toggleDeliverySection,
              }),
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' } },
                React.createElement('button', {
                  type: 'button',
                  className: 'dsh-cron-btn-secondary',
                  style: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
                  disabled: testStatus?.loading,
                  onClick: handleTestTelegram
                }, testStatus?.loading ? K('settings.sending') : K('settings.testTelegram'))
              ),
              testStatus && testStatus.message && React.createElement('div', {
                className: 'dsh-cron-status-banner',
                'data-type': testStatus.success ? 'success' : 'error'
              }, testStatus.message),
              React.createElement('div', { className: 'dsh-cron-modal-foot' },
                React.createElement('button', {
                  type: 'button',
                  className: 'dsh-cron-btn-secondary',
                  onClick: () => setSettingsModalOpen(false)
                }, K('modal.cancel')),
                React.createElement('button', {
                  type: 'submit',
                  className: 'dsh-cron-btn-primary',
                  disabled: !settingsLoaded || Boolean(settingsLoadError)
                }, K('settings.save'))
              )
            )
          )
        ),

        // 2b. Import / Export window with JSON and GitOps Sync tabs (#42, #539)
        transferModalOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => !transferBusy && setTransferModalOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal dsh-cron-t-modal', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('transfer.modalTitle')),
            React.createElement('div', { className: 'dsh-cron-t-tabs' },
              React.createElement('button', {
                type: 'button',
                className: transferTab === 'json' ? 'dsh-cron-btn-primary' : 'dsh-cron-btn-secondary',
                onClick: () => switchTransferTab('json')
              }, K('transfer.tabJson')),
              showGitOpsSync && React.createElement('button', {
                type: 'button',
                className: transferTab === 'gitops' ? 'dsh-cron-btn-primary' : 'dsh-cron-btn-secondary',
                onClick: () => switchTransferTab('gitops')
              }, K('transfer.tabGitops'))
            ),
            transferTab === 'json' && React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-field' }, K('transfer.importHint')),
              React.createElement('div', { className: 'dsh-cron-t-actions' },
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-primary', disabled: transferBusy, onClick: handleExport }, K('transfer.exportTitle')),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', disabled: transferBusy, onClick: () => { if (importFileRef.current) importFileRef.current.click(); } }, K('transfer.openImport')),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', disabled: transferBusy, onClick: () => { setTransferModalOpen(false); openScheduleImport(); } }, K('transfer.scheduleImportTitle'))
              )
            ),
            transferTab === 'gitops' && React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-field' }, K('transfer.gHint')),
              React.createElement('div', { className: 'dsh-cron-form-group dsh-cron-t-field' },
                React.createElement('label', null, K('transfer.gWorkspace')),
                React.createElement('select', {
                  className: 'dsh-cron-select',
                  value: gitopsWorkspaceId,
                  disabled: gitopsBusy,
                  onChange: (e) => { setGitopsWorkspaceId(e.target.value); setGitopsPlan(null); setGitopsResolve({}); }
                },
                  gitopsWorkspaces.length === 0 && React.createElement('option', { value: '' }, K('transfer.gNoWorkspaces')),
                  gitopsWorkspaces.map((w) => React.createElement('option', { key: w.id, value: w.id }, w.label || w.id))
                )
              ),
              React.createElement('div', { className: 'dsh-cron-form-group dsh-cron-t-field' },
                React.createElement('label', null, K('transfer.gTag')),
                React.createElement('input', {
                  type: 'text',
                  value: gitopsTag,
                  placeholder: K('transfer.gTagPlaceholder'),
                  disabled: gitopsBusy,
                  onChange: (e) => { setGitopsTag(e.target.value); setGitopsPlan(null); setGitopsResolve({}); }
                })
              ),
              React.createElement('div', { className: 'dsh-cron-t-actions dsh-cron-t-field' },
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', disabled: gitopsBusy || !gitopsWorkspaceId, onClick: runGitopsPlan }, K('transfer.gPlan')),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-primary', disabled: gitopsBusy || !gitopsWorkspaceId, onClick: runGitopsExport }, K('transfer.gExport')),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-primary', disabled: gitopsBusy || !gitopsWorkspaceId || !gitopsPlan, onClick: runGitopsPull }, K('transfer.gPull'))
              ),
              gitopsMessage && React.createElement('div', { className: 'dsh-cron-status-banner dsh-cron-t-field', 'data-type': gitopsMessage.type || 'success' }, gitopsMessage.text),
              gitopsPlan && React.createElement('div', null,
                React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-field' },
                  K('transfer.gPlanSummary', {
                    create: (gitopsPlan.counts && gitopsPlan.counts.create) || 0,
                    update: (gitopsPlan.counts && gitopsPlan.counts.update) || 0,
                    delete: (gitopsPlan.counts && gitopsPlan.counts.delete) || 0,
                    conflict: (gitopsPlan.counts && gitopsPlan.counts.conflict) || 0,
                    unchanged: (gitopsPlan.counts && gitopsPlan.counts.unchanged) || 0
                  })
                ),
                React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-strong-hint' },
                  K('transfer.gExportList', { count: (gitopsPlan.exportCandidates || []).length })
                ),
                (gitopsPlan.exportCandidates || []).length === 0
                  ? React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-field' }, K('transfer.gNoneToExport'))
                  : React.createElement('div', { className: 'dsh-cron-t-plan-list dsh-cron-t-field' },
                    (gitopsPlan.exportCandidates || []).map((item) => React.createElement('div', { key: 'exp-' + item.taskId, className: 'dsh-cron-hint dsh-cron-t-export-row' },
                      React.createElement('span', { className: 'dsh-cron-t-action' }, item.status === 'new' ? K('transfer.gActionCreate') : item.status === 'changed' ? K('transfer.gActionUpdate') : K('transfer.gActionUnchanged')),
                      React.createElement('span', null, (item.title || item.taskId) + ' · .dsh-cron/' + item.slug + '.yaml')
                    ))
                  ),
                React.createElement('div', { className: 'dsh-cron-hint dsh-cron-t-strong-hint' }, K('transfer.gPlanItems')),
                (gitopsPlan.items || []).filter((item) => item.action !== 'unchanged').length === 0
                  ? React.createElement('div', { className: 'dsh-cron-hint' }, K('transfer.gPlanEmpty'))
                  : React.createElement('div', { className: 'dsh-cron-t-plan-list' },
                    (gitopsPlan.items || []).filter((item) => item.action !== 'unchanged').map((item) => React.createElement('div', {
                      key: 'plan-' + item.taskId, className: 'dsh-cron-t-plan-row'
                    },
                      React.createElement('span', { className: 'dsh-cron-t-action' },
                        item.action === 'create' ? K('transfer.gActionCreate')
                          : item.action === 'update' ? K('transfer.gActionUpdate')
                            : item.action === 'delete' ? K('transfer.gActionDelete')
                              : K('transfer.gActionConflict')),
                      React.createElement('span', { className: 'dsh-cron-t-task' }, (item.title || item.taskId) + ' · ' + item.taskId),
                      item.codeExecuting && React.createElement('span', { className: 'dsh-cron-badge-ref' }, K('transfer.gCode')),
                      item.action === 'conflict' && React.createElement('select', {
                        className: 'dsh-cron-select',
                        value: gitopsResolve[item.taskId] || '',
                        disabled: gitopsBusy,
                        onChange: (e) => { const val = e.target.value; setGitopsResolve((prev) => ({ ...prev, [item.taskId]: val })); }
                      },
                        React.createElement('option', { value: '' }, K('transfer.gChooseConflict')),
                        React.createElement('option', { value: 'ui' }, K('transfer.gKeepUi')),
                        React.createElement('option', { value: 'file' }, K('transfer.gKeepFile'))
                      )
                    ))
                  )
              ),
              !gitopsPlan && React.createElement('div', { className: 'dsh-cron-hint' }, K('transfer.gPlanEmpty'))
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                disabled: transferBusy,
                onClick: () => setTransferModalOpen(false)
              }, K('modal.close'))
            )
          )
        ),

        // 3. Import modal (#42) — summary first, then an explicit strategy.
        importDoc && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => !transferBusy && setImportDoc(null) },
          React.createElement('div', { className: 'dsh-cron-modal', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('transfer.importTitleModal')),
            React.createElement('div', { className: 'dsh-cron-hint', style: { marginBottom: '10px' } }, K('transfer.importHint')),
            importSummary && React.createElement('div', null,
              React.createElement('div', { style: { fontSize: '13px', marginBottom: '12px' } },
                K('transfer.summary', {
                  total: (importSummary.add || 0) + (importSummary.replace || 0) + (importSummary.skip || 0),
                  add: importSummary.add || 0,
                  replace: importSummary.replace || 0,
                  skip: importSummary.skip || 0
                })
              ),
              React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' } },
                ...['add', 'replace', 'skip'].map((mode) => React.createElement('label', { key: mode, className: 'dsh-cron-checkbox-row' },
                  React.createElement('input', {
                    type: 'radio',
                    name: 'dsh-cron-import-strategy',
                    checked: importStrategy === mode,
                    onChange: () => setImportStrategy(mode)
                  }),
                  React.createElement('span', null, K(mode === 'add' ? 'transfer.strategyAdd' : mode === 'replace' ? 'transfer.strategyReplace' : 'transfer.strategySkip'))
                ))
              )
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                disabled: transferBusy,
                onClick: () => setImportDoc(null)
              }, K('modal.cancel')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-primary',
                disabled: transferBusy || !importSummary,
                onClick: handleImportConfirm
              }, K('transfer.confirm'))
            )
          )
        ),

        // 3a. Schedule simulator modal (growth pack): conflicts + upcoming runs.
        simulateOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => setSimulateOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal dsh-cron-modal-scroll', role: 'dialog', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('sim.title')),
            simulateBusy && React.createElement('div', { className: 'dsh-cron-hint' }, '…'),
            simulateData && !simulateData.ok && React.createElement('div', { className: 'dsh-cron-hint' }, K('sim.failed', { error: simulateData.error || '' })),
            simulateData && simulateData.ok && React.createElement('div', { className: 'dsh-cron-hint', style: { whiteSpace: 'pre-wrap', maxHeight: '55vh', overflow: 'auto' } }, simulatorLines(simulateData)),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', onClick: () => setSimulateOpen(false) }, K('modal.close'))
            )
          )
        ),

        // 3a-2. Open SLO incidents modal (growth pack).
        incidentsOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => setIncidentsOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal', role: 'dialog', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('incidents.title')),
            openIncidents.length === 0
              ? React.createElement('div', { className: 'dsh-cron-hint' }, K('incidents.empty'))
              : openIncidents.map((inc) => React.createElement('div', { key: inc.id, className: 'dsh-cron-hint', style: { display: 'flex', gap: '8px', alignItems: 'center' } },
                React.createElement('span', { style: { flex: 1 } }, inc.taskTitle + ' — ' + inc.kind + ': ' + inc.message),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', onClick: () => handleResolveIncident(inc.id) }, K('incidents.resolve')))),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', onClick: () => setIncidentsOpen(false) }, K('modal.close'))
            )
          )
        ),

        // 3b. Schedule importer modal (growth pack): paste crontab / Actions / CronJob text.
        scheduleImportOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => !transferBusy && setScheduleImportOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('transfer.scheduleImportTitle')),
            React.createElement('div', { className: CLS_FORM_GROUP },
              React.createElement('label', null, K('transfer.formatLabel')),
              React.createElement('select', {
                className: 'dsh-cron-select',
                value: scheduleImportFormat,
                disabled: transferBusy,
                onChange: (e) => { setScheduleImportFormat(e.target.value); setScheduleImportPreview(null); }
              },
                React.createElement('option', { value: 'crontab' }, K('transfer.formatCrontab')),
                React.createElement('option', { value: 'github-actions' }, K('transfer.formatGithub')),
                React.createElement('option', { value: 'kubernetes-cronjob' }, K('transfer.formatKube'))
              )
            ),
            React.createElement('div', { className: CLS_FORM_GROUP },
              React.createElement('label', null, K('transfer.scheduleTextLabel')),
              React.createElement('textarea', {
                className: 'dsh-cron-textarea',
                rows: 8,
                disabled: transferBusy,
                value: scheduleImportText,
                onChange: (e) => { setScheduleImportText(e.target.value); setScheduleImportPreview(null); }
              })
            ),
            scheduleImportPreview && React.createElement('div', { className: 'dsh-cron-hint', style: { marginBottom: '10px' } },
              K('transfer.schedulePreview', {
                add: scheduleImportPreview.summary.add || 0,
                skipped: scheduleImportPreview.summary.skipped || 0,
                warnings: (scheduleImportPreview.summary.warnings || []).length
              })
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                disabled: transferBusy,
                onClick: () => setScheduleImportOpen(false)
              }, K('modal.cancel')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                disabled: transferBusy || !scheduleImportText.trim(),
                onClick: handleScheduleImportPreview
              }, K('transfer.preview')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-primary',
                disabled: transferBusy || !scheduleImportPreview,
                onClick: handleScheduleImportConfirm
              }, K('transfer.importSchedule'))
            )
          )
        ),

        // 4. "Create with DSH" modal
        dshModalOpen && React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: () => !dshLoading && setDshModalOpen(false) },
          React.createElement('div', { className: 'dsh-cron-modal', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
            React.createElement('div', { className: 'dsh-cron-modal-title' }, K('dsh.modalTitle')),
            React.createElement('div', { className: CLS_FORM_GROUP },
              React.createElement('label', null, K('dsh.descLabel')),
              React.createElement('div', { className: 'dsh-cron-chat-box' },
                React.createElement('textarea', {
                  className: 'dsh-cron-chat-input',
                  rows: 4,
                  autoFocus: true,
                  disabled: dshLoading,
                  placeholder: K('dsh.placeholder'),
                  value: dshPrompt,
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      handleStartWithDSH();
                    }
                  },
                  onChange: (e) => setDshPrompt(e.target.value)
                }),
                React.createElement('div', { className: 'dsh-cron-chat-foot' },
                  React.createElement('span', { className: 'dsh-cron-chat-hint' }, K('dsh.sendHint')),
                  React.createElement('button', {
                    type: 'button',
                    className: 'dsh-cron-send-btn',
                    disabled: dshLoading || !dshPrompt.trim(),
                    title: K('dsh.sendTitle'),
                    onClick: handleStartWithDSH
                  },
                    React.createElement('span', svgProps(ICON_SEND))
                  )
                )
              )
            ),
            React.createElement('div', { className: 'dsh-cron-modal-foot' },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                disabled: dshLoading,
                onClick: () => setDshModalOpen(false)
              }, K('modal.cancel'))
            )
          )
        ),

        // Visual Chain Graph & Checkpoint Inspector modal (#334)
        renderChainGraphModal({
          isOpen: chainGraphModalOpen,
          onClose: () => setChainGraphModalOpen(false),
          data: chainGraphData,
          loading: chainGraphLoading,
          onRetry: handleRetryChainStep,
          onSaved: handleGraphDagSaved,
          onCreateTask: handleCreateGraphNode,
          allowEdit: showDagBuilder,
          t
        }),

        // Real-Time Streaming Logs Modal (#336)
        renderLiveLogsModal({
          isOpen: liveLogsModalOpen,
          onClose: handleCloseLiveLogs,
          taskId: liveLogsTaskId,
          taskTitle: liveLogsTaskTitle,
          logs: liveLogsLines,
          autoScroll: liveLogsAutoScroll,
          onToggleAutoScroll: () => setLiveLogsAutoScroll((v) => !v),
          completed: liveLogsCompleted,
          status: liveLogsStatus,
          t
        }),

        // Run-to-run diff modal (#534)
        diffModal.o && cronDialog(K('diff.title'), K('modal.close'), () => setDiffModal((p) => ({ ...p, o: false })),
          React.createElement(React.Fragment, null,
            React.createElement('div', { className: 'dsh-cron-row dsh-cron-mt10' },
              React.createElement('label', null, K('diff.from')),
              React.createElement('select', { value: diffModal.f, onChange: (e) => changeDiff(formId, 'f', e.target.value) },
                taskHistory.map((r) => React.createElement('option', { key: r.id, value: r.id }, (r.at ? new Date(r.at).toLocaleString() : r.id) + ' · ' + statusLabel(t, r.status)))
              ),
              React.createElement('label', null, K('diff.to')),
              React.createElement('select', { value: diffModal.t, onChange: (e) => changeDiff(formId, 't', e.target.value) },
                taskHistory.map((r) => React.createElement('option', { key: r.id, value: r.id }, (r.at ? new Date(r.at).toLocaleString() : r.id) + ' · ' + statusLabel(t, r.status)))
              )
            ),
            diffModal.e && React.createElement('div', { className: 'dsh-cron-warn' }, diffModal.e),
            diffModal.l && React.createElement('div', { className: 'dsh-cron-history-empty' }, K('diff.loading')),
            diffModal.d && React.createElement('div', { className: 'dsh-cron-stack dsh-cron-mt10' },
              React.createElement('div', { className: 'dsh-cron-badge-ref' }, K('diff.delta', {
                duration: (diffModal.d.metrics.durationMs.delta >= 0 ? '+' : '') + diffModal.d.metrics.durationMs.delta,
                tokensIn: (diffModal.d.metrics.tokensIn.delta >= 0 ? '+' : '') + diffModal.d.metrics.tokensIn.delta,
                tokensOut: (diffModal.d.metrics.tokensOut.delta >= 0 ? '+' : '') + diffModal.d.metrics.tokensOut.delta,
                cost: (diffModal.d.metrics.costUsd.delta >= 0 ? '+' : '') + Number(diffModal.d.metrics.costUsd.delta).toFixed(4),
                status: diffModal.d.metrics.status.from + '→' + diffModal.d.metrics.status.to
              })),
              React.createElement('div', { className: 'dsh-cron-diff-body' },
                diffModal.d.diff.lines.map((line, i) => React.createElement('div', { key: i, className: 'dsh-cron-diff-line' + (line.type === 'added' ? ' dsh-cron-diff-added' : line.type === 'removed' ? ' dsh-cron-diff-removed' : '') }, (line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ') + line.text))
              )
            )
          )
        ),

        // Replay sandbox modal (#535)
        replayModal.o && cronDialog(K('replay.title'), K('modal.close'), () => setReplayModal((p) => ({ ...p, o: false })),
          React.createElement(React.Fragment, null,
            CODE_FORM_TYPES.includes(formType) && React.createElement('div', { className: 'dsh-cron-status-banner dsh-cron-mt8', 'data-type': 'warning' }, K('replay.codeWarning')),
            cronField(K('replay.promptLabel'), React.createElement('textarea', { rows: 5, className: 'dsh-cron-mono', value: replayModal.p, onChange: (e) => setReplayModal((p) => ({ ...p, p: e.target.value, ap: false })) })),
            cronField(K('replay.payloadLabel'), React.createElement('textarea', { rows: 6, className: 'dsh-cron-mono', value: replayModal.pl, onChange: (e) => setReplayModal((p) => ({ ...p, pl: e.target.value })) })),
            React.createElement('div', { className: 'dsh-cron-row' },
              cronBtn(replayModal.b ? '…' : K('replay.run'), () => runReplay(formId), { primary: true, disabled: replayModal.b }),
              replayModal.res && cronBtn(replayModal.ap ? K('replay.applied') : K('replay.applyPrompt'), () => applyReplay(formId), { disabled: replayModal.b || replayModal.ap })
            ),
            replayModal.e && React.createElement('div', { className: 'dsh-cron-warn' }, replayModal.e),
            replayModal.res && React.createElement('div', { className: 'dsh-cron-stack dsh-cron-mt10' },
              React.createElement('div', { className: 'dsh-cron-badge-ref' }, K('replay.summary', {
                status: replayModal.res.status,
                exitCode: replayModal.res.exitCode,
                duration: replayModal.res.durationMs,
                tokens: (replayModal.res.usage?.inputTokens || 0) + (replayModal.res.usage?.outputTokens || 0),
                cost: Number(replayModal.res.costUsd || 0).toFixed(4)
              })),
              ...cronPre(K('replay.renderedPrompt'), replayModal.res.renderedPrompt),
              ...cronPre(K('dryRun.output'), replayModal.res.output || replayModal.res.error || '—'),
              replayModal.res.branchDecision && React.createElement('div', null, ...cronPre(K('replay.branchDecision'), JSON.stringify(replayModal.res.branchDecision))),
              React.createElement('div', { className: 'dsh-cron-hint' }, K('replay.simulated')),
              React.createElement('div', { className: 'dsh-cron-mono' },
                '🔔 ' + ((replayModal.res.simulatedSideEffects?.notifications || []).join(', ') || '—') + ' · ⏭ ' + ((replayModal.res.simulatedSideEffects?.downstreamTasks || []).map((x) => x.title || x.taskId).join(', ') || '—'))
            )
          )
        ),

        // Weekly AI Analytics Digest Modal (#330, GH #8)
        renderAnalyticsDigestModal({
          isOpen: digestOpen,
          onClose: () => setDigestOpen(false),
          digestData,
          isLoading: digestLoading,
          periodDays,
          onSelectPeriod,
          onSendTelegram,
          sendStatus,
          costOpt,
          onRunBenchmark: runCostBenchmark,
          onApplyCostModel: applyCostModel,
          t
        }),

        // 24-Hour Schedule Timeline & Cost Heatmap Modal (#332, #333, GH #8)
        renderTimelineHeatmapModal({
          isOpen: timelineOpen,
          onClose: () => setTimelineOpen(false),
          activeTab: timelineTab,
          onSelectTab: onSelectTimelineTab,
          timelineData,
          heatmapData,
          isLoading: timelineLoading,
          t
        })
      );
    }

