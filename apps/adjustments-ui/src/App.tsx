import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { Trash2, X } from "lucide-react";
import { api, formatMetric, isDeltaFavorable } from "./api/client";
import type {
  AdjustmentRule,
  CommitResponse,
  DraftResponse,
  SessionResponse,
} from "./api/types";
import { ChartsPanel } from "./components/ChartsPanel";
import { CurveEditor } from "./components/CurveEditor";
import { FilterBar } from "./components/FilterBar";
import { ForecastGrid } from "./components/ForecastGrid";
import { RulesSidebar } from "./components/RulesSidebar";
import { TopBar } from "./components/TopBar";

export default function App() {
  const qc = useQueryClient();

  const [selectedModelId, setSelectedModelId] = useState("");
  const [selectedSnapshotId, setSelectedSnapshotId] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);

  const [rules, setRules] = useState<AdjustmentRule[]>([]);
  const [past, setPast] = useState<AdjustmentRule[][]>([]);
  const [future, setFuture] = useState<AdjustmentRule[][]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);

  const [filters, setFilters] = useState<Record<string, (string | number)[]>>({});
  const [activeTimeAxis, setActiveTimeAxis] = useState("");
  const [activeInputMetric, setActiveInputMetric] = useState("");
  const [groupByDim, setGroupByDim] = useState("");
  const [activeMetric, setActiveMetric] = useState("");
  const [displayMode, setDisplayMode] = useState<"adj" | "base" | "delta">("adj");
  const [quickDraft, setQuickDraft] = useState<{ dim: string; value: string; period: string | number | null } | null>(null);

  const [matrixTable, setMatrixTable] = useState<Table | null>(null);
  const [tsTable, setTsTable] = useState<Table | null>(null);
  const [inputSeriesTable, setInputSeriesTable] = useState<Table | null>(null);
  const [evalMeta, setEvalMeta] = useState<{ latency: number; hit: boolean; hash: string } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Review & Publish / Drafts & History modals
  const [publishOpen, setPublishOpen] = useState(false);
  const [pkgName, setPkgName] = useState("");
  const [pkgNotes, setPkgNotes] = useState("");
  const [pkgUser, setPkgUser] = useState("modeler");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<"drafts" | "commits">("drafts");

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((cur) => (cur === msg ? null : cur)), 3200);
  };

  const updateRules = (updater: (prev: AdjustmentRule[]) => AdjustmentRule[]) => {
    setRules((prev) => {
      const next = updater(prev);
      setPast((p) => [...p.slice(-30), prev]);
      setFuture([]);
      return next;
    });
  };

  const handleUndo = () => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [rules, ...f]);
    setRules(previous);
  };

  const handleRedo = () => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p, rules]);
    setRules(next);
  };

  const healthQ = useQuery({ queryKey: ["health"], queryFn: api.health });
  const modelsQ = useQuery({ queryKey: ["models"], queryFn: api.listModels });
  const models = modelsQ.data ?? [];

  useEffect(() => {
    if (!selectedModelId && models.length > 0) {
      const m = models[0];
      setSelectedModelId(m.model_id);
      setSelectedSnapshotId(m.snapshots[0]?.snapshot_id ?? "");
    }
  }, [models, selectedModelId]);

  useEffect(() => {
    if (!selectedModelId || !selectedSnapshotId) return;
    let cancelled = false;
    setErrorBanner(null);
    setSessionId(null);
    setMatrixTable(null);
    setTsTable(null);
    setInputSeriesTable(null);
    setEvalMeta(null);
    setRules([]);
    setPast([]);
    setFuture([]);
    setActiveDraftId(null);

    api
      .createSession(selectedModelId, selectedSnapshotId)
      .then((res) => {
        if (!cancelled) setSessionId(res.session_id);
      })
      .catch((err: Error) => {
        if (!cancelled) setErrorBanner(err.message);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedModelId, selectedSnapshotId]);

  const sessionQ = useQuery<SessionResponse>({
    queryKey: ["session-status", sessionId],
    queryFn: () => api.getSessionStatus(sessionId!),
    enabled: !!sessionId,
    refetchInterval: (q) => {
      const st = q.state.data?.status;
      return st === "READY" || st === "FAILED" ? false : 1500;
    },
  });

  const isReady = sessionQ.data?.status === "READY";

  const schemaQ = useQuery({
    queryKey: ["session-schema", sessionId],
    queryFn: () => api.getSessionSchema(sessionId!),
    enabled: !!sessionId && isReady,
  });

  const schema = schemaQ.data ?? null;

  // Initialize filters, scenario_axis, primary time_axis, input curve, group-by & output metric
  useEffect(() => {
    if (!schema) return;
    const initFilters: Record<string, (string | number)[]> = {};
    const scenarioAxis = schema.manifest.scenario_axis;
    if (scenarioAxis) {
      const scenarioVals = schema.dimension_values[scenarioAxis.name];
      if (scenarioVals && scenarioVals.length > 0) {
        const preferred =
          scenarioVals.find((v) => String(v).toLowerCase().includes("severely")) ?? scenarioVals[0];
        initFilters[scenarioAxis.name] = [preferred];
      }
    }
    setFilters(initFilters);

    setActiveTimeAxis(schema.manifest.time_axis?.name ?? schema.manifest.time_axes[0]?.name ?? "");
    const firstEditable = schema.manifest.input_metrics.find((m) => m.editable);
    setActiveInputMetric(firstEditable?.name ?? "");
    setGroupByDim(schema.manifest.dimensions[0]?.name ?? "");
    setActiveMetric(schema.primary_metric);
  }, [schema?.session_id]);

  // Evaluate rules -> fetch Arrow IPC slices (matrix, output series, input curve series)
  useEffect(() => {
    if (
      !sessionId ||
      !isReady ||
      !schema ||
      !activeTimeAxis ||
      !groupByDim ||
      !activeMetric ||
      !activeInputMetric ||
      !schema.manifest.columns[activeTimeAxis] ||
      !schema.manifest.columns[groupByDim] ||
      !schema.manifest.columns[activeMetric] ||
      !schema.manifest.columns[activeInputMetric]
    ) {
      return;
    }
    let cancelled = false;

    (async () => {
      try {
        setErrorBanner(null);
        const evalRes = await api.evaluate(sessionId, rules);
        if (cancelled) return;
        setEvalMeta({ latency: evalRes.elapsed_ms, hit: evalRes.cache_hit, hash: evalRes.stack_hash });

        const [matTbl, outTbl, inTbl] = await Promise.all([
          api.queryArrow(sessionId, {
            stack_hash: evalRes.stack_hash,
            group_by: [groupByDim, activeTimeAxis],
            filters,
            metrics: [activeMetric],
          }),
          api.queryArrow(sessionId, {
            stack_hash: evalRes.stack_hash,
            group_by: [activeTimeAxis],
            filters,
            metrics: [activeMetric],
          }),
          api.queryArrow(sessionId, {
            stack_hash: evalRes.stack_hash,
            group_by: [activeTimeAxis],
            filters,
            metrics: [activeInputMetric],
          }),
        ]);
        if (cancelled) return;
        setMatrixTable(matTbl);
        setTsTable(outTbl);
        setInputSeriesTable(inTbl);
      } catch (err) {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sessionId, isReady, schema, rules, filters, activeTimeAxis, groupByDim, activeMetric, activeInputMetric]);

  const attrQ = useQuery({
    queryKey: ["attribution", sessionId, activeMetric, rules, filters],
    queryFn: () =>
      api.attribution(sessionId!, {
        rules,
        target_metric: activeMetric,
        filters,
      }),
    enabled: !!sessionId && isReady && !!schema && !!activeMetric && Boolean(schema.manifest.columns[activeMetric]),
  });

  const draftsQ = useQuery<DraftResponse[]>({
    queryKey: ["drafts", selectedModelId],
    queryFn: () => api.listDrafts(selectedModelId),
    enabled: !!selectedModelId && historyOpen,
  });

  const commitsQ = useQuery<CommitResponse[]>({
    queryKey: ["commits", selectedModelId],
    queryFn: () => api.listCommits(selectedModelId),
    enabled: !!selectedModelId && historyOpen,
  });

  const metricMeta = useMemo(() => schema?.manifest.columns[activeMetric], [schema, activeMetric]);
  const inputMeta = useMemo(() => schema?.manifest.columns[activeInputMetric], [schema, activeInputMetric]);
  const timeAxisMeta = useMemo(() => schema?.manifest.columns[activeTimeAxis], [schema, activeTimeAxis]);

  const scenarioAxisName = schema?.manifest.scenario_axis?.name ?? null;
  const activeScenario = scenarioAxisName && filters[scenarioAxisName]?.[0]
    ? String(filters[scenarioAxisName][0])
    : null;

  const handleSelectModel = (modelId: string) => {
    const m = models.find((x) => x.model_id === modelId);
    setSelectedModelId(modelId);
    setSelectedSnapshotId(m?.snapshots[0]?.snapshot_id ?? "");
    setActiveTimeAxis("");
    setActiveInputMetric("");
    setGroupByDim("");
    setActiveMetric("");
    setFilters({});
  };

  const handleFilterChange = (dim: string, value: string) => {
    setFilters((prev) => {
      const next = { ...prev };
      if (value === "__ALL__") {
        delete next[dim];
      } else {
        next[dim] = [value];
      }
      return next;
    });
  };

  const handleApplyGraphRule = (rule: AdjustmentRule, mergeKey: string) => {
    updateRules((prev) => {
      const idx = prev.findIndex((r) => r.id === mergeKey);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = rule;
        return copy;
      }
      return [...prev, rule];
    });
  };

  const handleApplyBatchRules = (rulesToAdd: AdjustmentRule[], replacePrefix: string) => {
    updateRules((prev) => [...prev.filter((r) => !r.id.startsWith(replacePrefix)), ...rulesToAdd]);
  };

  const handleResetSlice = (metric: string, periods: (string | number)[]) => {
    const pSet = new Set(periods.map(String));
    updateRules((prev) =>
      prev.filter((r) => {
        if (r.target_metric !== metric) return true;
        const rp = r.filters[activeTimeAxis];
        if (!rp || rp.length === 0) return false;
        return !rp.some((v) => pSet.has(String(v)));
      }),
    );
    showToast(`Reset ${metric} edits on selected range.`);
  };

  const handleMoveRule = (id: string, dir: -1 | 1) => {
    updateRules((prev) => {
      const idx = prev.findIndex((r) => r.id === id);
      if (idx < 0) return prev;
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  const handleSaveDraft = async () => {
    if (!sessionId || !activeMetric) return;
    try {
      const res = await api.saveDraft(sessionId, {
        draft_id: activeDraftId,
        name: pkgName.trim() || `WIP ${selectedModelId}`,
        notes: pkgNotes.trim(),
        updated_by: pkgUser.trim() || "modeler",
        rules,
        target_metric: activeMetric,
        filters,
      });
      setActiveDraftId(res.id);
      setPublishOpen(false);
      qc.invalidateQueries({ queryKey: ["drafts", selectedModelId] });
      showToast(`Saved draft "${res.name}" to PostgreSQL.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePublishCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !activeMetric || !pkgName.trim()) return;
    try {
      const res = await api.commit(sessionId, {
        name: pkgName.trim(),
        rationale: pkgNotes.trim(),
        created_by: pkgUser.trim() || "modeler",
        rules,
        target_metric: activeMetric,
        filters,
      });
      setPublishOpen(false);
      setPkgName("");
      setPkgNotes("");
      qc.invalidateQueries({ queryKey: ["commits", selectedModelId] });
      setHistoryTab("commits");
      setHistoryOpen(true);
      showToast(`Published immutable commit "${res.name}" (${res.stack_hash}).`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteDraft = async (id: string) => {
    try {
      await api.deleteDraft(id);
      if (activeDraftId === id) setActiveDraftId(null);
      qc.invalidateQueries({ queryKey: ["drafts", selectedModelId] });
      showToast("Draft deleted.");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const kpiBase = attrQ.data?.steps[0]?.value ?? 0;
  const kpiFinal = attrQ.data?.steps[attrQ.data.steps.length - 1]?.value ?? 0;
  const kpiDelta = kpiFinal - kpiBase;

  return (
    <div className="app-shell">
      <TopBar
        models={models}
        selectedModelId={selectedModelId}
        selectedSnapshotId={selectedSnapshotId}
        onSelectModel={handleSelectModel}
        onSelectSnapshot={setSelectedSnapshotId}
        session={sessionQ.data ?? null}
        evalLatencyMs={evalMeta?.latency ?? null}
        cacheHit={evalMeta?.hit ?? null}
        storageInfo={healthQ.data ?? null}
        ruleCount={rules.filter((r) => r.enabled).length}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onReset={() => updateRules(() => [])}
        onOpenPublish={() => setPublishOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
      />

      {errorBanner && (
        <div className="error-banner">
          <span>{errorBanner}</span>
          <button className="icon-btn" onClick={() => setErrorBanner(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {!schema ? (
        <div className="loading-state">
          <div className="loading-card">
            <div className="loading-title">
              {sessionQ.data?.status === "FAILED"
                ? "Worker failed to start"
                : "Preparing Curve Studio workspace…"}
            </div>
            <div className="loading-sub">
              {sessionQ.data?.error ??
                sessionQ.data?.status_detail ??
                "Run `pixi run seed-reset` if no Iceberg snapshots exist yet."}
            </div>
          </div>
        </div>
      ) : (
        <>
          <FilterBar
            schema={schema}
            filters={filters}
            onFilterChange={handleFilterChange}
            activeTimeAxis={activeTimeAxis}
            onTimeAxisChange={setActiveTimeAxis}
            activeInputMetric={activeInputMetric}
            onInputMetricChange={setActiveInputMetric}
            groupByDim={groupByDim}
            onGroupByChange={setGroupByDim}
            activeMetric={activeMetric}
            onMetricChange={setActiveMetric}
            displayMode={displayMode}
            onDisplayModeChange={setDisplayMode}
          />

          <div className="workspace">
            <main className="workspace-main">
              <div className="kpi-strip">
                <div className="kpi-card">
                  <div className="kpi-label">Base {metricMeta?.label}</div>
                  <div className="kpi-value mono">{formatMetric(kpiBase, metricMeta?.unit)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Adjusted {metricMeta?.label}</div>
                  <div className="kpi-value mono accent">{formatMetric(kpiFinal, metricMeta?.unit)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Total Delta</div>
                  <div className={`kpi-value mono ${Math.abs(kpiDelta) < 1e-6 ? "" : isDeltaFavorable(kpiDelta, metricMeta?.polarity) ? "pos" : "neg"}`}>
                    {formatMetric(kpiDelta, metricMeta?.unit, true)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Active Layers / Hash</div>
                  <div className="kpi-value mono">
                    {rules.filter((r) => r.enabled).length} <span className="kpi-hash">· {evalMeta?.hash ?? "base"}</span>
                  </div>
                </div>
              </div>

              <div className="studio-grid">
                <CurveEditor
                  inputSeriesTable={inputSeriesTable}
                  timeAxisName={activeTimeAxis}
                  timeAxisLabel={timeAxisMeta?.label ?? activeTimeAxis}
                  inputMeta={inputMeta}
                  activeFilters={filters}
                  scenarioAxisName={scenarioAxisName}
                  onApplyGraphRule={handleApplyGraphRule}
                  onApplyBatchRules={handleApplyBatchRules}
                  onResetSlice={handleResetSlice}
                />

                <ChartsPanel
                  timeSeriesTable={tsTable}
                  timeAxisName={activeTimeAxis}
                  metricMeta={metricMeta}
                  attributionSteps={attrQ.data?.steps ?? []}
                />
              </div>

              <ForecastGrid
                arrowTable={matrixTable}
                groupByDim={groupByDim}
                timeAxisName={activeTimeAxis}
                metricMeta={metricMeta}
                displayMode={displayMode}
                onCellQuickTweak={(dimVal, period) =>
                  setQuickDraft({ dim: groupByDim, value: dimVal, period })
                }
              />
            </main>

            <RulesSidebar
              schema={schema}
              activeTimeAxis={activeTimeAxis}
              activeScenario={activeScenario}
              rules={rules}
              onAddRule={(r) => updateRules((prev) => [...prev, r])}
              onToggleRule={(id) =>
                updateRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)))
              }
              onMoveRule={handleMoveRule}
              onDeleteRule={(id) => updateRules((prev) => prev.filter((r) => r.id !== id))}
              onClearRules={() => updateRules(() => [])}
              quickDraft={quickDraft}
            />
          </div>
        </>
      )}

      {publishOpen && (
        <div className="modal-backdrop" onClick={() => setPublishOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Review &amp; Publish Adjustment Package (SR 11-7)</span>
              <button className="icon-btn" onClick={() => setPublishOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handlePublishCommit} className="modal-body">
              <div className="field-grid-2">
                <div className="field-row">
                  <label>Package Name</label>
                  <input
                    className="input"
                    required
                    placeholder="e.g., CCAR 2026 Q4 Overlays"
                    value={pkgName}
                    onChange={(e) => setPkgName(e.target.value)}
                  />
                </div>
                <div className="field-row">
                  <label>Reviewer / Modeler</label>
                  <input
                    className="input"
                    value={pkgUser}
                    onChange={(e) => setPkgUser(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-row">
                <label>Executive Rationale &amp; Sunset Plan</label>
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="Document rationale, model limitation addressed, double-counting check..."
                  value={pkgNotes}
                  onChange={(e) => setPkgNotes(e.target.value)}
                />
              </div>
              <div className="review-rules">
                {rules.filter((r) => r.enabled).length === 0 ? (
                  <div className="empty-stack">No active adjustments — saving records baseline parity.</div>
                ) : (
                  rules
                    .filter((r) => r.enabled)
                    .map((r, i) => (
                      <div key={r.id} className="review-rule-row">
                        <span>
                          <strong>#{i + 1}</strong> {r.name}
                        </span>
                        <span className="chip mono">
                          {r.target_metric} · {r.operation} {r.value}
                        </span>
                      </div>
                    ))
                )}
              </div>
              <div className="commit-summary mono">
                Snapshot: {selectedSnapshotId} · Active Rules: {rules.filter((r) => r.enabled).length} · Base:{" "}
                {formatMetric(kpiBase, metricMeta?.unit)} → Adjusted: {formatMetric(kpiFinal, metricMeta?.unit)} (
                {formatMetric(kpiDelta, metricMeta?.unit, true)})
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setPublishOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-secondary" onClick={handleSaveDraft}>
                  Save Draft
                </button>
                <button type="submit" className="btn btn-primary">
                  Publish Immutable Commit
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {historyOpen && (
        <div className="modal-backdrop" onClick={() => setHistoryOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Drafts &amp; Published History · {selectedModelId}</span>
              <button className="icon-btn" onClick={() => setHistoryOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-tabs">
              <button
                className={`sidebar-tab ${historyTab === "drafts" ? "active" : ""}`}
                onClick={() => setHistoryTab("drafts")}
              >
                Saved Drafts ({(draftsQ.data ?? []).length})
              </button>
              <button
                className={`sidebar-tab ${historyTab === "commits" ? "active" : ""}`}
                onClick={() => setHistoryTab("commits")}
              >
                Published Commits ({(commitsQ.data ?? []).length})
              </button>
            </div>
            <div className="modal-body history-list">
              {historyTab === "drafts" ? (
                (draftsQ.data ?? []).length === 0 ? (
                  <div className="empty-stack">No WIP drafts saved yet for this model.</div>
                ) : (
                  (draftsQ.data ?? []).map((d) => (
                    <div key={d.id} className="history-card">
                      <div className="history-top">
                        <strong>{d.name}</strong>
                        <span className="mono chip">DRAFT · {d.stack_hash}</span>
                      </div>
                      <div className="history-meta mono">
                        {d.updated_by} · {new Date(d.updated_at).toLocaleString()} · snap {d.snapshot_id.slice(-8)} ·{" "}
                        {d.summary.rule_count} rules · Δ {formatMetric(d.summary.total_delta, metricMeta?.unit, true)}
                      </div>
                      {d.notes && <div className="rule-rationale">{d.notes}</div>}
                      <div className="history-actions">
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setRules(d.rules);
                            setActiveDraftId(d.id);
                            setPkgName(d.name);
                            setPkgNotes(d.notes);
                            setHistoryOpen(false);
                            showToast(`Resumed draft "${d.name}".`);
                          }}
                        >
                          Resume Draft
                        </button>
                        <button className="icon-btn danger" onClick={() => handleDeleteDraft(d.id)} title="Delete draft">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))
                )
              ) : (commitsQ.data ?? []).length === 0 ? (
                <div className="empty-stack">No committed adjustment sets yet for this model.</div>
              ) : (
                (commitsQ.data ?? []).map((c) => (
                  <div key={c.id} className="history-card">
                    <div className="history-top">
                      <strong>{c.name}</strong>
                      <span className="mono chip">{c.stack_hash}</span>
                    </div>
                    <div className="history-meta mono">
                      {c.created_by} · {new Date(c.created_at).toLocaleString()} · snap {c.snapshot_id.slice(-8)} ·{" "}
                      {c.summary.rule_count} rules · Δ {formatMetric(c.summary.total_delta, metricMeta?.unit, true)}
                    </div>
                    {c.rationale && <div className="rule-rationale">{c.rationale}</div>}
                    <div className="history-actions">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setRules(c.rules);
                          setActiveDraftId(null);
                          setHistoryOpen(false);
                          showToast(`Loaded commit "${c.name}".`);
                        }}
                      >
                        Load Into Sandbox
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}
