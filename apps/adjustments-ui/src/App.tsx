import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { History, Play, Trash2, X } from "lucide-react";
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
import { StageshowDemoModal } from "./components/StageshowDemoModal";
import { TopBar } from "./components/TopBar";

function splitUsdParts(value: number): { main: string; frac: string } {
  const formatted = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const [whole, dec] = formatted.split(".");
  return { main: `${value < 0 ? "-" : ""}$${whole}`, frac: `.${dec}M` };
}

export default function App() {
  const qc = useQueryClient();

  const [theme, setTheme] = useState<"light" | "dark">("light");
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

  // Modals
  const [publishOpen, setPublishOpen] = useState(false);
  const [pkgName, setPkgName] = useState("");
  const [pkgNotes, setPkgNotes] = useState("");
  const [pkgUser, setPkgUser] = useState("modeler");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<"drafts" | "commits">("drafts");
  const [demoOpen, setDemoOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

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

  const currentModel = models.find((m) => m.model_id === selectedModelId);
  const metricMeta = useMemo(() => schema?.manifest.columns[activeMetric], [schema, activeMetric]);
  const inputMeta = useMemo(() => schema?.manifest.columns[activeInputMetric], [schema, activeInputMetric]);
  const timeAxisMeta = useMemo(() => schema?.manifest.columns[activeTimeAxis], [schema, activeTimeAxis]);

  const scenarioAxis = schema?.manifest.scenario_axis ?? null;
  const scenarioAxisName = scenarioAxis?.name ?? null;
  const activeScenario =
    scenarioAxisName && filters[scenarioAxisName]?.[0] ? String(filters[scenarioAxisName][0]) : null;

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
  const kpiPct = Math.abs(kpiBase) > 1e-12 ? (kpiDelta / Math.abs(kpiBase)) * 100 : 0;
  const heroUsd = metricMeta?.unit === "usd" ? splitUsdParts(kpiFinal) : null;
  const activeRuleCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="app-frame">
      {/* Left Navigation Rail (Stageshow Sidebar App Anatomy) */}
      <nav className="nav-rail" aria-label="Models and scenarios">
        <div className="wordmark">
          <div className="wordmark-name">Adjustments</div>
          <div className="wordmark-meta">
            {healthQ.data ? `${healthQ.data.storage_mode} · ${healthQ.data.db_dialect}` : "CCAR Curve Studio"}
          </div>
        </div>

        <div className="rail-group">
          <div className="rail-label">Models</div>
          {models.map((m) => (
            <button
              key={m.model_id}
              className={`rail-item ${m.model_id === selectedModelId ? "active" : ""}`}
              onClick={() => handleSelectModel(m.model_id)}
            >
              <span className="rail-item-title">{m.display_name}</span>
              <span className="rail-item-sub">{m.version} · {m.snapshots.length} snapshots</span>
            </button>
          ))}
        </div>

        <div className="rail-group">
          <div className="rail-label">Iceberg snapshot</div>
          <div className="rail-select-wrap">
            <select
              className="select select-sm select-full mono"
              value={selectedSnapshotId}
              onChange={(e) => setSelectedSnapshotId(e.target.value)}
              disabled={!currentModel || currentModel.snapshots.length === 0}
              aria-label="Iceberg snapshot"
            >
              {(currentModel?.snapshots ?? []).map((s, idx) => (
                <option key={s.snapshot_id} value={s.snapshot_id}>
                  {idx === 0 ? "Latest" : `v-${idx}`} · {s.snapshot_id.slice(-8)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {scenarioAxis && schema && (
          <div className="rail-group">
            <div className="rail-label">{scenarioAxis.label}</div>
            <div className="scenario-stack" role="group" aria-label={scenarioAxis.label}>
              {(schema.dimension_values[scenarioAxis.name] ?? []).map((val) => {
                const active = (filters[scenarioAxis.name] ?? []).includes(val);
                return (
                  <button
                    key={String(val)}
                    className={`scenario-row ${active ? "active" : ""}`}
                    onClick={() => handleFilterChange(scenarioAxis.name, String(val))}
                  >
                    <span className="scenario-dot" />
                    <span>{String(val)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="rail-footer">
          <button className="rail-link" onClick={() => setHistoryOpen(true)}>
            <History size={14} strokeWidth={1.75} />
            <span>Drafts &amp; history</span>
          </button>
          <button className="rail-link" onClick={() => setDemoOpen(true)}>
            <Play size={14} strokeWidth={1.75} />
            <span>Watch walkthrough</span>
          </button>
        </div>
      </nav>

      {/* Center Primary Surface */}
      <main className="main-surface">
        <TopBar
          activeModelName={currentModel?.display_name ?? "Curve Studio"}
          session={sessionQ.data ?? null}
          evalLatencyMs={evalMeta?.latency ?? null}
          cacheHit={evalMeta?.hit ?? null}
          ruleCount={activeRuleCount}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onReset={() => updateRules(() => [])}
          onOpenPublish={() => setPublishOpen(true)}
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
                  : "Loading Iceberg snapshot…"}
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

            <div className="workspace-scroll">
              {/* FinanceLook Hero Metric Band */}
              <section className="hero-band">
                <div className="hero-left">
                  <div className="hero-eyebrow">
                    Adjusted {metricMeta?.label ?? "Output"}{activeScenario ? ` · ${activeScenario}` : ""}
                  </div>
                  <div className="hero-figure-row">
                    <div className="hero-figure num">
                      {heroUsd ? (
                        <>
                          {heroUsd.main}
                          <span className="hero-figure-frac">{heroUsd.frac}</span>
                        </>
                      ) : (
                        formatMetric(kpiFinal, metricMeta?.unit)
                      )}
                    </div>
                    <span
                      className={`hero-delta num ${
                        Math.abs(kpiDelta) < 1e-6
                          ? ""
                          : isDeltaFavorable(kpiDelta, metricMeta?.polarity)
                            ? "pos"
                            : "neg"
                      }`}
                    >
                      {formatMetric(kpiDelta, metricMeta?.unit, true)} ({kpiPct >= 0 ? "+" : ""}
                      {kpiPct.toFixed(2)}%)
                    </span>
                  </div>
                  <div className="hero-sub num">
                    Base forecast {formatMetric(kpiBase, metricMeta?.unit)}
                  </div>
                </div>
                <div className="hero-meta mono">
                  <span>{activeRuleCount} active {activeRuleCount === 1 ? "layer" : "layers"}</span>
                  <span>·</span>
                  <span>{evalMeta?.hash ?? "base"}</span>
                </div>
              </section>

              {/* Flush Curve Studio Split */}
              <div className="studio-split">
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
                  theme={theme}
                />
              </div>

              <ForecastGrid
                arrowTable={matrixTable}
                groupByDim={groupByDim}
                timeAxisName={activeTimeAxis}
                metricMeta={metricMeta}
                displayMode={displayMode}
                theme={theme}
                onCellQuickTweak={(dimVal, period) =>
                  setQuickDraft({ dim: groupByDim, value: dimVal, period })
                }
              />
            </div>
          </>
        )}
      </main>

      {/* Right Inspector Rail */}
      {schema ? (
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
      ) : (
        <aside className="inspector-rail">
          <div className="inspector-body">
            <div className="inspector-heading">Layer stack</div>
            <p className="inspector-hint">Waiting for schema metadata…</p>
          </div>
        </aside>
      )}

      {/* Review & Publish Modal */}
      {publishOpen && (
        <div className="modal-backdrop" onClick={() => setPublishOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Review &amp; publish package (SR 11-7)</span>
              <button className="icon-btn" onClick={() => setPublishOpen(false)} aria-label="Close">
                <X size={15} strokeWidth={1.75} />
              </button>
            </div>
            <form onSubmit={handlePublishCommit} className="modal-body">
              <div className="field-grid-2">
                <div className="field-row">
                  <label>Package name</label>
                  <input
                    className="input"
                    required
                    placeholder="e.g., CCAR 2026 Q4 Overlays"
                    value={pkgName}
                    onChange={(e) => setPkgName(e.target.value)}
                  />
                </div>
                <div className="field-row">
                  <label>Reviewer / modeler</label>
                  <input
                    className="input"
                    value={pkgUser}
                    onChange={(e) => setPkgUser(e.target.value)}
                  />
                </div>
              </div>
              <div className="field-row">
                <label>Executive rationale &amp; sunset plan</label>
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="Document rationale, model limitation addressed, double-counting check..."
                  value={pkgNotes}
                  onChange={(e) => setPkgNotes(e.target.value)}
                />
              </div>
              <div className="review-rules">
                {activeRuleCount === 0 ? (
                  <div className="empty-state">No active adjustments — saving records baseline parity.</div>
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
                Snapshot: {selectedSnapshotId} · Active rules: {activeRuleCount} · Base:{" "}
                {formatMetric(kpiBase, metricMeta?.unit)} → Adjusted: {formatMetric(kpiFinal, metricMeta?.unit)} (
                {formatMetric(kpiDelta, metricMeta?.unit, true)})
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setPublishOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-secondary" onClick={handleSaveDraft}>
                  Save draft
                </button>
                <button type="submit" className="btn btn-primary">
                  Publish immutable commit
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Drafts & Published History Modal */}
      {historyOpen && (
        <div className="modal-backdrop" onClick={() => setHistoryOpen(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Drafts &amp; published history · {selectedModelId}</span>
              <button className="icon-btn" onClick={() => setHistoryOpen(false)} aria-label="Close">
                <X size={15} strokeWidth={1.75} />
              </button>
            </div>
            <div className="modal-tabs">
              <button
                className={`inspector-tab ${historyTab === "drafts" ? "active" : ""}`}
                onClick={() => setHistoryTab("drafts")}
              >
                Saved drafts ({(draftsQ.data ?? []).length})
              </button>
              <button
                className={`inspector-tab ${historyTab === "commits" ? "active" : ""}`}
                onClick={() => setHistoryTab("commits")}
              >
                Published commits ({(commitsQ.data ?? []).length})
              </button>
            </div>
            <div className="modal-body history-list">
              {historyTab === "drafts" ? (
                (draftsQ.data ?? []).length === 0 ? (
                  <div className="empty-state">No WIP drafts saved yet for this model.</div>
                ) : (
                  (draftsQ.data ?? []).map((d) => (
                    <div key={d.id} className="history-card">
                      <div className="history-top">
                        <strong>{d.name}</strong>
                        <span className="mono chip">Draft · {d.stack_hash}</span>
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
                          Resume draft
                        </button>
                        <button className="icon-btn danger" onClick={() => handleDeleteDraft(d.id)} title="Delete draft">
                          <Trash2 size={14} strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  ))
                )
              ) : (commitsQ.data ?? []).length === 0 ? (
                <div className="empty-state">No published commits yet for this model.</div>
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
                        Load into sandbox
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {demoOpen && <StageshowDemoModal theme={theme} onClose={() => setDemoOpen(false)} />}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
}
