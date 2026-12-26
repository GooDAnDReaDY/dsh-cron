                formType === 'ssh' && React.createElement('div', { className: 'dsh-cron-form-row' },
                  React.createElement('div', { className: 'dsh-cron-form-group' },
                    React.createElement('label', null, K('form.sshProfileLabel')),
                    React.createElement('input', {
                      value: formSshProfileId,
                      placeholder: 'prod-web',
                      onChange: (e) => setFormSshProfileId(e.target.value)
                    }),
                    React.createElement('div', { className: 'dsh-cron-hint' }, K('form.sshProfileHint'))
                  ),
                  React.createElement('div', { className: 'dsh-cron-form-group' },
                    React.createElement('label', null, K('form.sshTargetLabel')),
                    React.createElement('input', {
                      value: formSshTarget,
                      placeholder: 'user@example.com',
                      onChange: (e) => setFormSshTarget(e.target.value)
                    }),
                    React.createElement('input', {
                      style: { marginTop: '6px' },
                      value: formSshKeyPath,
                      placeholder: '~/.ssh/id_ed25519',
                      onChange: (e) => setFormSshKeyPath(e.target.value)
                    })
                  )
                ),
                formType === 'docker' && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', null, K('form.dockerImageLabel')),
                  React.createElement('input', {
                    required: true,
                    value: formDockerImage,
                    placeholder: 'alpine:3.20',
                    onChange: (e) => setFormDockerImage(e.target.value)
                  })
                ),
                formType === 'skill' && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', null, K('form.skillNameLabel')),
                  React.createElement('input', {
                    value: formSkillName,
                    placeholder: 'gitea',
                    onChange: (e) => setFormSkillName(e.target.value)
                  })
                ),
                formType === 'workflow' && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', null, K('form.workflowNameLabel')),
                  React.createElement('input', {
                    value: formWorkflowName,
                    placeholder: 'nightly-release',
                    onChange: (e) => setFormWorkflowName(e.target.value)
                  })
                ),
                (formType === 'node' || formType === 'python') && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', null, formType === 'node' ? 'Node.js binary (optional)' : 'Python interpreter (optional)'),
                  React.createElement('input', {
                    value: formType === 'node' ? formNodePath : formPythonPath,
                    placeholder: formType === 'node' ? 'auto' : '.venv/bin/python',
                    onChange: (e) => (formType === 'node' ? setFormNodePath(e.target.value) : setFormPythonPath(e.target.value))
                  })
                ),
                !AGENT_FORM_TYPES.includes(formType) && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', null, K('form.envLabel')),
                  React.createElement('textarea', {
                    rows: 3,
                    style: { fontFamily: 'monospace', fontSize: '12.5px' },
                    value: formEnv,
                    placeholder: K('form.envPlaceholder'),
                    onChange: (e) => setFormEnv(e.target.value)
                  }),
                  React.createElement('div', { className: 'dsh-cron-hint' }, K('form.envHint'))
                ),
                React.createElement('div', { className: 'dsh-cron-form-row' },
                  React.createElement('div', { className: 'dsh-cron-form-group' },
                    React.createElement('label', null, K('form.cwdLabel')),
                    React.createElement('input', {
                      value: formCwd,
                      placeholder: '/srv/app',
                      onChange: (e) => setFormCwd(e.target.value)
                    })
                  ),
                  React.createElement('div', { className: 'dsh-cron-form-group' },
                    React.createElement('label', null, K('form.workspaceLabel')),
                    React.createElement('input', {
                      value: formWorkspaceId,
                      onChange: (e) => setFormWorkspaceId(e.target.value)
                    })
                  )
                ),
                AGENT_FORM_TYPES.includes(formType) && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formWorktree,
                      onChange: (e) => setFormWorktree(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.worktreeLabel'))
                  ),
                  formWorktree && React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginLeft: '24px', marginTop: '6px' } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formKeepWorktree,
                      onChange: (e) => setFormKeepWorktree(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.keepWorktreeLabel'))
                  ),
                  React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginLeft: formWorktree ? '24px' : '0px', marginTop: '6px' } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formCaptureGitDiff,
                      onChange: (e) => setFormCaptureGitDiff(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.captureGitDiffLabel'))
                  )
                ),
                formType !== 'http' && React.createElement('div', { className: 'dsh-cron-form-group' },
                  React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } },
                    React.createElement('label', { style: { margin: 0 } }, AGENT_FORM_TYPES.includes(formType) ? K('form.promptLabelLlm') : K('form.promptLabelScript')),
                    (selectedTaskMeta && selectedTaskMeta.promptHistory && selectedTaskMeta.promptHistory.length > 0) ? React.createElement('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                      React.createElement('span', {
                        style: { fontSize: '11px', padding: '1px 6px', borderRadius: '4px', background: 'var(--dsw-alias-bg-layer-3, #222)', color: 'var(--dsh-cron-info, #4af)', border: '1px solid var(--dsw-alias-border-l2, #333)' }
                      }, 'v' + (selectedTaskMeta.promptVersion || 1) + ' (' + (selectedTaskMeta.promptHistory[selectedTaskMeta.promptHistory.length - 1]?.successRate !== undefined ? Math.round(selectedTaskMeta.promptHistory[selectedTaskMeta.promptHistory.length - 1].successRate * 100) : 100) + '% SR)'),
                      React.createElement('select', {
                        style: { fontSize: '11px', padding: '1px 4px', background: 'var(--dsw-alias-bg-base, #111)', color: 'var(--dsw-alias-label-primary, #ddd)', border: '1px solid var(--dsw-alias-border-l2, #333)', borderRadius: '4px' },
                        onChange: (e) => {
                          const targetV = Number(e.target.value);
                          const entry = selectedTaskMeta.promptHistory.find((rev) => rev.version === targetV);
                          if (entry && entry.prompt) {
                            setFormPrompt(entry.prompt);
                          }
                        }
                      },
                        selectedTaskMeta.promptHistory.map((rev) => React.createElement('option', { key: rev.version, value: rev.version }, 'v' + rev.version + ' (' + Math.round((rev.successRate || 1) * 100) + '%)'))
                      )
                    ) : null
                  ),
                  React.createElement('textarea', {
                    required: true,
                    rows: 9,
                    style: { fontFamily: 'monospace', fontSize: '12.5px', lineHeight: '1.45' },
                    value: formPrompt,
                    placeholder: AGENT_FORM_TYPES.includes(formType)
                      ? K('form.promptPlaceholderLlm')
                      : formType === 'docker'
                        ? 'python -V'
                        : formType === 'ssh'
                          ? 'uname -a'
                          : formType === 'node'
                            ? 'console.log("hello")'
                            : formType === 'python'
                              ? 'print("hello")'
                              : K('form.promptPlaceholderScript'),
                    onChange: (e) => setFormPrompt(e.target.value)
                  })
                ),
                React.createElement('div', {
                  style: {
                    background: 'var(--dsw-alias-bg-layer-3, color-mix(in srgb, var(--dsw-alias-label-primary) 2%, transparent))',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: '8px',
                    padding: '12px 14px',
                    marginBottom: '16px'
                  }
                },
                  React.createElement('div', { style: { fontWeight: 500, fontSize: '13px', color: 'var(--dsw-alias-label-primary, #eee)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' } },
                    React.createElement('span', { className: 'dsh-cron-info-ico', ...iconHtml(ICON_TELEGRAM) }),
                    K('form.notifyTitle')
                  ),
                  React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginBottom: formNotifyTelegram ? '8px' : '0' } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formNotifyTelegram,
                      onChange: (e) => setFormNotifyTelegram(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.notifyTelegram'))
                  ),
                  (formNotifyTelegram || formChannels.length > 0) && React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginLeft: '24px', marginTop: '6px' } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formOnlyOnFailure,
                      onChange: (e) => setFormOnlyOnFailure(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.notifyOnlyFailure'))
                  ),
                  React.createElement('div', { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l2)' } },
                    React.createElement('div', { style: { fontWeight: 500, fontSize: '12.5px', color: 'var(--dsw-alias-label-secondary, #aaa)', marginBottom: '8px' } }, K('form.channelsTitle')),
                    React.createElement('div', { className: 'dsh-cron-channel-grid' },
                      ...DELIVERY_CHANNELS.map((id) => React.createElement('label', { key: id, className: 'dsh-cron-checkbox-row' },
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: formChannels.indexOf(id) >= 0,
                          onChange: (e) => {
                            setFormChannels((prev) => {
                              const set = new Set(prev);
                              if (e.target.checked) set.add(id); else set.delete(id);
                              return DELIVERY_CHANNELS.filter((c) => set.has(c));
                            });
                          }
                        }),
                        React.createElement('span', null, K(CHANNEL_LABEL_KEYS[id]))
                      ))
                    ),
                    React.createElement('div', { className: 'dsh-cron-hint', style: { marginTop: '6px' } }, K('form.channelsHint'))
                  ),
                  React.createElement('div', { className: 'dsh-cron-form-group', style: { marginTop: '12px', marginBottom: 0 } },
                    React.createElement('label', null, K('form.templateLabel')),
                    React.createElement('input', {
                      type: 'text',
                      value: formTemplate,
                      placeholder: K('form.templatePlaceholder'),
                      onChange: (e) => setFormTemplate(e.target.value)
                    }),
                    React.createElement('div', { className: 'dsh-cron-hint' }, K('form.templateHint'))
                  ),
                  // #44: output-producing runtimes may stay silent by rule.
                  !AGENT_FORM_TYPES.includes(formType) && React.createElement('div', { className: 'dsh-cron-form-group', style: { marginTop: '12px', marginBottom: 0 } },
                    React.createElement('label', null, K('form.silentRuleLabel')),
                    React.createElement('input', {
                      type: 'text',
                      value: formSilentRule,
                      placeholder: K('form.silentRulePlaceholder'),
                      onChange: (e) => setFormSilentRule(e.target.value)
                    }),
                    React.createElement('div', { className: 'dsh-cron-hint' }, K('form.silentRuleHint'))
                  ),
                  showSemanticDiff && React.createElement('div', { className: 'dsh-cron-form-group', style: { marginTop: '12px', marginBottom: 0 } },
                    React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                      React.createElement('input', {
                        type: 'checkbox',
                        checked: formSemanticDiffEnabled,
                        onChange: (e) => setFormSemanticDiffEnabled(e.target.checked)
                      }),
                      React.createElement('span', null, K('form.semanticDiffLabel'))
                    ),
                    formSemanticDiffEnabled && React.createElement('div', { className: 'dsh-cron-row', style: { marginTop: '6px' } },
                      React.createElement('select', {
                        value: formSemanticDiffThreshold,
                        onChange: (e) => setFormSemanticDiffThreshold(e.target.value)
                      },
                        React.createElement('option', { value: 'material' }, K('form.semanticDiffMaterial')),
                        React.createElement('option', { value: 'any' }, K('form.semanticDiffAny'))
                      ),
                      React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: formSemanticDiffIgnoreTs,
                          onChange: (e) => setFormSemanticDiffIgnoreTs(e.target.checked)
                        }),
                        React.createElement('span', null, K('form.semanticDiffIgnoreTs'))
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-hint' }, K('form.semanticDiffHint'))
                  ),
                  React.createElement('div', { className: 'dsh-cron-row', style: { marginTop: '8px', alignItems: 'flex-end' } },
                    React.createElement('div', { className: 'dsh-cron-form-group', style: { marginBottom: 0, flex: 1 } },
                      React.createElement('label', null, K('form.escalationNotifyLabel')),
                      React.createElement('input', {
                        type: 'number',
                        min: 1,
                        value: formEscalationNotify,
                        onChange: (e) => setFormEscalationNotify(e.target.value)
                      }),
                      React.createElement('div', { className: 'dsh-cron-hint' }, K('form.escalationNotifyHint'))
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group', style: { marginBottom: 0, flex: 1 } },
                      React.createElement('label', null, K('form.escalationUrgentLabel')),
                      React.createElement('input', {
                        type: 'number',
                        min: 1,
                        value: formEscalationUrgent,
                        placeholder: '—',
                        onChange: (e) => setFormEscalationUrgent(e.target.value)
                      })
                    )
                  ),
                  React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginTop: '6px' } },
                    React.createElement('input', {
                      type: 'checkbox',
                      checked: formEscalationRecovery,
                      onChange: (e) => setFormEscalationRecovery(e.target.checked)
                    }),
                    React.createElement('span', null, K('form.escalationRecoveryLabel'))
                  )
                ),
                
                  // Reliability, Heartbeat & Self-Healing section
                  React.createElement('div', {
                    style: {
                      marginTop: '16px',
                      paddingTop: '14px',
                      borderTop: '1px solid var(--dsw-alias-border-l2)'
                    }
                  },
                    React.createElement('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '10px' } }, K('form.reliabilityTitle')),
                    React.createElement('div', { className: 'dsh-cron-grid2' },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.preflightLabel')),
                        React.createElement('select', {
                          value: formPreflightType,
                          onChange: (e) => setFormPreflightType(e.target.value)
                        },
                          React.createElement('option', { value: 'none' }, K('form.preflightNone')),
                          React.createElement('option', { value: 'http' }, K('form.preflightHttp')),
                          React.createElement('option', { value: 'shell' }, K('form.preflightShell')),
                          React.createElement('option', { value: 'disk' }, K('form.preflightDisk'))
                        )
                      ),
                      formPreflightType !== 'none' && React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.preflightTargetLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formPreflightTarget,
                          placeholder: K('form.preflightTargetPlaceholder'),
                          onChange: (e) => setFormPreflightTarget(e.target.value)
                        })
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-grid2' },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.heartbeatIntervalLabel')),
                        React.createElement('input', {
                          type: 'number',
                          value: formHeartbeatIntervalSeconds,
                          min: 0,
                          onChange: (e) => setFormHeartbeatIntervalSeconds(Number(e.target.value))
                        })
                      ),
                      formHeartbeatIntervalSeconds > 0 && React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.gracePeriodLabel')),
                        React.createElement('input', {
                          type: 'number',
                          value: formGracePeriodSeconds,
                          min: 1,
                          onChange: (e) => setFormGracePeriodSeconds(Number(e.target.value))
                        })
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-grid2' },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.priorityLabel')),
                        React.createElement('input', {
                          type: 'number',
                          value: formPriority,
                          min: 1,
                          max: 10,
                          onChange: (e) => setFormPriority(Number(e.target.value))
                        })
                      ),
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.concurrencyGroupLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formConcurrencyGroup,
                          onChange: (e) => setFormConcurrencyGroup(e.target.value)
                        })
                      )
                    ),
                                                            React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.workWindowHoursLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formWorkWindowHours,
                        placeholder: K('form.workWindowHoursPlaceholder'),
                        onChange: (e) => setFormWorkWindowHours(e.target.value)
                      })
                    ),
                    formWorkWindowHours.trim() && React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.workWindowPolicyLabel')),
                      React.createElement('select', {
                        value: formWorkWindowPolicy,
                        onChange: (e) => setFormWorkWindowPolicy(e.target.value)
                      },
                        React.createElement('option', { value: 'skip' }, K('form.workWindowPolicySkip')),
                        React.createElement('option', { value: 'defer' }, K('form.workWindowPolicyDefer'))
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.timeBoxMinutesLabel')),
                      React.createElement('input', {
                        type: 'number',
                        min: 0,
                        value: formTimeBoxMinutes,
                        onChange: (e) => setFormTimeBoxMinutes(parseInt(e.target.value, 10) || 0)
                      })
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.wakeTriggerTypeLabel')),
                      React.createElement('select', {
                        value: formWakeTriggerType,
                        onChange: (e) => setFormWakeTriggerType(e.target.value)
                      },
                        React.createElement('option', { value: 'none' }, K('form.wakeTriggerTypeNone')),
                        React.createElement('option', { value: 'file_count' }, K('form.wakeTriggerTypeFileCount')),
                        React.createElement('option', { value: 'marker_file' }, K('form.wakeTriggerTypeMarkerFile')),
                        React.createElement('option', { value: 'process_exit' }, K('form.wakeTriggerTypeProcessExit'))
                      )
                    ),
                    formWakeTriggerType !== 'none' && React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.wakeTriggerPathLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formWakeTriggerPath,
                        placeholder: K('form.wakeTriggerPathPlaceholder'),
                        onChange: (e) => setFormWakeTriggerPath(e.target.value)
                      })
                    ),
                    formWakeTriggerType === 'file_count' && React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.wakeTriggerMinCountLabel')),
                      React.createElement('input', {
                        type: 'number',
                        min: 1,
                        value: formWakeTriggerMinCount,
                        onChange: (e) => setFormWakeTriggerMinCount(parseInt(e.target.value, 10) || 1)
                      })
                    ),
                    (formWakeTriggerType === 'marker_file' || formWakeTriggerType === 'process_exit') && React.createElement('div', { className: 'dsh-cron-form-group dsh-cron-form-checkbox' },
                      React.createElement('label', null,
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: formWakeTriggerConsume,
                          onChange: (e) => setFormWakeTriggerConsume(e.target.checked)
                        }),
                        React.createElement('span', null, K('form.wakeTriggerConsumeLabel'))
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.writeScopesLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formWriteScopes,
                        placeholder: K('form.writeScopesPlaceholder'),
                        onChange: (e) => setFormWriteScopes(e.target.value)
                      })
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.inputHashPathsLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formInputHashPaths,
                        placeholder: K('form.inputHashPathsPlaceholder'),
                        onChange: (e) => setFormInputHashPaths(e.target.value)
                      })
                    ),
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' } },
                      React.createElement('input', {
                        type: 'checkbox',
                        id: 'formSkipIfUnchangedCheckbox',
                        checked: formSkipIfUnchanged,
                        onChange: (e) => setFormSkipIfUnchanged(e.target.checked)
                      }),
                      React.createElement('label', { htmlFor: 'formSkipIfUnchangedCheckbox', style: { margin: 0, cursor: 'pointer', fontSize: '13px' } },
                        K('form.skipIfUnchangedLabel')
                      )
                    ),
                    React.createElement('div', { className: 'dsh-cron-form-group' },
                      React.createElement('label', null, K('form.selfHealingLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formSelfHealingCommand,
                        placeholder: K('form.selfHealingPlaceholder'),
                        onChange: (e) => setFormSelfHealingCommand(e.target.value)
                      })
                    ),
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' } },
                      React.createElement('input', {
                        type: 'checkbox',
                        id: 'formAutoDiagnoseCheckbox',
                        checked: formAutoDiagnose,
                        onChange: (e) => setFormAutoDiagnose(e.target.checked)
                      }),
                      React.createElement('label', { htmlFor: 'formAutoDiagnoseCheckbox', style: { margin: 0, fontSize: '12.5px', cursor: 'pointer' } }, K('form.autoDiagnoseLabel'))
                    )
                  ),
                  // Chaining & DAG section (#137, #328)
                  React.createElement('div', {
                    style: {
                      marginTop: '16px',
                      paddingTop: '14px',
                      borderTop: '1px solid var(--dsw-alias-border-l2)'
                    }
                  },
                    React.createElement('div', { style: { fontWeight: '600', fontSize: '13px', marginBottom: '10px' } }, '⛓️ ' + K('form.chainingTitle')),
                    React.createElement('div', { className: 'dsh-cron-grid2' },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.onSuccessLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formOnSuccess,
                          placeholder: 'task-build, task-test',
                          onChange: (e) => setFormOnSuccess(e.target.value)
                        }),
                        React.createElement('div', { className: 'dsh-cron-hint' }, K('form.onSuccessHint'))
                      ),
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.onFailureLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formOnFailure,
                          placeholder: 'task-alert',
                          onChange: (e) => setFormOnFailure(e.target.value)
                        }),
                        React.createElement('div', { className: 'dsh-cron-hint' }, K('form.onFailureHint'))
                      )
                    ),
                    React.createElement('div', { style: { display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '10px', marginTop: '8px' } },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.dependsOnLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formDependsOn,
                          placeholder: 'task-build, task-lint',
                          onChange: (e) => setFormDependsOn(e.target.value)
                        }),
                        React.createElement('div', { className: 'dsh-cron-hint' }, K('form.dependsOnHint'))
                      ),
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.joinPolicyLabel')),
                        React.createElement('select', {
                          value: formJoinPolicy,
                          onChange: (e) => setFormJoinPolicy(e.target.value)
                        },
                          React.createElement('option', { value: 'all_success' }, K('form.joinPolicyAll')),
                          React.createElement('option', { value: 'any_success' }, K('form.joinPolicyAny'))
                        )
                      )
                    ),
                    // Decision Nodes fallback task (#352)
                    React.createElement('div', { className: 'dsh-cron-form-group', style: { marginTop: '8px' } },
                      React.createElement('label', null, K('form.elseTaskLabel')),
                      React.createElement('input', {
                        type: 'text',
                        value: formElseTask || '',
                        placeholder: K('form.elseTaskPlaceholder'),
                        onChange: (e) => setFormElseTask(e.target.value)
                      }),
                      React.createElement('div', { className: 'dsh-cron-hint' }, K('form.elseTaskHint'))
                    ),
                    // GitOps selection metadata (#539)
                    React.createElement('div', { className: 'dsh-cron-grid2', style: { marginTop: '8px' } },
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', null, K('form.tagsLabel')),
                        React.createElement('input', {
                          type: 'text',
                          value: formTags,
                          placeholder: K('form.tagsPlaceholder'),
                          onChange: (e) => setFormTags(e.target.value)
                        }),
                        React.createElement('div', { className: 'dsh-cron-hint' }, K('form.tagsHint'))
                      ),
                      React.createElement('div', { className: 'dsh-cron-form-group' },
                        React.createElement('label', { className: 'dsh-cron-checkbox-row', style: { marginTop: '22px' } },
                          React.createElement('input', {
                            type: 'checkbox',
                            checked: Boolean(formSyncToRepo),
                            onChange: (e) => setFormSyncToRepo(e.target.checked)
                          }),
                          React.createElement('span', null, K('form.syncToRepoLabel'))
                        ),
                        React.createElement('div', { className: 'dsh-cron-hint' }, K('form.syncToRepoHint'))
                      )
                    ),
                    // Self-Healing Doctor toggle (#353)
                    React.createElement('div', { className: 'dsh-cron-form-group', style: { marginTop: '8px' } },
                      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } },
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: Boolean(formAutoHeal),
                          onChange: (e) => setFormAutoHeal(e.target.checked)
                        }),
                        React.createElement('span', { style: { fontWeight: '600' } }, '🩺 ' + K('form.autoHealLabel'))
                      ),
                      React.createElement('div', { className: 'dsh-cron-hint' }, K('form.autoHealHint'))
                    ),
                    React.createElement('div', { style: { marginTop: '12px', padding: '10px', background: 'var(--dsw-alias-bg-layer-2)', borderRadius: '6px' } },
                      React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: '500' } },
                        React.createElement('input', {
                          type: 'checkbox',
                          checked: formAdaptiveEnabled,
                          onChange: (e) => setFormAdaptiveEnabled(e.target.checked)
                        }),
                        K('form.adaptiveEnabled')
                      ),
                      React.createElement('div', { className: 'dsh-cron-hint', style: { marginLeft: '24px' } }, K('form.adaptiveHint')),
                      formAdaptiveEnabled && React.createElement('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '8px', marginTop: '8px', marginLeft: '24px' } },
                        React.createElement('div', null,
                          React.createElement('label', { style: { fontSize: '11px' } }, 'Min'),
                          React.createElement('input', { type: 'text', value: formAdaptiveMinInterval, placeholder: '5m', onChange: (e) => setFormAdaptiveMinInterval(e.target.value) })
                        ),
                        React.createElement('div', null,
                          React.createElement('label', { style: { fontSize: '11px' } }, 'Max'),
                          React.createElement('input', { type: 'text', value: formAdaptiveMaxInterval, placeholder: '2h', onChange: (e) => setFormAdaptiveMaxInterval(e.target.value) })
                        ),
                        React.createElement('div', null,
                          React.createElement('label', { style: { fontSize: '11px' } }, 'Factor'),
                          React.createElement('input', { type: 'number', step: '0.1', value: formAdaptiveBackoffFactor, placeholder: '1.5', onChange: (e) => setFormAdaptiveBackoffFactor(e.target.value) })
                        ),
                        React.createElement('div', null,
                          React.createElement('label', { style: { fontSize: '11px' } }, 'Idle Runs'),
                          React.createElement('input', { type: 'number', value: formAdaptiveIdleThreshold, placeholder: '3', onChange: (e) => setFormAdaptiveIdleThreshold(e.target.value) })
                        )
                      )
                    )
                  ),
                selectedTaskMeta && React.createElement('div', {
                  style: {
                    background: 'var(--dsw-alias-bg-layer-3, color-mix(in srgb, var(--dsw-alias-label-primary) 3%, transparent))',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    fontSize: '12.5px',
                    color: 'var(--dsw-alias-label-secondary, #999)',
                    marginBottom: '16px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }
                },
                  React.createElement('div', null,
                    React.createElement('span', null, K('form.nextRunLabel')),
                    React.createElement('strong', { style: { color: 'var(--dsw-alias-label-primary, #eee)' } }, selectedTaskMeta.nextRunAt ? new Date(selectedTaskMeta.nextRunAt).toLocaleString() : K('form.notScheduled'))
                  ),
                  React.createElement('button', {
                    type: 'button',
                    className: 'dsh-cron-btn-secondary',
                    style: { padding: '4px 10px', fontSize: '12px' },
                    onClick: async () => {
                      await handleRunNow(selectedTaskMeta.id);
                      if (formId) loadTaskHistory(formId);
                    }
                  }, K('actions.runNow'))
                ),
                React.createElement('div', { className: 'dsh-cron-modal-foot' },
                  React.createElement('button', {
                    type: 'button',
                    className: 'dsh-cron-btn-secondary',
                    onClick: closeManualModalWithConfirm
                  }, K('modal.cancel')),
                  React.createElement('button', {
                    type: 'submit',
                    className: 'dsh-cron-btn-primary'
                  }, formId ? K('modal.save') : K('modal.create'))
                )
              )
          )
        ),


        // Dry Run simulation modal
