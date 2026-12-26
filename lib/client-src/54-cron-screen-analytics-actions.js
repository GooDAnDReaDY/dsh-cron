      /**
       * Analytics Digest & Schedule Timeline modal handlers (#330, #332, #333, GH #8)
       */
      /** Growth pack: render simulator conflicts and upcoming runs as text. */
      const simulatorLines = (data) => {
        const lines = [];
        const conflicts = data.conflicts || [];
        lines.push(conflicts.length === 0 ? K('sim.none') : K('sim.conflicts') + ': ' + conflicts.length);
        for (const c of conflicts) {
          lines.push('• ' + (c.type === 'scope-overlap' ? K('sim.scope') : K('sim.dup')) + ': ' + (c.titles || []).join(' + ') + (c.schedule ? ' (' + c.schedule + ')' : ''));
        }
        lines.push('', K('sim.next'));
        const occurrences = (data.occurrences || []).slice(0, 40);
        if (!occurrences.length) lines.push(K('sim.empty'));
        for (const o of occurrences) lines.push(new Date(o.at).toLocaleString() + ' — ' + o.title);
        return lines.join('\n');
      };

      /** Growth pack: open the schedule simulator and fetch the next 7 days. */
      const openSimulator = async () => {
        setSimulateOpen(true);
        setSimulateData(null);
        setSimulateBusy(true);
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/schedule/simulate?days=7&limit=20');
          setSimulateData(data && data.ok ? data : { ok: false, error: (data && data.error) || '' });
        } catch (err) {
          setSimulateData({ ok: false, error: err.message });
        } finally {
          setSimulateBusy(false);
        }
      };

      const loadCostOptimization = async (days) => {
        setCostOpt((prev) => Object.assign({}, prev, {
          loading: true, error: '', recommendations: [], taskId: '', model: '', provider: '', busy: false, result: null, benchmarkError: '', applied: '',
        }));
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/cost-advisor?days=' + encodeURIComponent(days));
          if (data && data.ok) {
            setCostOpt((prev) => Object.assign({}, prev, {
              loading: false, recommendations: data.recommendations || [], models: data.availableModels || [],
            }));
          } else {
            setCostOpt((prev) => Object.assign({}, prev, { loading: false, error: (data && data.error) || 'Cost advisor unavailable' }));
          }
        } catch (err) {
          setCostOpt((prev) => Object.assign({}, prev, { loading: false, error: (err && err.message) || String(err) }));
        }
      };

      const runCostBenchmark = async (taskId, model, provider, evaluateEquivalence) => {
        setCostOpt((prev) => Object.assign({}, prev, { taskId, model, provider, busy: true, result: null, benchmarkError: '', applied: '' }));
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId) + '/model-benchmark', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              candidateModel: model,
              ...(provider ? { candidateProvider: provider } : {}),
              sampleCount: 2,
              evaluateEquivalence: Boolean(evaluateEquivalence),
            }),
          }, 90000);
          if (data && data.ok) {
            setCostOpt((prev) => Object.assign({}, prev, { busy: false, result: data }));
          } else {
            setCostOpt((prev) => Object.assign({}, prev, {
              busy: false,
              benchmarkError: K('digest.costBenchmarkFailed', { error: (data && data.error) || '' }),
            }));
          }
        } catch (err) {
          setCostOpt((prev) => Object.assign({}, prev, {
            busy: false,
            benchmarkError: K('digest.costBenchmarkFailed', { error: (err && err.message) || String(err) }),
          }));
        }
      };

      const applyCostModel = async (taskId, model, provider) => {
        try {
          const { data } = await fetchJsonWithTimeout('/dsh-cron/tasks/' + encodeURIComponent(taskId), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, ...(provider ? { provider } : {}) }),
          });
          if (data && data.ok) {
            setCostOpt((prev) => Object.assign({}, prev, { applied: K('digest.costApplied', { model }), benchmarkError: '' }));
            if (data.task) setSelectedTaskMeta(data.task);
            fetchTasks();
          } else {
            setCostOpt((prev) => Object.assign({}, prev, {
              benchmarkError: K('digest.costApplyFailed', { error: (data && data.error) || '' }),
            }));
          }
        } catch (err) {
          setCostOpt((prev) => Object.assign({}, prev, {
            benchmarkError: K('digest.costApplyFailed', { error: (err && err.message) || String(err) }),
          }));
        }
      };

      const openAnalyticsDigest = async (days = 7) => {
        // A React click handler may pass its SyntheticEvent as the first
        // argument; never let that leak into state or JSON.stringify (#511).
        const requestedDays = Number(days);
        const effectiveDays = Number.isFinite(requestedDays) && requestedDays > 0 ? requestedDays : 7;
        setDigestOpen(true);
        setDigestLoading(true);
        setPeriodDays(effectiveDays);
        setSendStatus(null);
        loadCostOptimization(effectiveDays);
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/analytics?days=' + encodeURIComponent(effectiveDays));
          if (data && data.ok) {
            setDigestData(data.digest || null);
            setDigestMarkdown(data.markdown || '');
          }
        } catch (err) {
          console.debug('[dsh-cron] analytics digest fetch failed', err);
        } finally {
          setDigestLoading(false);
        }
      };

      const onSelectPeriod = async (days) => {
        setPeriodDays(days);
        await openAnalyticsDigest(days);
      };

      const onSendTelegram = async () => {
        setSendStatus('⏳ ' + (K('digest.sending') || 'Sending...'));
        try {
          const { res, data } = await fetchJsonWithTimeout('/dsh-cron/analytics', {
            method: 'POST',
            body: JSON.stringify({ days: periodDays })
          });
          if (data && data.ok) {
            const delivery = data.delivery || {};
            const error = (delivery.telegram && delivery.telegram.error) || (delivery.webhook && delivery.webhook.error) || '';
            const attempted = Boolean(delivery.telegram || delivery.webhook);
            if (attempted && !error) {
              setSendStatus('✅ ' + (K('digest.sent') || 'Sent!'));
            } else {
              const reason = error || '';
              setSendStatus(K('settings.testFail', { error: reason }));
            }
          } else {
            setSendStatus('❌ ' + (data?.error || 'Failed'));
          }
        } catch (err) {
          setSendStatus('❌ ' + (err.message || 'Error'));
        }
      };

      const openTimelineModal = async (tab = 'timeline') => {
        setTimelineOpen(true);
        setTimelineLoading(true);
        setTimelineTab(tab);
        try {
          const [timelineRes, heatmapRes] = await Promise.all([
            fetchJsonWithTimeout('/dsh-cron/schedule/timeline-24h?hours=24'),
            fetchJsonWithTimeout('/dsh-cron/analytics/heatmap')
          ]);
          if (timelineRes?.data?.ok && timelineRes?.data?.timeline) {
            setTimelineData(timelineRes.data.timeline);
          }
          if (heatmapRes?.data?.ok && heatmapRes?.data?.heatmap) {
            setHeatmapData(heatmapRes.data.heatmap);
          }
        } catch (err) {
          console.debug('[dsh-cron] timeline fetch failed', err);
        } finally {
          setTimelineLoading(false);
        }
      };

      const onSelectTimelineTab = (tab) => {
        setTimelineTab(tab);
      };
