import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { X } from "lucide-react";
import { api, formatMetric } from "./api/client";
import type { AdjustmentRule, CommitResponse, SessionResponse } from "./api/types";
import { ChartsPanel } from "./components/ChartsPanel";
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
  const [filters, setFilters] = useState<Record<string, (string | number)[]>>({});
  const [groupByDim, setGroupByDim] = useState("");
  const [activeMetric, setActiveMetric] = useState("");
  const [displayMode, setDisplayMode] = useState<"adj" | "base" | "delta">("adj");
  const [quickDraft, setQuickDraft] = useState<{ dim: string; value: string; quarter: number | null } | null>(null);

  const [matrixTable, setMatrixTable] = useState<Table | null>(null);
  const [tsTable, setTsTable] = useState<Table | null>(null);
  const [evalMeta, setEvalMeta] = useState<{ latency: number; hit: boolean; hash: string } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Commit / history modals
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitName, setCommitName] = useState("");
  const [commitRationale, setCommitRationale] = useState("");
  const [commitUser, setCommitUser] = useState("modeler");
  const [historyOpen, setHistoryOpen] = useState(false);

  const healthQ = useQuery({ queryKey: ["health"], queryFn: api.health });
  const modelsQ = useQuery({ queryKey: ["models"], queryFn: api.listModels });
  const models = modelsQ.data ?? [];

  // Default to first model & its latest snapshot
  useEffect(() => {
    if (!selectedModelId && models.length > 0) {
      const m = models[0];
      setSelectedModelId(m.model_id);
      setSelectedSnapshotId(m.snapshots[0]?.snapshot_id ?? "");
    }
  }, [models, selectedModelId]);

  // Open session when model or snapshot changes
  useEffect(() => {
    if (!selectedModelId || !selectedSnapshotId) return;
    let cancelled = false;
    setErrorBanner(null);
    setSessionId(null);
    setMatrixTable(null);
    setTsTable(null);
    setEvalMeta(null);
    setRules([]);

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

  // HTTP polling for session readiness (corporate-network safe; no SSE/WebSockets)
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

  // Initialize dynamic filters, group-by dimension, and primary metric once schema loads
  useEffect(() => {
    if (!schema) return;
    const initFilters: Record<string, (string | number)[]> = {};
    const scenarioVals = schema.dimension_values["scenario"];
    if (scenarioVals && scenarioVals.length > 0) {
      // Pick Severely Adverse if available so CCAR stress curves shine immediately
      const preferred = scenarioVals.find((v) => String(v).toLowerCase().includes("severely")) ?? scenarioVals[0];
      initFilters.scenario = [preferred];
    }
    setFilters(initFilters);

    const firstNonScenario = schema.manifest.dimensions.find((d) => d.name !== "scenario");
    setGroupByDim(firstNonScenario?.name ?? schema.manifest.dimensions[0]?.name ?? "");
    setActiveMetric(schema.primary_metric);
  }, [schema?.session_id]);

  // Evaluate rules -> query Arrow IPC for matrix & 9Q trajectory
  useEffect(() => {
    if (
      !sessionId ||
      !isReady ||
      !schema ||
      !groupByDim ||
      !activeMetric ||
      !schema.manifest.columns[groupByDim] ||
      !schema.manifest.columns[activeMetric]
    ) {
      return;
    }
    let cancelled = false;
    const timeAxis = schema.manifest.time_axis?.name ?? "quarter";

    (async () => {
      try {
        setErrorBanner(null);
        const evalRes = await api.evaluate(sessionId, rules);
        if (cancelled) return;
        setEvalMeta({ latency: evalRes.elapsed_ms, hit: evalRes.cache_hit, hash: evalRes.stack_hash });

        const [matTbl, seriesTbl] = await Promise.all([
          api.queryArrow(sessionId, {
            stack_hash: evalRes.stack_hash,
            group_by: [groupByDim, timeAxis],
            filters,
            metrics: [activeMetric],
          }),
          api.queryArrow(sessionId, {
            stack_hash: evalRes.stack_hash,
            group_by: [timeAxis],
            filters,
            metrics: [activeMetric],
          }),
        ]);
        if (cancelled) return;
        setMatrixTable(matTbl);
        setTsTable(seriesTbl);
      } catch (err) {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sessionId, isReady, schema, rules, filters, groupByDim, activeMetric]);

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

  const commitsQ = useQuery<CommitResponse[]>({
    queryKey: ["commits", selectedModelId],
    queryFn: () => api.listCommits(selectedModelId),
    enabled: !!selectedModelId && historyOpen,
  });

  const metricMeta = useMemo(
    () => schema?.manifest.columns[activeMetric],
    [schema, activeMetric],
  );

  const handleSelectModel = (modelId: string) => {
    const m = models.find((x) => x.model_id === modelId);
    setSelectedModelId(modelId);
    setSelectedSnapshotId(m?.snapshots[0]?.snapshot_id ?? "");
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

  const handleMoveRule = (id: string, dir: -1 | 1) => {
    setRules((prev) => {
      const idx = prev.findIndex((r) => r.id === id);
      if (idx < 0) return prev;
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId || !activeMetric || !commitName.trim()) return;
    try {
      await api.commit(sessionId, {
        name: commitName.trim(),
        rationale: commitRationale.trim(),
        created_by: commitUser.trim() || "modeler",
        rules,
        target_metric: activeMetric,
        filters,
      });
      setCommitOpen(false);
      setCommitName("");
      setCommitRationale("");
      qc.invalidateQueries({ queryKey: ["commits", selectedModelId] });
      setHistoryOpen(true);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const activeScenario = filters.scenario?.[0] ? String(filters.scenario[0]) : null;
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
        onOpenCommit={() => setCommitOpen(true)}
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
                : "Preparing adjustment workspace…"}
            </div>
            <div className="loading-sub">
              {sessionQ.data?.error ??
                sessionQ.data?.status_detail ??
                "Run `pixi run seed` if no Iceberg snapshots exist yet."}
            </div>
          </div>
        </div>
      ) : (
        <>
          <FilterBar
            schema={schema}
            filters={filters}
            onFilterChange={handleFilterChange}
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
                  <div className={`kpi-value mono ${Math.abs(kpiDelta) < 1e-6 ? "" : kpiDelta > 0 ? "neg" : "pos"}`}>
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

              <ChartsPanel
                timeSeriesTable={tsTable}
                timeAxisName={schema.manifest.time_axis?.name ?? "quarter"}
                metricMeta={metricMeta}
                attributionSteps={attrQ.data?.steps ?? []}
              />

              <ForecastGrid
                arrowTable={matrixTable}
                groupByDim={groupByDim}
                timeAxisName={schema.manifest.time_axis?.name ?? "quarter"}
                metricMeta={metricMeta}
                displayMode={displayMode}
                onCellQuickTweak={(dimVal, q) =>
                  setQuickDraft({ dim: groupByDim, value: dimVal, quarter: q })
                }
              />
            </main>

            <RulesSidebar
              schema={schema}
              activeScenario={activeScenario}
              rules={rules}
              onAddRule={(r) => setRules((prev) => [...prev, r])}
              onToggleRule={(id) =>
                setRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)))
              }
              onMoveRule={handleMoveRule}
              onDeleteRule={(id) => setRules((prev) => prev.filter((r) => r.id !== id))}
              onClearRules={() => setRules([])}
              quickDraft={quickDraft}
            />
          </div>
        </>
      )}

      {commitOpen && (
        <div className="modal-backdrop" onClick={() => setCommitOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Commit Adjustment Set (SR 11-7 Audit)</span>
              <button className="icon-btn" onClick={() => setCommitOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCommit} className="modal-body">
              <div className="field-row">
                <label>Package Name</label>
                <input
                  className="input"
                  required
                  placeholder="e.g., CCAR 2026 Q4 Retail Overlays"
                  value={commitName}
                  onChange={(e) => setCommitName(e.target.value)}
                />
              </div>
              <div className="field-row">
                <label>Reviewer / Modeler</label>
                <input
                  className="input"
                  value={commitUser}
                  onChange={(e) => setCommitUser(e.target.value)}
                />
              </div>
              <div className="field-row">
                <label>Justification &amp; MRM Notes</label>
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder="Document rationale, model limitation addressed, and sunset plan..."
                  value={commitRationale}
                  onChange={(e) => setCommitRationale(e.target.value)}
                />
              </div>
              <div className="commit-summary mono">
                Snapshot: {selectedSnapshotId} · Rules: {rules.filter((r) => r.enabled).length} · Delta:{" "}
                {formatMetric(kpiDelta, metricMeta?.unit, true)}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setCommitOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Immutable Record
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
              <span>Committed Adjustment History · {selectedModelId}</span>
              <button className="icon-btn" onClick={() => setHistoryOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body history-list">
              {(commitsQ.data ?? []).length === 0 ? (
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
                          setHistoryOpen(false);
                        }}
                      >
                        Load Layers Into Workspace
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
