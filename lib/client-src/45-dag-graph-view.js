    /**
     * Interactive Visual Chain Graph & Checkpoint Inspector (#334)
     * Pure CSS/SVG layout showing DAG steps, statuses, checkpoints and 1-click retry.
     */
    function parseChainTargets(raw) {
      if (!raw) return [];
      if (Array.isArray(raw)) return raw.filter((x) => typeof x === 'string' && x.trim().length > 0);
      if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      return [];
    }
    const sanitizeDependsOn = parseChainTargets;
    const sanitizeJoinPolicy = (raw) => (raw === 'any_success' ? 'any_success' : 'all_success');

    function buildTaskGraphModel(tasks = [], snapshots = [], focusTaskId = null) {
      const taskMap = new Map();
      for (const t of tasks) if (t?.id) taskMap.set(t.id, t);
      const snapMap = new Map();
      for (const s of snapshots) if (s?.stepTaskId) snapMap.set(s.stepTaskId, s);
      const nodes = [], edges = [];
      let hasFailure = false;
      for (const [id, task] of taskMap.entries()) {
        const snap = snapMap.get(id);
        let nodeStatus = 'pending', durationMs = 0, outputSnippet = '', retryCount = 0;
        if (snap) {
          nodeStatus = snap.status === 'completed' || snap.status === 'success' ? 'success' : 'failed';
          durationMs = snap.durationMs || 0;
          retryCount = snap.retryCount || 0;
          if (snap.output) outputSnippet = String(snap.output).slice(0, 200);
          if (nodeStatus === 'failed') hasFailure = true;
        } else if (task.status === 'running') {
          nodeStatus = 'running';
        }
        const deps = sanitizeDependsOn(task.dependsOn);
        const hasBranches = Array.isArray(task.branchRules) && task.branchRules.length > 0;
        nodes.push({
          id,
          title: task.title || id,
          type: task.type || 'prompt',
          status: nodeStatus,
          durationMs,
          retryCount,
          outputSnippet,
          isFocus: Boolean(focusTaskId && id === focusTaskId),
          isRetryable: nodeStatus === 'failed',
          isDecisionNode: hasBranches,
          branchRulesCount: hasBranches ? task.branchRules.length : 0,
          elseTask: task.elseTask || null,
          dependsOn: deps,
          joinPolicy: sanitizeJoinPolicy(task.joinPolicy)
        });
        for (const d of deps) edges.push({ from: d, to: id, type: 'dependsOn', label: task.joinPolicy === 'any_success' ? 'join:any' : 'join:all' });
        if (hasBranches) {
          for (const rule of task.branchRules) {
            if (rule && rule.targetTask) {
              edges.push({
                from: id,
                to: String(rule.targetTask).trim(),
                type: 'branch',
                label: rule.label || ('[if: ' + rule.field + ' ' + rule.operator + ' ' + (rule.value != null ? rule.value : '') + ']').trim(),
                condition: { field: rule.field, operator: rule.operator, value: rule.value }
              });
            }
          }
        }
        if (task.elseTask) {
          edges.push({
            from: id,
            to: String(task.elseTask).trim(),
            type: 'branch_else',
            label: '[else]',
            isElse: true
          });
        }
        if (!hasBranches) {
          for (const t of parseChainTargets(task.onSuccess)) edges.push({ from: id, to: t, type: 'onSuccess', label: 'onSuccess' });
        }
        for (const f of parseChainTargets(task.onFailure)) edges.push({ from: id, to: f, type: 'onFailure', label: 'onFailure' });
      }
      return { nodes, edges, hasFailure };
    }

    const DAG_NODE_W = 196;
    const DAG_NODE_H = 148;
    const DAG_GAP_X = 70;
    const DAG_GAP_Y = 26;
    const DAG_PORT_DEFS = [
      { id: 'success', labelKey: 'chainGraph.portSuccess' },
      { id: 'failure', labelKey: 'chainGraph.portFailure' },
      { id: 'branch', labelKey: 'chainGraph.portBranch' },
      { id: 'depends', labelKey: 'chainGraph.portDepends' },
    ];

    function dagRules(raw) {
      if (!Array.isArray(raw)) return [];
      return raw.filter((r) => r && r.targetTask && r.field).map((r) => {
        const rule = {
          field: String(r.field).trim(),
          operator: String(r.operator || 'equals').trim().toLowerCase(),
          value: r.value !== undefined ? r.value : '',
          targetTask: String(r.targetTask).trim(),
        };
        if (r.label) rule.label = String(r.label);
        return rule;
      });
    }

    function cloneDagTasks(tasks) {
      return (Array.isArray(tasks) ? tasks : []).filter((t) => t && t.id).map((task) => ({
        ...task,
        onSuccess: parseChainTargets(task.onSuccess),
        onFailure: parseChainTargets(task.onFailure),
        dependsOn: parseChainTargets(task.dependsOn),
        branchRules: dagRules(task.branchRules),
        elseTask: String(task.elseTask || '').trim(),
        joinPolicy: sanitizeJoinPolicy(task.joinPolicy),
      }));
    }

    function dagFields(task) {
      return {
        onSuccess: parseChainTargets(task.onSuccess),
        onFailure: parseChainTargets(task.onFailure),
        dependsOn: parseChainTargets(task.dependsOn),
        joinPolicy: sanitizeJoinPolicy(task.joinPolicy),
        branchRules: dagRules(task.branchRules),
        elseTask: String(task.elseTask || '').trim(),
      };
    }

    function dagEditableSnapshot(task) {
      return JSON.stringify(dagFields(task));
    }

    function dagUpdatePayload(task) {
      return Object.assign({ taskId: task.id }, dagFields(task));
    }

    function dagEdgesFromTasks(tasks, allowedIds) {
      const edges = [];
      const allow = allowedIds || null;
      const add = (from, to, type, label, extra) => {
        if (!from || !to) return;
        if (allow && (!allow.has(from) || !allow.has(to))) return;
        edges.push(Object.assign({ from, to, type, label, key: edges.length + ':' + from + ':' + type + ':' + to }, extra || {}));
      };
      for (const task of tasks) {
        if (!task || !task.id) continue;
        for (const dep of parseChainTargets(task.dependsOn)) add(dep, task.id, 'dependsOn', task.joinPolicy === 'any_success' ? 'join:any' : 'join:all');
        for (const rule of dagRules(task.branchRules)) add(task.id, rule.targetTask, 'branch', rule.label || ('[if: ' + rule.field + ' ' + rule.operator + ' ' + (rule.value != null ? rule.value : '') + ']'), { condition: { field: rule.field, operator: rule.operator, value: rule.value } });
        if (task.elseTask) add(task.id, String(task.elseTask).trim(), 'branch_else', '[else]', { isElse: true });
        for (const t of parseChainTargets(task.onSuccess)) add(task.id, t, 'onSuccess', 'onSuccess');
        for (const f of parseChainTargets(task.onFailure)) add(task.id, f, 'onFailure', 'onFailure');
      }
      return edges;
    }

    function findDagCycle(tasks) {
      const adj = new Map();
      const ensure = (id) => { if (!adj.has(id)) adj.set(id, new Set()); return adj.get(id); };
      const add = (a, b) => { ensure(a).add(b); ensure(b); };
      for (const task of tasks) {
        if (!task || !task.id) continue;
        ensure(task.id);
        for (const dep of parseChainTargets(task.dependsOn)) add(dep, task.id);
        for (const t of parseChainTargets(task.onSuccess)) add(task.id, t);
        for (const f of parseChainTargets(task.onFailure)) add(task.id, f);
        for (const rule of dagRules(task.branchRules)) add(task.id, rule.targetTask);
        if (task.elseTask) add(task.id, String(task.elseTask).trim());
      }
      const state = new Map();
      const stack = [];
      const dfs = (u) => {
        state.set(u, 1);
        stack.push(u);
        for (const v of ensure(u)) {
          if (state.get(v) === 1) return stack.slice(stack.indexOf(v)).concat(v);
          if (!state.get(v)) {
            const found = dfs(v);
            if (found) return found;
          }
        }
        stack.pop();
        state.set(u, 2);
        return null;
      };
      for (const id of adj.keys()) {
        if (!state.get(id)) {
          const cycle = dfs(id);
          if (cycle) return cycle;
        }
      }
      return null;
    }

    function addDagEdgeDraft(tasks, sourceId, port, targetId) {
      const next = cloneDagTasks(tasks);
      const source = next.find((t) => t.id === sourceId);
      const target = next.find((t) => t.id === targetId);
      if (!source || !target) return { ok: false, error: 'node' };
      if (sourceId === targetId) return { ok: false, error: 'self', cycle: [sourceId, sourceId] };
      const hasBranchDecision = source.branchRules.length > 0 || Boolean(source.elseTask);
      if (port === 'depends') {
        if (source.dependsOn.includes(targetId)) return { ok: false, error: 'exists' };
        source.dependsOn.push(targetId);
      } else if (port === 'success') {
        if (hasBranchDecision) return { ok: false, error: 'decision' };
        if (source.onSuccess.includes(targetId)) return { ok: false, error: 'exists' };
        source.onSuccess.push(targetId);
      } else if (port === 'failure') {
        if (hasBranchDecision) return { ok: false, error: 'decision' };
        if (source.onFailure.includes(targetId)) return { ok: false, error: 'exists' };
        source.onFailure.push(targetId);
      } else if (port === 'branch') {
        if (source.onSuccess.length > 0 || source.onFailure.length > 0) return { ok: false, error: 'decision' };
        if (source.branchRules.some((r) => r.targetTask === targetId) || source.elseTask === targetId) return { ok: false, error: 'exists' };
        source.branchRules.push({ field: 'status', operator: 'equals', value: 'success', targetTask: targetId, label: '[if: status equals success]' });
      } else return { ok: false, error: 'port' };
      const cycle = findDagCycle(next);
      if (cycle) {
        const edgeFrom = port === 'depends' ? targetId : sourceId;
        const edgeTo = port === 'depends' ? sourceId : targetId;
        return { ok: false, error: 'cycle', cycle, conflictEdge: { from: edgeFrom, to: edgeTo, kind: port === 'depends' ? 'dependsOn' : port === 'success' ? 'onSuccess' : port === 'failure' ? 'onFailure' : 'branch' } };
      }
      return { ok: true, tasks: next };
    }

    function removeDagEdgeDraft(tasks, edge) {
      const next = cloneDagTasks(tasks);
      const removeFrom = (list, target) => list.filter((x) => x !== target);
      if (edge.type === 'onSuccess' || edge.type === 'onFailure') {
        const owner = next.find((t) => t.id === edge.from);
        if (owner) owner[edge.type] = removeFrom(owner[edge.type], edge.to);
      } else if (edge.type === 'dependsOn') {
        const dependent = next.find((t) => t.id === edge.to);
        if (dependent) dependent.dependsOn = removeFrom(dependent.dependsOn, edge.from);
      } else if (edge.type === 'branch') {
        const owner = next.find((t) => t.id === edge.from);
        if (owner) owner.branchRules = owner.branchRules.filter((r) => r.targetTask !== edge.to);
      } else if (edge.type === 'branch_else') {
        const owner = next.find((t) => t.id === edge.from);
        if (owner && owner.elseTask === edge.to) owner.elseTask = '';
      }
      return next;
    }

    function setDagJoinPolicyDraft(tasks, taskId, policy) {
      return cloneDagTasks(tasks).map((task) => task.id === taskId ? { ...task, joinPolicy: sanitizeJoinPolicy(policy) } : task);
    }

    function connectedDagTaskIds(tasks, focusId) {
      const byId = new Map(tasks.map((t) => [t.id, t]));
      if (byId.size === 0) return [];
      if (!focusId || !byId.has(focusId)) return tasks.map((t) => t.id);
      const adj = new Map(tasks.map((t) => [t.id, new Set()]));
      const link = (a, b) => {
        if (!adj.has(a) || !adj.has(b) || a === b) return;
        adj.get(a).add(b);
        adj.get(b).add(a);
      };
      for (const task of tasks) {
        for (const dep of parseChainTargets(task.dependsOn)) link(dep, task.id);
        for (const t of parseChainTargets(task.onSuccess)) link(task.id, t);
        for (const f of parseChainTargets(task.onFailure)) link(task.id, f);
        for (const rule of dagRules(task.branchRules)) link(task.id, rule.targetTask);
        if (task.elseTask) link(task.id, String(task.elseTask).trim());
      }
      const seen = new Set([focusId]);
      const queue = [focusId];
      while (queue.length) {
        const cur = queue.shift();
        for (const nxt of adj.get(cur) || []) {
          if (!seen.has(nxt)) { seen.add(nxt); queue.push(nxt); }
        }
      }
      return Array.from(seen);
    }

    function layoutDagGraph(nodes, edges) {
      const depth = new Map();
      for (const n of nodes) depth.set(n.id, 0);
      const maxPasses = Math.max(1, nodes.length);
      for (let pass = 0; pass < maxPasses; pass += 1) {
        let changed = false;
        for (const e of edges) {
          if (!depth.has(e.from) || !depth.has(e.to)) continue;
          const candidate = depth.get(e.from) + 1;
          if (candidate > depth.get(e.to) && candidate < maxPasses) {
            depth.set(e.to, candidate);
            changed = true;
          }
        }
        if (!changed) break;
      }
      const columns = new Map();
      nodes.forEach((n, index) => {
        const d = depth.get(n.id) || 0;
        if (!columns.has(d)) columns.set(d, []);
        columns.get(d).push({ id: n.id, index });
      });
      const positions = {};
      let maxRows = 1;
      let maxDepth = 0;
      for (const [d, items] of columns.entries()) {
        maxDepth = Math.max(maxDepth, d);
        maxRows = Math.max(maxRows, items.length);
        items.sort((a, b) => a.index - b.index);
        items.forEach((item, row) => {
          positions[item.id] = { x: 20 + d * (DAG_NODE_W + DAG_GAP_X), y: 20 + row * (DAG_NODE_H + DAG_GAP_Y) };
        });
      }
      return {
        positions,
        width: Math.max(680, 40 + (maxDepth + 1) * DAG_NODE_W + maxDepth * DAG_GAP_X),
        height: Math.max(280, 40 + maxRows * DAG_NODE_H + Math.max(0, maxRows - 1) * DAG_GAP_Y),
      };
    }

    function dagPortAnchor(pos, port) {
      if (!pos) return { x: 0, y: 0 };
      if (port === 'depends') return { x: pos.x, y: pos.y + DAG_NODE_H * 0.56 };
      const ratio = port === 'success' ? 0.4 : port === 'failure' ? 0.58 : 0.76;
      return { x: pos.x + DAG_NODE_W, y: pos.y + DAG_NODE_H * ratio };
    }

    function dagEdgeAnchors(fromPos, toPos, type) {
      const port = type === 'dependsOn' ? 'depends' : type === 'onFailure' ? 'failure' : type === 'branch' || type === 'branch_else' ? 'branch' : 'success';
      const from = dagPortAnchor(fromPos, port);
      return { x1: from.x, y1: from.y, x2: toPos.x, y2: toPos.y + DAG_NODE_H * 0.5 };
    }

    function dagBezierPath(a) {
      const dx = Math.max(34, Math.abs(a.x2 - a.x1) * 0.45);
      const c1 = a.x2 >= a.x1 ? a.x1 + dx : a.x1 - dx;
      const c2 = a.x2 >= a.x1 ? a.x2 - dx : a.x2 + dx;
      return 'M ' + a.x1 + ' ' + a.y1 + ' C ' + c1 + ' ' + a.y1 + ', ' + c2 + ' ' + a.y2 + ', ' + a.x2 + ' ' + a.y2;
    }

    function DagGraphModal({ isOpen, onClose, data, loading, onRetry, onSaved, onCreateTask, allowEdit, t }) {
      const rawTasks = data && Array.isArray(data.tasks) ? data.tasks : [];
      const chainRunId = data?.chainRunId || '';
      const focusTaskId = data?.focusTaskId || data?.task?.id || null;
      const canEdit = rawTasks.length > 0 && !chainRunId && allowEdit !== false;
      const [baseTasks, setBaseTasks] = React.useState(() => cloneDagTasks(rawTasks));
      const [draftTasks, setDraftTasks] = React.useState(() => cloneDagTasks(rawTasks));
      const [includedIds, setIncludedIds] = React.useState(() => connectedDagTaskIds(cloneDagTasks(rawTasks), focusTaskId));
      const [editMode, setEditMode] = React.useState(false);
      const [armed, setArmed] = React.useState(null);
      const [cursor, setCursor] = React.useState(null);
      const [undoStack, setUndoStack] = React.useState([]);
      const [error, setError] = React.useState('');
      const [savedNotice, setSavedNotice] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      const [conflictEdge, setConflictEdge] = React.useState(null);
      const [conflictNodes, setConflictNodes] = React.useState([]);
      const [mergeNodeId, setMergeNodeId] = React.useState(null);
      const [selectedNodeId, setSelectedNodeId] = React.useState(focusTaskId || null);
      const [addTaskId, setAddTaskId] = React.useState('');

      React.useEffect(() => {
        const cloned = cloneDagTasks(rawTasks);
        setBaseTasks(cloned);
        setDraftTasks(cloneDagTasks(rawTasks));
        setIncludedIds(connectedDagTaskIds(cloned, focusTaskId));
        setEditMode(false);
        setArmed(null);
        setCursor(null);
        setUndoStack([]);
        setError('');
        setSavedNotice('');
        setConflictEdge(null);
        setConflictNodes([]);
        setMergeNodeId(null);
        setSelectedNodeId(focusTaskId || null);
        setAddTaskId('');
      }, [data, isOpen]);

      const displayTasks = (editMode && includedIds.length > 0) ? draftTasks.filter((t) => includedIds.includes(t.id)) : draftTasks;
      const model = rawTasks.length > 0 ? buildTaskGraphModel(displayTasks, [], focusTaskId) : (data?.graph || { nodes: [], edges: [], hasFailure: false });
      const nodes = model.nodes || [];
      const allowedIds = new Set(nodes.map((n) => n.id));
      const edges = rawTasks.length > 0 ? dagEdgesFromTasks(displayTasks, allowedIds) : (model.edges || []).map((e, i) => ({ ...e, key: 'chain:' + i }));
      const layout = layoutDagGraph(nodes, edges);
      const positions = layout.positions;
      const unlinkedTasks = rawTasks.filter((task) => task && task.id && !includedIds.includes(task.id));
      const incomingCount = (nodeId) => edges.filter((e) => e.to === nodeId).length;
      const titleOf = (id) => {
        const found = draftTasks.find((task) => task.id === id);
        return found ? (found.title || found.id) : id;
      };

      const pushUndo = () => setUndoStack((prev) => [...prev.slice(-29), { tasks: cloneDagTasks(draftTasks), includedIds: [...includedIds] }]);
      const clearFeedback = () => { setError(''); setSavedNotice(''); setConflictEdge(null); setConflictNodes([]); };
      const armPort = (taskId, port) => {
        clearFeedback();
        setMergeNodeId(null);
        setArmed((prev) => prev && prev.taskId === taskId && prev.port === port ? null : { taskId, port });
        setSelectedNodeId(taskId);
      };
      const handleNodeClick = (nodeId) => {
        if (!editMode) return;
        if (armed) {
          if (armed.taskId === nodeId) {
            setError(T_KEY(t, 'chainGraph.selfEdge'));
            setConflictEdge({ from: nodeId, to: nodeId, kind: armed.port === 'depends' ? 'dependsOn' : armed.port === 'success' ? 'onSuccess' : armed.port === 'failure' ? 'onFailure' : 'branch' });
            setConflictNodes([nodeId]);
            return;
          }
          const result = addDagEdgeDraft(draftTasks, armed.taskId, armed.port, nodeId);
          if (!result.ok) {
            if (result.error === 'cycle') {
              setError(T_KEY(t, 'chainGraph.cycleBlocked'));
              setConflictEdge(result.conflictEdge || null);
              setConflictNodes(result.cycle || [armed.taskId, nodeId]);
            } else if (result.error === 'exists') {
              setError(T_KEY(t, 'chainGraph.edgeExists'));
            } else if (result.error === 'decision') {
              setError(T_KEY(t, 'chainGraph.decisionEdgeConflict'));
            } else setError(T_KEY(t, 'chainGraph.cycleBlocked'));
            return;
          }
          pushUndo();
          setDraftTasks(result.tasks);
          setArmed(null);
          setConflictEdge(null);
          setConflictNodes([]);
          setError('');
          setSavedNotice('');
          setSelectedNodeId(nodeId);
          return;
        }
        setSelectedNodeId(nodeId);
        setMergeNodeId(null);
      };
      const handleRemoveEdge = (edge) => {
        pushUndo();
        setDraftTasks(removeDagEdgeDraft(draftTasks, edge));
        setError('');
        setSavedNotice('');
        setConflictEdge(null);
        setConflictNodes([]);
        setArmed(null);
      };
      const handleJoinPolicy = (nodeId, policy) => {
        pushUndo();
        setDraftTasks(setDagJoinPolicyDraft(draftTasks, nodeId, policy));
        setError('');
        setSavedNotice('');
      };
      const handleUndo = () => {
        if (undoStack.length === 0) return;
        const last = undoStack[undoStack.length - 1];
        setDraftTasks(last.tasks);
        setIncludedIds(last.includedIds || connectedDagTaskIds(last.tasks, focusTaskId));
        setUndoStack(undoStack.slice(0, -1));
        setArmed(null);
        setMergeNodeId(null);
        setConflictEdge(null);
        setConflictNodes([]);
        setError('');
        setSavedNotice('');
      };
      const handleDiscard = () => {
        const cloned = cloneDagTasks(baseTasks);
        setDraftTasks(cloned);
        setIncludedIds(connectedDagTaskIds(cloned, focusTaskId));
        setUndoStack([]);
        setArmed(null);
        setMergeNodeId(null);
        setConflictEdge(null);
        setConflictNodes([]);
        setError('');
        setSavedNotice('');
      };
      const handleAddExisting = (taskId) => {
        if (!taskId) return;
        pushUndo();
        setIncludedIds((prev) => prev.includes(taskId) ? prev : [...prev, taskId]);
        setSelectedNodeId(taskId);
        setAddTaskId('');
        setError('');
        setSavedNotice('');
      };
      const handleToggleEdit = () => {
        if (!canEdit) return;
        setEditMode((prev) => !prev);
        setArmed(null);
        setCursor(null);
        setMergeNodeId(null);
        setConflictEdge(null);
        setConflictNodes([]);
        setError('');
        setSavedNotice('');
      };
      const handleSave = async () => {
        if (saving) return;
        const baseline = new Map(baseTasks.map((task) => [task.id, task]));
        const updates = draftTasks.filter((task) => {
          const original = baseline.get(task.id);
          return !original || dagEditableSnapshot(original) !== dagEditableSnapshot(task);
        }).map(dagUpdatePayload);
        if (updates.length === 0) {
          setSavedNotice(T_KEY(t, 'chainGraph.noChanges'));
          return;
        }
        const cycle = findDagCycle(draftTasks);
        if (cycle) {
          setError(T_KEY(t, 'chainGraph.cycleError'));
          setConflictNodes(cycle);
          setConflictEdge({ from: cycle[0], to: cycle[1] || cycle[0], kind: 'onSuccess' });
          return;
        }
        setSaving(true);
        setError('');
        setSavedNotice('');
        setConflictEdge(null);
        setConflictNodes([]);
        try {
          const { res, data: result } = await fetchJsonWithTimeout('/dsh-cron/dag/apply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
          });
          if (!result || !result.ok) {
            const msg = (result && result.error) || ('HTTP ' + (res && res.status));
            setError(T_KEY(t, 'chainGraph.saveFailed', { error: msg }));
            if (result && Array.isArray(result.cycle) && result.cycle.length > 0) {
              setConflictNodes(result.cycle);
              setConflictEdge({ from: result.cycle[0], to: result.cycle[1] || result.cycle[0], kind: 'onSuccess' });
            }
            return;
          }
          const nextBase = cloneDagTasks(draftTasks);
          setBaseTasks(nextBase);
          setDraftTasks(cloneDagTasks(nextBase));
          setUndoStack([]);
          setEditMode(false);
          setArmed(null);
          setSavedNotice(T_KEY(t, 'chainGraph.saved'));
          if (typeof onSaved === 'function') onSaved(result);
        } catch (err) {
          setError(T_KEY(t, 'chainGraph.saveFailed', { error: (err && err.message) || String(err) }));
        } finally {
          setSaving(false);
        }
      };

      const handleMouseMove = (e) => {
        if (!armed) return;
        const rect = e.currentTarget.getBoundingClientRect();
        setCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      };

      const portPreview = armed && positions[armed.taskId] ? dagPortAnchor(positions[armed.taskId], armed.port) : null;
      const previewPath = portPreview && cursor ? dagBezierPath({ x1: portPreview.x, y1: portPreview.y, x2: cursor.x, y2: cursor.y }) : null;
      let conflictPath = null;
      if (conflictEdge && positions[conflictEdge.from] && positions[conflictEdge.to]) {
        conflictPath = dagBezierPath(dagEdgeAnchors(positions[conflictEdge.from], positions[conflictEdge.to], conflictEdge.kind || 'onSuccess'));
      }
      const selectedTitle = selectedNodeId ? titleOf(selectedNodeId) : '';

      return React.createElement('div', { className: 'dsh-cron-modal-overlay', onClick: onClose },
        React.createElement('div', { className: 'dsh-cron-modal dsh-cron-d-modal', role: 'dialog', 'aria-modal': 'true', onClick: (e) => e.stopPropagation() },
          React.createElement('div', { className: 'dsh-cron-modal-head dsh-cron-d-head' },
            React.createElement('div', null,
              React.createElement('div', { className: 'dsh-cron-modal-title dsh-cron-d-title' },
                React.createElement('span', null, '🕸️'), T_KEY(t, 'chainGraph.modalTitle')
              ),
              chainRunId && React.createElement('div', { className: 'dsh-cron-d-runid' }, 'Run ID: ' + chainRunId)
            ),
            React.createElement('div', { className: 'dsh-cron-d-head-right' },
              canEdit && React.createElement('button', {
                type: 'button', className: 'dsh-cron-btn-secondary dsh-cron-d-mode-btn', 'data-dag-mode-toggle': editMode ? 'edit' : 'view', onClick: handleToggleEdit
              }, T_KEY(t, editMode ? 'chainGraph.view' : 'chainGraph.edit')),
              React.createElement('button', { type: 'button', className: 'dsh-cron-icon-btn', onClick: onClose }, '✕')
            )
          ),
          React.createElement('div', { className: 'dsh-cron-d-body' },
            loading && React.createElement('div', { className: 'dsh-cron-history-empty' }, T_KEY(t, 'history.loading')),
            !loading && nodes.length === 0 && React.createElement('div', { className: 'dsh-cron-history-empty' }, T_KEY(t, 'chainGraph.noNodes')),
            !loading && nodes.length > 0 && React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'dsh-cron-d-legend' },
                React.createElement('span', null, React.createElement('span', { className: 'dsh-cron-d-dot dsh-cron-d-dot-ok' }), T_KEY(t, 'chainGraph.stepSuccess')),
                React.createElement('span', null, React.createElement('span', { className: 'dsh-cron-d-dot dsh-cron-d-dot-fail' }), T_KEY(t, 'chainGraph.stepFailed')),
                React.createElement('span', null, React.createElement('span', { className: 'dsh-cron-d-dot' }), T_KEY(t, 'chainGraph.stepPending'))
              ),
              error && React.createElement('div', { className: 'dsh-cron-status-banner dsh-cron-d-banner', 'data-type': 'error', role: 'alert' }, error),
              savedNotice && React.createElement('div', { className: 'dsh-cron-status-banner dsh-cron-d-banner', 'data-type': 'success' }, savedNotice),
              editMode && React.createElement('div', { className: 'dsh-cron-d-toolbar' },
                React.createElement('span', { className: 'dsh-cron-hint' }, armed ? T_KEY(t, 'chainGraph.pickTarget', { port: armed.port, title: titleOf(armed.taskId) }) : T_KEY(t, 'chainGraph.editHint')),
                unlinkedTasks.length > 0 && React.createElement('select', {
                  className: 'dsh-cron-select', 'aria-label': T_KEY(t, 'chainGraph.addExisting'), value: addTaskId,
                  onChange: (e) => { setAddTaskId(e.target.value); handleAddExisting(e.target.value); }
                },
                  React.createElement('option', { value: '' }, T_KEY(t, 'chainGraph.addExisting')),
                  unlinkedTasks.map((task) => React.createElement('option', { key: task.id, value: task.id }, task.title || task.id))
                ),
                React.createElement('button', {
                  type: 'button', className: 'dsh-cron-btn-secondary', disabled: saving,
                  onClick: () => { if (typeof onCreateTask === 'function') onCreateTask(selectedNodeId || null); }
                }, T_KEY(t, 'chainGraph.newTask')),
                React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', disabled: undoStack.length === 0 || saving, onClick: handleUndo }, T_KEY(t, 'chainGraph.undo')),
                React.createElement('span', { className: 'dsh-cron-d-parent-hint' }, selectedTitle ? T_KEY(t, 'chainGraph.parentHint', { title: selectedTitle }) : T_KEY(t, 'chainGraph.selectParentHint'))
              ),
              React.createElement('div', {
                className: 'dsh-cron-d-canvas', onMouseMove: handleMouseMove, onMouseLeave: () => setCursor(null),
                style: { width: layout.width, height: layout.height + 76 }
              },
                React.createElement('div', { className: 'dsh-cron-d-stage', style: { width: layout.width, height: layout.height } },
                  React.createElement('svg', { className: 'dsh-cron-d-svg', width: layout.width, height: layout.height, viewBox: '0 0 ' + layout.width + ' ' + layout.height },
                    React.createElement('defs', null,
                      React.createElement('marker', { id: 'dsh-cron-d-arrow', markerWidth: '8', markerHeight: '8', refX: '7', refY: '4', orient: 'auto' },
                        React.createElement('path', { d: 'M0,0 L8,4 L0,8 z', fill: 'var(--dsw-alias-label-tertiary)' })
                      )
                    ),
                    edges.map((edge) => {
                      const fromPos = positions[edge.from];
                      const toPos = positions[edge.to];
                      if (!fromPos || !toPos) return null;
                      const a = dagEdgeAnchors(fromPos, toPos, edge.type);
                      const path = dagBezierPath(a);
                      const highlighted = conflictNodes.includes(edge.from) && conflictNodes.includes(edge.to);
                      const midX = (a.x1 + a.x2) / 2;
                      const midY = (a.y1 + a.y2) / 2;
                      const label = String(edge.label || edge.type || '').slice(0, 18);
                      const labelWidth = Math.max(34, label.length * 5.3 + (editMode ? 24 : 10));
                      const samePair = edges.filter((x) => x.from === edge.from && x.to === edge.to);
                      const lane = Math.max(0, samePair.indexOf(edge));
                      return React.createElement('g', { key: edge.key || (edge.from + edge.type + edge.to), 'data-dag-edge': edge.type + ':' + edge.from + ':' + edge.to },
                        React.createElement('path', {
                          className: 'dsh-cron-d-edge dsh-cron-d-edge--' + edge.type + (highlighted ? ' is-conflict' : ''),
                          d: path, strokeWidth: highlighted ? 2.6 : 1.8,
                          strokeDasharray: edge.type === 'branch_else' || highlighted ? '5 4' : undefined, markerEnd: 'url(#dsh-cron-d-arrow)',
                        }),
                        editMode && React.createElement('path', {
                          className: 'dsh-cron-d-edge-hit', d: path,
                          onClick: (e) => { e.stopPropagation(); handleRemoveEdge(edge); },
                        }),
                        editMode && React.createElement('g', {
                          className: 'dsh-cron-d-edge-label dsh-cron-d-edge-label--' + edge.type,
                          transform: 'translate(' + (midX - labelWidth / 2) + ',' + (midY - 10 + lane * 20) + ')',
                          role: 'button', tabIndex: 0, 'aria-label': T_KEY(t, 'chainGraph.edgeRemove'),
                          onClick: (e) => { e.stopPropagation(); handleRemoveEdge(edge); },
                          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleRemoveEdge(edge); } },
                        },
                          React.createElement('rect', { width: labelWidth, height: '18', rx: '5' }),
                          React.createElement('text', { x: '6', y: '12.5' }, label),
                          React.createElement('text', { className: 'dsh-cron-d-edge-x', x: labelWidth - 14, y: '12.5' }, '×')
                        )
                      );
                    }),
                    previewPath && React.createElement('path', { className: 'dsh-cron-d-preview', d: previewPath }),
                    conflictPath && React.createElement('path', { className: 'dsh-cron-d-conflict', d: conflictPath })
                  ),
                  nodes.map((n) => {
                    const pos = positions[n.id] || { x: 20, y: 20 };
                    const isOk = n.status === 'success';
                    const isFailed = n.status === 'failed';
                    const highlighted = conflictNodes.includes(n.id);
                    const selected = editMode && selectedNodeId === n.id;
                    const incoming = incomingCount(n.id);
                    const nodeClass = 'dsh-cron-d-node' + (highlighted ? ' is-conflict' : isOk ? ' is-ok' : isFailed ? ' is-failed' : selected ? ' is-selected' : '') + (editMode ? (armed ? ' is-armed' : ' is-editing') : '');
                    return React.createElement('div', {
                      key: n.id, 'data-dag-node': n.id, className: nodeClass,
                      role: editMode ? 'button' : undefined,
                      tabIndex: editMode ? 0 : undefined,
                      'aria-label': editMode ? (n.title || n.id) : undefined,
                      onClick: (e) => { e.stopPropagation(); handleNodeClick(n.id); },
                      onKeyDown: editMode ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); handleNodeClick(n.id); } } : undefined,
                      style: { left: pos.x, top: pos.y },
                    },
                      React.createElement('div', { className: 'dsh-cron-d-node-head' },
                        React.createElement('div', { className: 'dsh-cron-d-node-title', title: n.title || n.id }, n.title || n.id),
                        React.createElement('span', { className: 'dsh-cron-d-status' + (isOk ? ' is-ok' : isFailed ? ' is-failed' : '') },
                          isOk ? '✓ ' + T_KEY(t, 'chainGraph.stepSuccess') : isFailed ? '✗ ' + T_KEY(t, 'chainGraph.stepFailed') : '⏳ ' + T_KEY(t, 'chainGraph.stepPending'))
                      ),
                      React.createElement('div', { className: 'dsh-cron-d-node-meta' },
                        React.createElement('span', { className: 'dsh-cron-d-mono' }, n.id),
                        n.durationMs > 0 && React.createElement('span', null, n.durationMs + 'ms'),
                        n.retryCount > 0 && React.createElement('span', null, '↻ ' + n.retryCount),
                        n.dependsOn?.length > 0 && React.createElement('span', null, n.joinPolicy === 'any_success' ? 'join:any' : 'join:all')
                      ),
                      n.isDecisionNode && React.createElement('div', { className: 'dsh-cron-d-decision' }, '🔀 ' + T_KEY(t, 'chainGraph.decisionNode') + ' (' + n.branchRulesCount + ')'),
                      n.outputSnippet && React.createElement('div', { className: 'dsh-cron-d-output' }, n.outputSnippet),
                      editMode && incoming >= 2 && React.createElement('button', {
                        type: 'button', className: 'dsh-cron-btn-secondary dsh-cron-d-merge-btn', 'aria-label': T_KEY(t, 'chainGraph.mergeBarrier'),
                        onClick: (e) => { e.stopPropagation(); setMergeNodeId((prev) => prev === n.id ? null : n.id); setArmed(null); },
                      }, '⛙ ' + T_KEY(t, 'chainGraph.mergeBarrier') + ': ' + (n.joinPolicy === 'any_success' ? T_KEY(t, 'chainGraph.joinAny') : T_KEY(t, 'chainGraph.joinAll'))),
                      mergeNodeId === n.id && React.createElement('div', { className: 'dsh-cron-d-merge-pop', onClick: (e) => e.stopPropagation() },
                        React.createElement('div', { className: 'dsh-cron-d-merge-title' }, T_KEY(t, 'chainGraph.mergeBarrier')),
                        React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                          React.createElement('input', { type: 'radio', name: 'dag-join-' + n.id, checked: n.joinPolicy !== 'any_success', onChange: () => handleJoinPolicy(n.id, 'all_success') }),
                          React.createElement('span', null, T_KEY(t, 'chainGraph.joinAll'))),
                        React.createElement('label', { className: 'dsh-cron-checkbox-row' },
                          React.createElement('input', { type: 'radio', name: 'dag-join-' + n.id, checked: n.joinPolicy === 'any_success', onChange: () => handleJoinPolicy(n.id, 'any_success') }),
                          React.createElement('span', null, T_KEY(t, 'chainGraph.joinAny')))
                      ),
                      editMode && React.createElement('div', { className: 'dsh-cron-d-ports' },
                        DAG_PORT_DEFS.map((port) => {
                          const active = armed && armed.taskId === n.id && armed.port === port.id;
                          return React.createElement('button', {
                            key: port.id, type: 'button', 'data-dag-port': port.id, 'aria-label': port.id + ' ' + n.id,
                            className: 'dsh-cron-d-port dsh-cron-d-port--' + port.id + (active ? ' is-active' : ''),
                            onClick: (e) => { e.stopPropagation(); armPort(n.id, port.id); },
                          }, T_KEY(t, port.labelKey));
                        })
                      ),
                      isFailed && chainRunId && React.createElement('button', {
                        type: 'button', className: 'dsh-cron-btn-secondary dsh-cron-d-retry',
                        onClick: (e) => { e.stopPropagation(); onRetry && onRetry(n.id); }
                      }, '🔄 ' + T_KEY(t, 'chainGraph.retryStep'))
                    );
                  })
                )
              )
            )
          ),
          React.createElement('div', { className: 'dsh-cron-modal-foot dsh-cron-d-foot' },
            React.createElement('div', { className: 'dsh-cron-d-foot-actions' },
              editMode && React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', disabled: saving, onClick: handleDiscard }, T_KEY(t, 'chainGraph.discard')),
              editMode && React.createElement('button', { type: 'button', className: 'dsh-cron-btn-primary', disabled: saving, onClick: handleSave }, saving ? T_KEY(t, 'chainGraph.saving') : T_KEY(t, 'chainGraph.saveGraph'))
            ),
            React.createElement('button', { type: 'button', className: 'dsh-cron-btn-secondary', onClick: onClose }, T_KEY(t, 'chainGraph.close'))
          )
        )
      );
    }

    function renderChainGraphModal(props) {
      if (!props.isOpen) return null;
      return React.createElement(DagGraphModal, props);
    }
