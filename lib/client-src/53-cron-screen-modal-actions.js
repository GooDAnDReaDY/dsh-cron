      const openSettingsModal = async () => {
        setTestStatus(null);
        setSettingsLoaded(false);
        setSettingsLoadError('');
        setSettingsModalOpen(true);
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/settings');
          if (data && data.ok && data.settings) {
            setSettingsBotToken(data.settings.botToken || '');
            setSettingsChatId(data.settings.chatId || '');
            setSettingsNotifyGlobal(Boolean(data.settings.notifyTelegram));
            setSettingsOnlyOnFailureGlobal(Boolean(data.settings.onlyOnFailure));
            setSettingsKanbanUrl(data.settings.kanbanBaseUrl || 'http://127.0.0.1:3000');
            setSettingsDelivery(pickDeliverySettings(data.settings));
            setSettingsHasDefault(Boolean(data.settings.hasDefaultCredentials));
            setSettingsHasCustomBotToken(Boolean(data.settings.hasCustomBotToken));
            setSettingsLoaded(true);
          } else {
            setSettingsLoadError((data && data.error) || ('HTTP ' + (res && res.status)));
          }
        } catch (err) {
          console.debug('[dsh-cron] settings fetch failed', err);
          setSettingsLoadError((err && err.message) || String(err));
        }
      };

      const handleSaveSettings = async (e) => {
        e.preventDefault();
        if (!settingsLoaded) return;
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({
              botToken: settingsBotToken,
              chatId: settingsChatId,
              notifyTelegram: settingsNotifyGlobal,
              onlyOnFailure: settingsOnlyOnFailureGlobal,
              kanbanBaseUrl: settingsKanbanUrl,
            }, settingsDelivery))
          });
          if (data && data.ok) {
            setSettingsModalOpen(false);
          } else {
            alert(K('settings.saveError', { error: (data && data.error) || K('settings.saveErrorUnknown') }));
          }
        } catch (err) {
          alert(K('settings.saveError', { error: err.message }));
        }
      };

      /**
       * Update one delivery setting without dropping the rest of the object.
       * `undefined` removes the key so the server default applies again; an
       * empty string is kept so a text field can be cleared on purpose.
       */
      const updateDelivery = (key, value) => {
        setSettingsDelivery((prev) => {
          const next = Object.assign({}, prev);
          if (value === undefined) delete next[key];
          else next[key] = value;
          return next;
        });
      };

      /** Per-channel template overrides live in a nested map on the server. */
      const updateChannelTemplate = (channelId, value) => {
        setSettingsDelivery((prev) => {
          const templates = Object.assign({}, prev.channelTemplates || {});
          if (value && value.trim()) templates[channelId] = value;
          else delete templates[channelId];
          return Object.assign({}, prev, { channelTemplates: templates });
        });
      };

      const toggleDeliverySection = (key) => {
        setSettingsSections((prev) => Object.assign({}, prev, { [key]: !prev[key] }));
      };

      const handleTestTelegram = async () => {        setTestStatus({ loading: true, message: K('settings.sending') });
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/telegram/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              botToken: settingsBotToken,
              chatId: settingsChatId
            })
          });
          if (data && data.ok) {
            setTestStatus({ loading: false, success: true, message: K('settings.testOk') });
          } else {
            setTestStatus({ loading: false, success: false, message: K('settings.testFail', { error: (data && data.error) || '' }) });
          }
        } catch (err) {
          setTestStatus({ loading: false, success: false, message: K('settings.testFail', { error: err.message }) });
        }
      };

      const openManualModal = (preset) => {
        setDropdownOpen(false);
        if (distillAbortRef.current) {
          try { distillAbortRef.current.abort(); } catch (_e) { noteSuppressed('distill.abort', _e); }
          distillAbortRef.current = null;
        }
        setDistillBusy(false);
        setDistillWarnings([]);
        setDistillError('');
        setTaskStateData(null);
        setStateEditing(false);
        setStateError('');
        setFormId(null);
        setSelectedTaskMeta(null);
        setFormType('llm');
        setFormDelivery('isolated');
        setFormNotifyTelegram(false);
        setFormChannels([]);
        setFormTemplate('');
        setFormOnlyOnFailure(false);
        setFormSemanticDiffEnabled(false);
        setFormSemanticDiffThreshold('material');
        setFormSemanticDiffIgnoreTs(true);
        setFormEscalationNotify(1);
        setFormEscalationUrgent('');
        setFormEscalationRecovery(false);
        setFormTimeoutSeconds(1800);
        setFormOverlapPolicy('skip');
        setFormKanbanMode('none');
        setFormTimezone('');
        setFormMisfirePolicy('skip');
        setFormMaxRetries(0);
        setFormPermissionPreset('default');
        setFormAgentPreset('');
          setFormTargetSessionId('');
          setFormTargetSessionReset('never');
        setFormEnv('');
        setFormCwd('');
        setFormWorkspaceId('');
        setFormWorktree(false);
        setFormKeepWorktree(false);
        setFormCaptureGitDiff(false);
        setFormHttpMethod('GET');
        setFormHttpUrl('');
        setFormHttpHeaders('');
        setFormHttpBody('');
        setFormSshProfileId('');
        setFormSshTarget('');
        setFormSshKeyPath('');
        setFormDockerImage('');
        setFormNodePath('');
        setFormPythonPath('');
        setFormSkillName('');
        setFormWorkflowName('');
        // Audit 2026-11-29: these were never reset, so a fresh "manual" form
        // silently inherited chaining/reliability values from the previously
        // edited task and submitted them into the new task.
        setFormOnSuccess('');
        setFormOnFailure('');
        setFormTags('');
        setFormSyncToRepo(false);
        setFormElseTask('');
        setFormAutoHeal(false);
        setFormSessionTitle('');
        setFormHeartbeatIntervalSeconds(0);
        setFormGracePeriodSeconds(300);
        setFormPreflightType('none');
        setFormPreflightTarget('');
        setFormPriority(5);
        setFormConcurrencyGroup('default');
        setFormWorkWindowHours('');
        setFormWorkWindowPolicy('skip');
        setFormTimeBoxMinutes(0);
        setFormWakeTriggerType('none');
        setFormWakeTriggerPath('');
        setFormWakeTriggerMinCount(1);
        setFormWakeTriggerConsume(true);
        setFormWriteScopes('');
        setFormInputHashPaths('');
        setFormSkipIfUnchanged(false);
        setFormSelfHealingCommand('');
        setFormAutoDiagnose(false);
        setSchedulePreviewRuns(null);
        // Reset before the preset branch, so a recipe keeps what it sets.
        setFormReasoningEffort('');
        setFormFallbackModel('');
        setFormSilentRule('');
        setFormInspectOnFailure(false);
        setFormRequireApproval(false);
        setFormDependsOn('');
        setFormJoinPolicy('all_success');
        setFormAdaptiveEnabled(false);
        setFormAdaptiveMinInterval('5m');
        setFormAdaptiveMaxInterval('2h');
        setFormAdaptiveBackoffFactor('1.5');
        setFormAdaptiveIdleThreshold('3');
        if (preset) {
          setFormTitle(preset.title || '');
          setFormSchedule(preset.schedule || '');
          setFormPrompt(preset.prompt || '');
          // #48: a recipe preset also carries its runtime and delivery shape.
          if (preset.type) setFormType(preset.type);
          if (Array.isArray(preset.channels) && preset.channels.length) setFormChannels(preset.channels.filter((c) => DELIVERY_CHANNELS.includes(c)));
          if (preset.silentRule !== undefined) setFormSilentRule(preset.silentRule || '');
          if (preset.fallbackModel !== undefined) setFormFallbackModel(preset.fallbackModel || '');
          if (preset.inspectOnFailure !== undefined) setFormInspectOnFailure(Boolean(preset.inspectOnFailure));
          if (preset.requireApproval !== undefined) setFormRequireApproval(Boolean(preset.requireApproval));
          if (preset.targetSessionId) setFormTargetSessionId(String(preset.targetSessionId));
          if (Array.isArray(preset.dependsOn) && preset.dependsOn.length) setFormDependsOn(preset.dependsOn.filter(Boolean).join(', '));
          setFormOnlyOnFailure(Boolean(preset.onlyOnFailure));
          setFormProvider(defaultModelInfo?.provider || '');
          setFormModel(defaultModelInfo?.model || '');
          if (defaultModelInfo?.provider) loadModels(defaultModelInfo.provider);
        } else {
          setFormTitle('');
          setFormSchedule('0 9 * * 1-5');
          setFormPrompt('');
          setFormProvider(defaultModelInfo?.provider || '');
          setFormModel(defaultModelInfo?.model || '');
          if (defaultModelInfo?.provider) loadModels(defaultModelInfo.provider);
        }
        initialFormSnapshotRef.current = JSON.stringify({
          title: String((preset && preset.title) || '').trim(),
          schedule: String((preset && preset.schedule) || (preset ? '' : '0 9 * * 1-5')).trim(),
          type: String((preset && preset.type) || 'llm'),
          prompt: String((preset && preset.prompt) || '').trim(),
          provider: String(defaultModelInfo?.provider || ''),
          model: String(defaultModelInfo?.model || ''),
          reasoningEffort: '',
          fallbackModel: String((preset && preset.fallbackModel) || '').trim(),
          silentRule: String((preset && preset.silentRule) || '').trim(),
          inspectOnFailure: Boolean(preset && preset.inspectOnFailure),
          requireApproval: Boolean(preset && preset.requireApproval),
          delivery: 'isolated',
          notifyTelegram: false,
          channels: Array.isArray(preset && preset.channels) ? [...preset.channels].filter((c) => DELIVERY_CHANNELS.includes(c)).sort() : [],
          template: '',
          onlyOnFailure: Boolean(preset && preset.onlyOnFailure),
          semanticDiffEnabled: false,
          semanticDiffThreshold: 'material',
          semanticDiffIgnoreTimestamps: true,
          escalationNotify: '1',
          escalationUrgent: '',
          escalationRecovery: false,
          timeoutSeconds: 1800,
          overlapPolicy: 'skip',
          kanbanMode: 'none',
          onSuccess: '',
          onFailure: '',
          tags: '',
          syncToRepo: false,
          heartbeatIntervalSeconds: 0,
          gracePeriodSeconds: 300,
          preflightType: 'none',
          preflightTarget: '',
          priority: 5,
          concurrencyGroup: 'default',
          selfHealingCommand: '',
          autoDiagnose: false,
          elseTask: '',
          autoHeal: false,
          sessionTitle: '',
          workWindowHours: '',
          workWindowPolicy: 'skip',
          timeBoxMinutes: 0,
          wakeTriggerType: 'none',
          wakeTriggerPath: '',
          wakeTriggerMinCount: 1,
          wakeTriggerConsume: true,
          writeScopes: '',
          inputHashPaths: '',
          skipIfUnchanged: false,
          dependsOn: Array.isArray(preset && preset.dependsOn) ? preset.dependsOn.filter(Boolean).join(', ') : '',
          joinPolicy: 'all_success',
          adaptiveEnabled: false,
          adaptiveMinInterval: '5m',
          adaptiveMaxInterval: '2h',
          adaptiveBackoffFactor: '1.5',
          adaptiveIdleThreshold: '3',
          timezone: '',
          misfirePolicy: 'skip',
          maxRetries: 0,
          permissionPreset: 'default',
          agentPreset: '',
          sessionTitle: '',
          targetSessionId: String((preset && preset.targetSessionId) || '').trim(),
          targetSessionReset: 'never',
          env: '',
          cwd: '',
          workspaceId: '',
          worktree: false,
          keepWorktree: false,
          captureGitDiff: false,
          httpMethod: 'GET',
          httpUrl: '',
          httpHttpHeaders: '',
          httpBody: '',
          sshProfileId: '',
          sshTarget: '',
          sshKeyPath: '',
          dockerImage: '',
          nodePath: '',
          pythonPath: '',
          skillName: '',
          workflowName: '',
        });
        setManualModalOpen(true);
      };

      React.useEffect(() => {
        const checkPreset = () => {
          if (!pendingTaskPreset) return;
          const p = pendingTaskPreset;
          pendingTaskPreset = null;
          openManualModal(p);
        };
        checkPreset();
        const onPreset = (ev) => {
          if (ev && ev.detail) openManualModal(ev.detail);
          else checkPreset();
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('dsh-cron:preset', onPreset);
          return () => {
            try { window.removeEventListener('dsh-cron:preset', onPreset); } catch (_e) { noteSuppressed('preset.listener-cleanup', _e); }
          };
        }
      }, [tasks]);

      const handleRetryDelivery = async (taskId, runId) => {
        setRetryingDeliveryId(runId);
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/retry-delivery', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ runId }),
          });
          if (data && data.ok) {
            await loadTaskHistory(taskId);
          } else {
            alert(data?.error || 'Failed to retry delivery');
          }
        } catch (e) {
          alert(e.message || 'Error retrying delivery');
        } finally {
          setRetryingDeliveryId(null);
        }
      };

      const handleApplyDoctorFix = async (taskId, fix) => {
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/doctor/apply', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fix }),
          });
          if (data && data.ok) { alert('Doctor fix applied successfully! Task code updated.'); await loadTaskHistory(taskId); await fetchTasks(); }
          else { alert(data?.error || 'Failed to apply doctor fix'); }
        } catch (e) { alert(e.message || 'Error applying doctor fix'); }
      };

      const handleRevertDoctorFix = async (taskId) => {
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/doctor/revert', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
          });
          if (data && data.ok) { alert('Reverted to previous version successfully!'); await loadTaskHistory(taskId); await fetchTasks(); }
          else { alert(data?.error || 'Failed to revert doctor fix'); }
        } catch (e) { alert(e.message || 'Error reverting doctor fix'); }
      };



      const handleResolveUncertain = async (taskId, runId, resolution) => {
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/resolve-uncertain', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ runId, resolution }),
          });
          if (data && data.ok) {
            await loadTaskHistory(taskId);
          } else {
            alert(data?.error || 'Failed to resolve uncertain run');
          }
        } catch (e) {
          alert(e.message || 'Error resolving uncertain run');
        }
      };

      const loadTaskHistory = async (taskId) => {
        setHistoryLoading(true);
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/history');
          if (data.ok) {
            setTaskHistory(data.history || []);
          }
        } catch (e) {
          console.error('[dsh-cron] history load failed:', e);
        } finally {
          setHistoryLoading(false);
        }
      };

      const openEditModal = (task, overrides = {}) => {
        setDropdownOpen(false);
        initialFormSnapshotRef.current = null;
        if (distillAbortRef.current) {
          try { distillAbortRef.current.abort(); } catch (_e) { noteSuppressed('distill.abort', _e); }
          distillAbortRef.current = null;
        }
        setDistillBusy(false);
        setDistillWarnings([]);
        setDistillError('');
        setTaskStateData(null);
        setStateEditing(false);
        setStateError('');
        setFormId(task.id);
        setSelectedTaskMeta(task);
        setModalTab('params');
        setFormTitle(task.title || '');
        setFormSchedule(task.schedule || '');
        setFormType(task.type || 'llm');
        setFormPrompt(overrides.prompt !== undefined ? overrides.prompt : (task.prompt || ''));
        setFormProvider(task.provider || '');
        setFormModel(task.model || '');
        setFormReasoningEffort(task.reasoningEffort || '');
        setFormFallbackModel(task.fallbackModel || '');
        setFormSilentRule(task.silentRule || '');
        setFormInspectOnFailure(Boolean(task.inspectOnFailure));
        setFormRequireApproval(Boolean(task.requireApproval));
        setFormDelivery(task.delivery || 'isolated');
        setFormNotifyTelegram(Boolean(task.notifyTelegram));
        setFormChannels(Array.isArray(task.channels) ? task.channels.filter((c) => DELIVERY_CHANNELS.includes(c)) : []);
        setFormTemplate(task.template || '');
        setFormOnlyOnFailure(Boolean(task.onlyOnFailure));
        setFormSemanticDiffEnabled(Boolean(task.semanticDiff && task.semanticDiff.enabled));
        setFormSemanticDiffThreshold(task.semanticDiff && task.semanticDiff.threshold === 'any' ? 'any' : 'material');
        setFormSemanticDiffIgnoreTs(!(task.semanticDiff && task.semanticDiff.ignoreTimestamps === false));
        setFormEscalationNotify(task.escalation && task.escalation.notifyAfterFailures ? task.escalation.notifyAfterFailures : 1);
        setFormEscalationUrgent(task.escalation && task.escalation.urgentAfterFailures ? String(task.escalation.urgentAfterFailures) : '');
        setFormEscalationRecovery(Boolean(task.escalation && task.escalation.notifyOnRecovery));
        setFormTimeoutSeconds(task.timeoutSeconds !== undefined ? task.timeoutSeconds : 1800);
        setFormOverlapPolicy(task.overlapPolicy || 'skip');
        setFormKanbanMode(task.kanbanMode || 'none');
        setFormOnSuccess(task.onSuccess || '');
        setFormOnFailure(task.onFailure || '');
        setFormTags(Array.isArray(task.tags) ? task.tags.join(', ') : (task.tags || ''));
        setFormSyncToRepo(Boolean(task.syncToRepo));
        setFormElseTask(task.elseTask || '');
        setFormAutoHeal(Boolean(task.autoHeal));
        setFormDependsOn(Array.isArray(task.dependsOn) ? task.dependsOn.join(', ') : (task.dependsOn || ''));
        setFormJoinPolicy(task.joinPolicy || 'all_success');
        setFormAdaptiveEnabled(Boolean(task.adaptive?.enabled));
        setFormAdaptiveMinInterval(task.adaptive?.minInterval || '5m');
        setFormAdaptiveMaxInterval(task.adaptive?.maxInterval || '2h');
        setFormAdaptiveBackoffFactor(String(task.adaptive?.backoffFactor || '1.5'));
        setFormAdaptiveIdleThreshold(String(task.adaptive?.idleRunsThreshold || '3'));
        setFormHeartbeatIntervalSeconds(task.heartbeatIntervalSeconds || 0);
        setFormGracePeriodSeconds(task.gracePeriodSeconds || 300);
        setFormPreflightType(task.preflightType || 'none');
        setFormPreflightTarget(task.preflightTarget || '');
        setFormPriority(task.priority !== undefined ? task.priority : 5);
        setFormConcurrencyGroup(task.concurrencyGroup || 'default');
        const _ww = task.workWindow || {};
        setFormWorkWindowHours(_ww.hours || '');
        setFormWorkWindowPolicy(_ww.outsidePolicy || 'skip');
        setFormTimeBoxMinutes(Number(task.timeBoxMinutes) || 0);
        const _wt = task.wakeTrigger || {};
        setFormWakeTriggerType(_wt.enabled && _wt.type ? _wt.type : 'none');
        setFormWakeTriggerPath(_wt.markerPath || _wt.path || _wt.pidFile || '');
        setFormWakeTriggerMinCount(_wt.minCount || 1);
        setFormWakeTriggerConsume(_wt.consumeMarker !== false);
        setFormWriteScopes(Array.isArray(task.writeScopes) ? task.writeScopes.join('\n') : (task.writeScopes || ''));
        setFormInputHashPaths(Array.isArray(task.inputHashPaths) ? task.inputHashPaths.join('\n') : (task.inputHashPaths || ''));
        setFormSkipIfUnchanged(Boolean(task.skipIfUnchanged));
        setFormSelfHealingCommand(task.selfHealingCommand || '');
        setFormAutoDiagnose(Boolean(task.autoDiagnose));
        setSchedulePreviewRuns(null);
        setFormTimezone(task.timezone || '');
        setFormMisfirePolicy(task.misfirePolicy || 'skip');
        setFormMaxRetries(task.maxRetries !== undefined ? task.maxRetries : 0);
        setFormPermissionPreset(task.permissionPreset === 'full' ? 'danger-full-access' : (task.permissionPreset || 'default'));
        setFormAgentPreset(task.agentPreset || '');
        setFormSessionTitle(task.sessionTitle || '');
        setFormTargetSessionId(task.targetSessionId || '');
        setFormTargetSessionReset(task.targetSessionReset || 'never');
        setFormEnv(formatEnvText(task.env));
        setFormCwd(task.cwd || '');
        setFormWorkspaceId(task.workspaceId || '');
        setFormWorktree(Boolean(task.worktree));
        setFormKeepWorktree(Boolean(task.keepWorktree));
        setFormCaptureGitDiff(task.captureGitDiff !== undefined ? Boolean(task.captureGitDiff) : Boolean(task.worktree));
        setFormHttpMethod(task.httpMethod || 'GET');
        setFormHttpUrl(task.httpUrl || '');
        setFormHttpHeaders(typeof task.httpHeaders === 'string' ? task.httpHeaders : (task.httpHeaders ? JSON.stringify(task.httpHeaders) : ''));
        setFormHttpBody(task.httpBody || '');
        setFormSshProfileId(task.sshProfileId || '');
        setFormSshTarget(task.sshTarget || '');
        setFormSshKeyPath(task.sshKeyPath || '');
        setFormDockerImage(task.dockerImage || '');
        setFormNodePath(task.nodePath || '');
        setFormPythonPath(task.pythonPath || '');
        setFormSkillName(task.skillName || '');
        setFormWorkflowName(task.workflowName || '');
        if (task.provider) loadModels(task.provider);
        else if (defaultModelInfo?.provider) loadModels(defaultModelInfo.provider);
        loadTaskHistory(task.id);
        setManualModalOpen(true);
      };

      const failState = (err) => setStateError(K('state.failed', { error: (err && err.message) || String(err || '') }));
      const loadTaskState = async (taskId) => {
        setStateBusy(true); setStateError('');
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/state');
          if (data && data.ok) { setTaskStateData(data); setStateJson(JSON.stringify(data.state || {}, null, 2)); }
          else failState(data && data.error);
        } catch (err) { failState(err); } finally { setStateBusy(false); }
      };
      const saveTaskState = async (taskId, method, body) => {
        setStateBusy(true); setStateError('');
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/state', {
            method,
            ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
          });
          if (data && data.ok) {
            setTaskStateData(data);
            setStateJson(JSON.stringify(data.state || {}, null, 2));
            setStateEditing(false);
            return;
          }
          failState(data && data.error);
        } catch (err) { failState(err); } finally { setStateBusy(false); }
      };
      const handleSaveTaskState = async (taskId) => {
        let parsed;
        try {
          parsed = JSON.parse(stateJson);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(K('state.mustBeObject'));
        } catch (err) {
          setStateError(K('state.invalidJson', { error: (err && err.message) || String(err) }));
          return;
        }
        await saveTaskState(taskId, 'PUT', { state: parsed });
      };
      const handleResetTaskState = async (taskId) => {
        if (typeof confirm === 'function' && !confirm(K('state.resetConfirm'))) return;
        await saveTaskState(taskId, 'DELETE');
      };
      const cancelDistill = () => {
        try { if (distillAbortRef.current) distillAbortRef.current.abort(); } catch (_e) { noteSuppressed('distill.abort', _e); }
        distillAbortRef.current = null;
        setDistillBusy(false);
      };
      const handleDistillFromSession = async () => {
        const sessionId = String(formTargetSessionId || '').trim();
        if (!sessionId || distillBusy) return;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        distillAbortRef.current = controller;
        setDistillBusy(true); setDistillError(''); setDistillWarnings([]);
        try {
          const { data } = await fetchJsonWithTimeout(
            '/dsh-cron/sessions/' + encodeURIComponent(sessionId) + '/distill',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{"maxMessages":30}',
              ...(controller ? { signal: controller.signal } : {}),
            },
            45000,
          );
          if (!data || !data.ok || !data.draft) {
            setDistillError(K('distill.failed', { error: (data && data.error) || '' }));
            return;
          }
          const d = data.draft;
          if (d.name) setFormTitle(d.name);
          if (d.schedule) setFormSchedule(d.schedule);
          if (d.prompt) setFormPrompt(d.prompt);
          if (d.type === 'script' || d.runtime === 'script') setFormType('script');
          else if (d.type === 'llm' || d.runtime === 'agent') setFormType('llm');
          if (d.workspaceId !== undefined) setFormWorkspaceId(d.workspaceId || '');
          if (d.cwd !== undefined) setFormCwd(d.cwd || '');
          if (d.preflightType) setFormPreflightType(d.preflightType);
          if (d.preflightTarget !== undefined) setFormPreflightTarget(d.preflightTarget || '');
          setDistillWarnings(Array.isArray(d.warnings) ? d.warnings : []);
        } catch (err) {
          setDistillError(controller && controller.signal && controller.signal.aborted
            ? K('distill.cancelled')
            : K('distill.failed', { error: (err && err.message) || String(err) }));
        } finally {
          if (distillAbortRef.current === controller) distillAbortRef.current = null;
          setDistillBusy(false);
        }
      };

      const loadDiff = async (taskId, fromId, toId) => {
        setDiffModal((p) => ({ ...p, l: true, e: '' }));
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/runs/diff?from=' + encodeURIComponent(fromId) + '&to=' + encodeURIComponent(toId));
          if (data && data.ok) setDiffModal((p) => ({ ...p, l: false, d: data }));
          else setDiffModal((p) => ({ ...p, l: false, d: null, e: (data && data.error) || K('diff.failed', { error: '' }) }));
        } catch (err) {
          setDiffModal((p) => ({ ...p, l: false, d: null, e: K('diff.failed', { error: (err && err.message) || String(err) }) }));
        }
      };
      const openDiff = (taskId, runs, runId) => {
        const list = Array.isArray(runs) ? runs : [];
        const idx = list.findIndex((r) => r && r.id === runId);
        const toRun = idx >= 0 ? list[idx] : list[0];
        if (!toRun) return;
        const fromRun = (idx >= 0 ? list[idx + 1] : list[1]) || list.find((r) => r && r.id !== toRun.id);
        const fromId = fromRun ? fromRun.id : '';
        setDiffModal({ o: true, f: fromId, t: toRun.id, d: null, l: false, e: '' });
        if (fromId) loadDiff(taskId, fromId, toRun.id);
      };
      const changeDiff = (taskId, field, value) => {
        const next = { ...diffModal, [field]: value, d: null, e: '' };
        setDiffModal(next);
        if (next.f && next.t) loadDiff(taskId, next.f, next.t);
      };
      const openReplay = (taskObj, run) => {
        if (!run || !run.id) return;
        let payload = '{}';
        if (run.inputSnapshot) { try { payload = JSON.stringify(run.inputSnapshot, null, 2); } catch (err) { noteSuppressed('replay.snapshot', err); } }
        setReplayModal({ o: true, rid: run.id, p: (taskObj && taskObj.prompt) || '', pl: payload, b: false, res: null, e: '', ap: false });
      };
      const runReplay = async (taskId) => {
        if (replayModal.b) return;
        let snap = null;
        try {
          const parsed = JSON.parse(replayModal.pl || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(K('replay.payloadObject'));
          if (Object.keys(parsed).length) snap = parsed;
        } catch (err) {
          setReplayModal((p) => ({ ...p, e: K('replay.invalidPayload', { error: (err && err.message) || String(err) }) }));
          return;
        }
        setReplayModal((p) => ({ ...p, b: true, e: '', res: null, ap: false }));
        try {
          const body = { overrides: { prompt: replayModal.p, ...(snap ? { inputSnapshot: snap } : {}) } };
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/runs/' + encodeURIComponent(replayModal.rid) + '/replay',
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 70000);
          if (data && data.ok) setReplayModal((p) => ({ ...p, b: false, res: data }));
          else setReplayModal((p) => ({ ...p, b: false, e: (data && data.error) || K('replay.failed', { error: '' }) }));
        } catch (err) {
          setReplayModal((p) => ({ ...p, b: false, e: K('replay.failed', { error: (err && err.message) || String(err) }) }));
        }
      };
      const applyReplay = async (taskId) => {
        if (!String(replayModal.p || '').trim()) { setReplayModal((p) => ({ ...p, e: K('replay.promptRequired') })); return; }
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId), {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: replayModal.p }),
          });
          if (data && data.ok) {
            setReplayModal((p) => ({ ...p, ap: true, e: '' }));
            if (data.task) setSelectedTaskMeta(data.task);
            fetchTasks();
          } else setReplayModal((p) => ({ ...p, e: (data && data.error) || K('replay.applyFailed') }));
        } catch (err) {
          setReplayModal((p) => ({ ...p, e: K('replay.applyFailed') + ': ' + ((err && err.message) || String(err)) }));
        }
      };

      const handleProviderChange = (e) => {
        const prov = e.target.value;
        setFormProvider(prov);
        setFormModel('');
        setFormReasoningEffort('');
        loadModels(prov);
      };

      const handleModelChange = (e) => {
        setFormModel(e.target.value);
        setFormReasoningEffort('');
      };

      const handleSaveManual = async (e) => {
        e.preventDefault();
        try {
          const isAgentType = AGENT_FORM_TYPES.includes(formType);
          const escalationNotify = Math.max(1, parseInt(formEscalationNotify, 10) || 1);
          const escalationUrgent = parseInt(formEscalationUrgent, 10);
          const escalationPayload = escalationNotify !== 1 || (Number.isFinite(escalationUrgent) && escalationUrgent > 0) || formEscalationRecovery
            ? {
              notifyAfterFailures: escalationNotify,
              ...(Number.isFinite(escalationUrgent) && escalationUrgent > 0 ? { urgentAfterFailures: Math.max(escalationNotify, escalationUrgent) } : {}),
              notifyOnRecovery: Boolean(formEscalationRecovery),
            }
            : null;
          const payload = {
            id: formId || undefined,
            status: selectedTaskMeta ? selectedTaskMeta.status : 'active',
            title: formTitle,
            schedule: formSchedule,
            prompt: formType === 'http' ? (formPrompt.trim() || formHttpUrl.trim()) : formPrompt,
            type: formType,
            delivery: formDelivery || 'isolated',
            provider: isAgentType ? (formProvider || undefined) : undefined,
            model: isAgentType ? (formModel || undefined) : undefined,
            reasoningEffort: isAgentType ? formReasoningEffort : undefined,
            fallbackModel: isAgentType ? (formFallbackModel.trim() || undefined) : undefined,
            silentRule: isAgentType ? undefined : formSilentRule.trim(),
            inspectOnFailure: isAgentType ? Boolean(formInspectOnFailure) : false,
            notifyTelegram: formNotifyTelegram,
            channels: formChannels,
            template: formTemplate.trim(),
            onlyOnFailure: formOnlyOnFailure,
            semanticDiff: formSemanticDiffEnabled ? { enabled: true, threshold: formSemanticDiffThreshold || 'material', ignoreTimestamps: Boolean(formSemanticDiffIgnoreTs) } : null,
            escalation: escalationPayload,
            timeoutSeconds: Number(formTimeoutSeconds) || 1800,
            overlapPolicy: formOverlapPolicy,
            timezone: formTimezone.trim(),
            misfirePolicy: formMisfirePolicy,
            maxRetries: Number(formMaxRetries) || 0,
            permissionPreset: isAgentType ? formPermissionPreset : 'default',
            agentPreset: formAgentPreset.trim() || undefined,
            sessionTitle: formSessionTitle.trim() || undefined,
            targetSessionId: formTargetSessionId.trim() || undefined,
            targetSessionReset: formTargetSessionReset || 'never',
            kanbanMode: formKanbanMode,
            onSuccess: formOnSuccess.trim() || undefined,
            onFailure: formOnFailure.trim() || undefined,
            tags: formTags.trim() ? formTags.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean) : [],
            syncToRepo: Boolean(formSyncToRepo),
            elseTask: formElseTask.trim() || undefined,
            autoHeal: Boolean(formAutoHeal),
            dependsOn: formDependsOn.trim() ? formDependsOn.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean) : undefined,
            joinPolicy: formJoinPolicy || 'all_success',
            adaptive: formAdaptiveEnabled ? { enabled: true, minInterval: formAdaptiveMinInterval || '5m', maxInterval: formAdaptiveMaxInterval || '2h', backoffFactor: Number(formAdaptiveBackoffFactor) || 1.5, idleRunsThreshold: Number(formAdaptiveIdleThreshold) || 3 } : null,
            heartbeatIntervalSeconds: Number(formHeartbeatIntervalSeconds) || 0,
            gracePeriodSeconds: Number(formGracePeriodSeconds) || 300,
            preflightType: formPreflightType || 'none',
            preflightTarget: formPreflightTarget.trim() || undefined,
            priority: Number(formPriority) || 5,
            concurrencyGroup: formConcurrencyGroup.trim() || 'default',
                                    workWindow: formWorkWindowHours.trim() ? {
              enabled: true,
              hours: formWorkWindowHours.trim(),
              outsidePolicy: formWorkWindowPolicy,
            } : null,
            timeBoxMinutes: Number(formTimeBoxMinutes) > 0 ? Number(formTimeBoxMinutes) : undefined,
            wakeTrigger: formWakeTriggerType && formWakeTriggerType !== 'none' ? {
              enabled: true,
              type: formWakeTriggerType,
              path: formWakeTriggerType === 'file_count' ? formWakeTriggerPath.trim() : undefined,
              minCount: formWakeTriggerType === 'file_count' ? (Number(formWakeTriggerMinCount) || 1) : undefined,
              markerPath: formWakeTriggerType === 'marker_file' ? formWakeTriggerPath.trim() : undefined,
              pidFile: formWakeTriggerType === 'process_exit' ? formWakeTriggerPath.trim() : undefined,
              consumeMarker: Boolean(formWakeTriggerConsume),
            } : null,
            writeScopes: formWriteScopes ? formWriteScopes.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) : [],
            inputHashPaths: formInputHashPaths ? formInputHashPaths.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) : [],
            skipIfUnchanged: Boolean(formSkipIfUnchanged),
            selfHealingCommand: formSelfHealingCommand.trim() || undefined,
            autoDiagnose: Boolean(formAutoDiagnose),
            requireApproval: Boolean(formRequireApproval),
            env: parseEnvText(formEnv),
            cwd: formCwd.trim(),
            workspaceId: formWorkspaceId.trim(),
            worktree: isAgentType ? Boolean(formWorktree) : false,
            keepWorktree: isAgentType ? Boolean(formKeepWorktree) : false,
            captureGitDiff: Boolean(formCaptureGitDiff),
            httpMethod: formHttpMethod,
            httpUrl: formHttpUrl.trim(),
            httpHeaders: formHttpHeaders.trim() || undefined,
            httpBody: formHttpBody,
            sshProfileId: formSshProfileId.trim(),
            sshTarget: formSshTarget.trim(),
            sshKeyPath: formSshKeyPath.trim(),
            dockerImage: formDockerImage.trim(),
            nodePath: formNodePath.trim(),
            pythonPath: formPythonPath.trim(),
            skillName: formSkillName.trim(),
            workflowName: formWorkflowName.trim(),
          };
          // Cross-origin hardening: every code-executing type needs the explicit
          // confirm header, which forged cross-site posts cannot attach (#86)
          const headers = { 'Content-Type': 'application/json' };
          const hasCodeExec = CODE_FORM_TYPES.includes(formType) ||
            Boolean(payload.command && payload.command.trim()) ||
            payload.preflightType === 'command' ||
            payload.preflightType === 'shell' ||
            Boolean(payload.preflightCommand && payload.preflightCommand.trim()) ||
            Boolean(payload.selfHealingCommand && payload.selfHealingCommand.trim());
          if (hasCodeExec) headers[SCRIPT_CONFIRM_HEADER] = 'script';
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/tasks', {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
          });
          if (!data.ok) { alert(data.error || K('settings.saveError', { error: '' })); return; }
          initialFormSnapshotRef.current = null;
          setManualModalOpen(false);
          fetchTasks();
        } catch (err) { alert(err.message); }
      };

