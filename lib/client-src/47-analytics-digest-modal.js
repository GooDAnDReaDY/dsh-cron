    /**
     * Weekly AI Analytics & Cost Digest Modal (#330)
     * Displays 7-day or 30-day KPI cards, top unstable & expensive tasks,
     * one-click Telegram dispatch, and Markdown preview.
     * Complies strictly with Audit #203 (0 raw rgba, 0 6-digit hex colors).
     */
    /**
     * Cost optimization recommendations and isolated model benchmark (#537).
     */
    function CostAdvisorBlock({ T, costOpt, onRunBenchmark, onApplyCostModel }) {
      const [picks, setPicks] = React.useState({});
      const [evaluate, setEvaluate] = React.useState(false);
      const opt = costOpt || {};
      const models = Array.isArray(opt.models) ? opt.models : [];
      const list = Array.isArray(opt.recommendations) ? opt.recommendations : [];
      const candidatesFor = (rec) => {
        if (Array.isArray(rec.candidates) && rec.candidates.length) return rec.candidates;
        return models.map((m) => ({
          provider: m.provider, model: m.model, name: m.name || m.model,
          projectedMonthlySavingsUsd: null, projectedSavingsPct: null, needsBenchmark: true,
        }));
      };
      const selectedFor = (rec) => {
        const candidates = candidatesFor(rec);
        const wanted = picks[rec.taskId];
        return candidates.find((c) => ((c.provider || '') + '::' + c.model) === wanted) || candidates[0] || null;
      };
      return React.createElement('div', {
        className: 'dsh-cron-cost-opt',
        style: {
          background: 'var(--dsw-alias-bg-layer-2, #111)',
          border: '1px solid var(--dsw-alias-border-l2, #333)',
          borderRadius: '6px', padding: '12px',
          display: 'flex', flexDirection: 'column', gap: '8px',
        },
      },
        React.createElement('div', { style: { fontWeight: '600', fontSize: '13px', color: 'var(--dsh-cron-success, #2a2)' } },
          '💰 ' + T('digest.costTitle')
        ),
        React.createElement('div', { className: 'dsh-cron-hint' }, T('digest.costHint')),
        opt.loading ? React.createElement('div', { className: 'dsh-cron-hint' }, T('digest.costRunning')) :
          opt.error ? React.createElement('div', { className: 'dsh-cron-warn' }, opt.error) :
            list.length === 0 ? React.createElement('div', { className: 'dsh-cron-hint' }, T('digest.costEmpty')) :
              list.map((rec) => {
                const candidates = candidatesFor(rec);
                const selected = selectedFor(rec);
                const selKey = selected ? ((selected.provider || '') + '::' + selected.model) : '';
                const isTask = opt.taskId === rec.taskId;
                const result = isTask ? opt.result : null;
                const forecast = selected
                  ? (selected.projectedMonthlySavingsUsd !== null && selected.projectedMonthlySavingsUsd !== undefined
                    ? T('digest.costSavings', {
                      pct: selected.projectedSavingsPct !== null && selected.projectedSavingsPct !== undefined
                        ? selected.projectedSavingsPct
                        : '—',
                      usd: Number(selected.projectedMonthlySavingsUsd).toFixed(2),
                    })
                    : T('digest.costNoForecast'))
                  : '';
                return React.createElement('div', {
                  key: rec.taskId,
                  style: {
                    background: 'var(--dsw-alias-bg-base, #111)',
                    border: '1px solid var(--dsw-alias-border-l2, #222)',
                    borderRadius: '4px', padding: '8px',
                    display: 'flex', flexDirection: 'column', gap: '6px',
                  },
                },
                  React.createElement('div', { className: 'dsh-cron-sb' },
                    React.createElement('span', { style: { fontWeight: '600', fontSize: '12px' } }, rec.title || rec.taskId),
                    React.createElement('span', { className: 'dsh-cron-hint' },
                      T('digest.costSummary', {
                        runs: rec.runs,
                        rate: rec.successRatePct,
                        cost: Number(rec.monthlyCostUsd !== undefined ? rec.monthlyCostUsd : rec.costUsd || 0).toFixed(2),
                      }))
                  ),
                  candidates.length > 0 && React.createElement('div', { className: 'dsh-cron-row' },
                    React.createElement('select', {
                      value: selKey,
                      'aria-label': T('digest.costCandidate'),
                      onChange: (e) => setPicks((prev) => Object.assign({}, prev, { [rec.taskId]: e.target.value })),
                    }, ...candidates.map((c) => React.createElement('option', {
                      key: (c.provider || '') + '::' + c.model,
                      value: (c.provider || '') + '::' + c.model,
                    }, (c.provider ? c.provider + ' / ' : '') + c.model))),
                    React.createElement('button', {
                      type: 'button',
                      className: 'dsh-cron-btn-secondary',
                      disabled: Boolean(opt.busy) || !selected,
                      onClick: () => selected && onRunBenchmark(rec.taskId, selected.model, selected.provider, evaluate),
                    }, isTask && opt.busy ? T('digest.costRunning') : T('digest.costTest'))
                  ),
                  candidates.length > 0 && React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: evaluate,
                      onChange: (e) => setEvaluate(e.target.checked),
                    }),
                    React.createElement('span', null, T('digest.costEvaluate'))
                  ),
                  forecast && React.createElement('div', { className: 'dsh-cron-hint' }, forecast),
                  isTask && opt.benchmarkError && React.createElement('div', { className: 'dsh-cron-warn' }, opt.benchmarkError),
                  result && React.createElement('div', { className: 'dsh-cron-stack' },
                    React.createElement('div', { className: 'dsh-cron-hint' },
                      T('digest.costCompareTitle', {
                        task: result.taskTitle || rec.title,
                        from: result.currentModel || '—',
                        to: result.candidateModel || selected && selected.model || '—',
                      })),
                    result.aggregate && result.aggregate.savingsPct !== null && result.aggregate.savingsPct !== undefined && React.createElement('div', { className: 'dsh-cron-hint' },
                      T('digest.costSavings', {
                        pct: result.aggregate.savingsPct,
                        usd: Number(result.aggregate.monthlySavingsUsd || 0).toFixed(2),
                      })),
                    ...(result.samples || []).map((sample, idx) => React.createElement('div', { key: sample.runId || idx, className: 'dsh-cron-stack' },
                      React.createElement('div', { className: 'dsh-cron-hint' },
                        T('digest.costSample', {
                          n: idx + 1,
                          original: '$' + Number(sample.original && sample.original.costUsd || 0).toFixed(4),
                          candidate: '$' + Number(sample.candidate && sample.candidate.costUsd || 0).toFixed(4),
                          duration: sample.candidate && sample.candidate.durationMs !== undefined ? sample.candidate.durationMs : '—',
                        })),
                      React.createElement('div', { className: 'dsh-cron-grid2' },
                        React.createElement('div', null, ...cronPre(T('digest.costOriginal'), (sample.original && sample.original.output) || '—')),
                        React.createElement('div', null, ...cronPre(T('digest.costResult'), (sample.candidate && (sample.candidate.error || sample.candidate.output)) || '—'))
                      ),
                      sample.equivalence && React.createElement('div', { className: 'dsh-cron-hint' },
                        T('digest.costEquivalence', { score: sample.equivalence.score, comment: sample.equivalence.comment || '' }))
                    )),
                    React.createElement('div', { className: 'dsh-cron-row' },
                      React.createElement('button', {
                        type: 'button',
                        className: 'dsh-cron-btn-primary',
                        disabled: Boolean(opt.busy) || Boolean(opt.applied),
                        onClick: () => onApplyCostModel(rec.taskId, result.candidateModel || selected && selected.model, result.candidateProvider || selected && selected.provider),
                      }, T('digest.costApply')),
                      opt.applied && React.createElement('span', { className: 'dsh-cron-hint' }, opt.applied)
                    )
                  )
                );
              })
      );
    }

    function renderAnalyticsDigestModal({ isOpen, onClose, digestData, isLoading, periodDays, onSelectPeriod, onSendTelegram, sendStatus, costOpt, onRunBenchmark, onApplyCostModel, t }) {
      if (!isOpen) return null;

      const digest = digestData || {
        totalRuns: 0,
        successfulRuns: 0,
        failedRuns: 0,
        successRate: 100,
        totalTokens: 0,
        totalCostUsd: 0,
        healedCount: 0,
        activeTasksCount: 0,
        pausedTasksCount: 0,
        topUnstableTasks: [],
        topExpensiveTasks: []
      };

      const copyMarkdown = () => {
        if (!digestData) return;
        const text = [
          '# ' + (T_KEY(t, 'digest.modalTitle')),
          'Period: Last ' + (periodDays || 7) + ' days',
          'Total Runs: ' + digest.totalRuns + ' (' + digest.successRate + '% SR)',
          'Tokens: ' + digest.totalTokens + ' (~$' + digest.totalCostUsd + ' USD)',
          'Active Tasks: ' + digest.activeTasksCount + ' active / ' + digest.pausedTasksCount + ' paused'
        ].join(String.fromCharCode(10));
        navigator.clipboard.writeText(text).catch((err) => { console.debug?.("[dsh-cron] copy skipped", err); });
      };

      return React.createElement('div', {
        className: 'dsh-cron-modal-overlay',
        onClick: onClose
      },
        React.createElement('div', {
          className: 'dsh-cron-modal dsh-cron-modal-digest',
          role: 'dialog',
          'aria-modal': 'true',
          onClick: (e) => e.stopPropagation()
        },
          // Header
          React.createElement('div', {
            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 18px', borderBottom: '1px solid var(--dsw-alias-border-l2, #333)', background: 'var(--dsw-alias-bg-layer-2, #111)' }
          },
            React.createElement('div', { className: 'dsh-cron-fx dsh-cron-g10' },
              React.createElement('span', { style: { fontSize: '20px' } }, '📊'),
              React.createElement('div', null,
                React.createElement('div', { style: { fontWeight: '600', fontSize: '15px', color: 'var(--dsw-alias-label-primary, #fff)' } },
                  T_KEY(t, 'digest.modalTitle')
                ),
                React.createElement('div', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary, #888)', marginTop: '2px' } },
                  (T_KEY(t, 'digest.buttonTitle')) + ' · ' + (periodDays || 7) + 'd'
                )
              )
            ),
            React.createElement('div', { className: 'dsh-cron-fx dsh-cron-g8' },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                style: { padding: '4px 10px', fontSize: '12px', fontWeight: periodDays === 7 ? '600' : '400', background: periodDays === 7 ? 'var(--dsw-alias-bg-layer-3, #222)' : 'transparent' },
                onClick: () => onSelectPeriod && onSelectPeriod(7)
              }, T_KEY(t, 'digest.period7')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                style: { padding: '4px 10px', fontSize: '12px', fontWeight: periodDays === 30 ? '600' : '400', background: periodDays === 30 ? 'var(--dsw-alias-bg-layer-3, #222)' : 'transparent' },
                onClick: () => onSelectPeriod && onSelectPeriod(30)
              }, T_KEY(t, 'digest.period30')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-icon-btn',
                onClick: onClose,
                style: { marginLeft: '8px' }
              }, React.createElement('span', null, '✕'))
            )
          ),

          // Body
          React.createElement('div', {
            style: { padding: '16px 18px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }
          },
            isLoading ? React.createElement('div', { style: { padding: '30px', textAlign: 'center', color: 'var(--dsw-alias-label-secondary, #888)' } }, 'Loading digest metrics...') : React.createElement(React.Fragment, null,
              // KPI Grid
              (() => {
                const renderKpi = (label, val, sub, subCol) => React.createElement('div', { style: { background: 'var(--dsw-alias-bg-layer-2, #111)', border: '1px solid var(--dsw-alias-border-l2, #333)', borderRadius: '6px', padding: '10px 12px' } },
                  React.createElement('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary, #888)' } }, label),
                  React.createElement('div', { style: { fontSize: '18px', fontWeight: '700', color: 'var(--dsw-alias-label-primary, #fff)', marginTop: '4px' } }, val),
                  React.createElement('div', { style: { fontSize: '11px', color: subCol || 'var(--dsw-alias-label-secondary, #888)', marginTop: '2px' } }, sub)
                );
                return React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' } },
                  renderKpi(T_KEY(t, 'digest.executions'), digest.totalRuns, digest.successRate + '% SR', digest.successRate >= 90 ? 'var(--dsh-cron-success, #2a2)' : 'var(--dsh-cron-warning, #fa0)'),
                  renderKpi(T_KEY(t, 'digest.tokens'), Number(digest.totalTokens || 0).toLocaleString(), 'LLM prompt+out'),
                  renderKpi(T_KEY(t, 'digest.cost'), '$' + Number(digest.totalCostUsd || 0).toFixed(4), 'USD estimated'),
                  renderKpi(T_KEY(t, 'digest.fleet'), digest.activeTasksCount, digest.pausedTasksCount + ' paused')
                );
              })(),

              // Unstable TasksUnstable Tasks
              React.createElement('div', { style: { background: 'var(--dsw-alias-bg-layer-2, #111)', border: '1px solid var(--dsw-alias-border-l2, #333)', borderRadius: '6px', padding: '12px' } },
                React.createElement('div', { style: { fontWeight: '600', fontSize: '13px', color: 'var(--dsh-cron-warning, #fa0)', marginBottom: '8px' } },
                  '⚠️ ' + (T_KEY(t, 'digest.unstableTitle'))
                ),
                (digest.topUnstableTasks && digest.topUnstableTasks.length > 0) ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  digest.topUnstableTasks.map((tItem, idx) => React.createElement('div', {
                    key: tItem.id || idx,
                    style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', padding: '6px 8px', background: 'var(--dsw-alias-bg-base, #111)', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-l2, #222)' }
                  },
                    React.createElement('span', { style: { fontFamily: 'monospace' } }, (idx + 1) + '. ' + (tItem.name || tItem.id)),
                    React.createElement('span', { style: { color: 'var(--dsh-cron-danger, #e33)', fontWeight: '600' } },
                      tItem.failures + ' fail (' + tItem.successRate + '% SR)'
                    )
                  ))
                ) : React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #888)' } }, '✓ All tasks healthy — 0 failures in window!')
              ),

              // Expensive Tasks
              React.createElement('div', { style: { background: 'var(--dsw-alias-bg-layer-2, #111)', border: '1px solid var(--dsw-alias-border-l2, #333)', borderRadius: '6px', padding: '12px' } },
                React.createElement('div', { style: { fontWeight: '600', fontSize: '13px', color: 'var(--dsh-cron-info, #4af)', marginBottom: '8px' } },
                  '💰 ' + (T_KEY(t, 'digest.expensiveTitle'))
                ),
                (digest.topExpensiveTasks && digest.topExpensiveTasks.length > 0) ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  digest.topExpensiveTasks.map((tItem, idx) => React.createElement('div', {
                    key: tItem.id || idx,
                    style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', padding: '6px 8px', background: 'var(--dsw-alias-bg-base, #111)', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-l2, #222)' }
                  },
                    React.createElement('span', { style: { fontFamily: 'monospace' } }, (idx + 1) + '. ' + (tItem.name || tItem.id)),
                    React.createElement('span', { style: { color: 'var(--dsw-alias-label-primary, #ddd)' } },
                      Number(tItem.tokens || 0).toLocaleString() + ' tok ($' + Number(tItem.costUsd || 0).toFixed(4) + ')'
                    )
                  ))
                ) : React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #888)' } }, 'No significant token consumption recorded.')
              ),

              // Cost Optimization (#537)
              React.createElement(CostAdvisorBlock, {
                T: (key, vars) => T_KEY(t, key, vars),
                costOpt,
                onRunBenchmark,
                onApplyCostModel,
              })
            )
          ),

          // Footer
          React.createElement('div', {
            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--dsw-alias-border-l2, #333)', background: 'var(--dsw-alias-bg-layer-2, #111)' }
          },
            React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #888)' } },
              sendStatus || ''
            ),
            React.createElement('div', { style: { display: 'flex', gap: '8px' } },
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-secondary',
                onClick: copyMarkdown,
                style: { padding: '6px 14px', fontSize: '12px' }
              }, T_KEY(t, 'digest.copyMarkdown')),
              React.createElement('button', {
                type: 'button',
                className: 'dsh-cron-btn-primary',
                onClick: onSendTelegram,
                style: { padding: '6px 14px', fontSize: '12px' }
              }, T_KEY(t, 'digest.sendTelegram'))
            )
          )
        )
      );
    }
