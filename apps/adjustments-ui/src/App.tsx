import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import { Download, GitCompareArrows, History, Loader2, Play, Trash2, X } from "lucide-react";
import { api, formatMetric, isDeltaFavorable } from "./api/client";
import type {
  AdjustmentRule,
  CommitResponse,
  CompareSeries,
  DraftResponse,
  SessionResponse,
} from "./api/types";
import { AccessibleModal } from "./components/AccessibleModal";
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
  const [leftRailOpen, setLeftRailOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1120 : true,
  );
  const [rightRailOpen, setRightRailOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );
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
  const [drillDownDim, setDrillDownDim] = useState<string | null>(null);
  const [activeMetric, setActiveMetric] = useState("");
  const [displayMode, setDisplayMode] = useState<"adj" | "base" | "delta">("adj");
  const [quickDraft, setQuickDraft] = useState<{ dim: string; value: string; period: string | number | null } | null>(null);

  const [matrixTable, setMatrixTable] = useState<Table | null>(null);
  const [childMatrixTable, setChildMatrixTable] = useState<Table | null>(null);
  const [tsTable, setTsTable] = useState<Table | null>(null);
  const [inputSeriesTable, setInputSeriesTable] = useState<Table | null>(null);
  const [evalMeta, setEvalMeta] = useState<{ latency: number; hit: boolean; hash: string } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Side-by-side comparison & SR 11-7 export
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareTargets, setCompareTargets] = useState<{ id: string; kind: "draft" | "commit" }[]>([]);
  const [compareSeries, setCompareSeries] = useState<CompareSeries[]>([]);
  const [exportingPack, setExportingPack] = useState(false);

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
    setChildMatrixTable(null);
    setTsTable(null);
    setInputSeriesTable(null);
    setEvalMeta(null);
    setRules([]);
    setPast([]);
    setFuture([]);
    setActiveDraftId(null);
    setDrillDownDim(null);
    setCompareTargets([]);
    setCompareSeries([]);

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
    setDrillDownDim(null);
    setActiveMetric(schema.primary_metric);
  }, [schema?.session_id]);

  useEffect(() => {
    if (drillDownDim && drillDownDim === groupByDim) {
      setDrillDownDim(null);
    }
  }, [groupByDim, drillDownDim]);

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

        const activeDrillDown =
          drillDownDim && drillDownDim !== groupByDim && schema.manifest.columns[drillDownDim]
            ? drillDownDim
            : null;

        const [matTbl, outTbl, inTbl, childTbl] = await Promise.all([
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
          activeDrillDown
            ? api.queryArrow(sessionId, {
                stack_hash: evalRes.stack_hash,
                group_by: [groupByDim, activeDrillDown, activeTimeAxis],
                filters,
                metrics: [activeMetric],
              })
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setMatrixTable(matTbl);
        setChildMatrixTable(childTbl);
        setTsTable(outTbl);
        setInputSeriesTable(inTbl);
      } catch (err) {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sessionId, isReady, schema, rules, filters, activeTimeAxis, groupByDim, drillDownDim, activeMetric, activeInputMetric]);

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
    enabled: !!selectedModelId,
  });

  const commitsQ = useQuery<CommitResponse[]>({
    queryKey: ["commits", selectedModelId],
    queryFn: () => api.listCommits(selectedModelId),
    enabled: !!selectedModelId,
  });

  const currentModel = models.find((m) => m.model_id === selectedModelId);
  const metricMeta = useMemo(() => schema?.manifest.columns[activeMetric], [schema, activeMetric]);
  const inputMeta = useMemo(() => schema?.manifest.columns[activeInputMetric], [schema, activeInputMetric]);
  const timeAxisMeta = useMemo(() => schema?.manifest.columns[activeTimeAxis], [schema, activeTimeAxis]);
  const drillDownOptions = useMemo(
    () => (schema ? schema.manifest.dimensions.filter((d) => d.name !== groupByDim) : []),
    [schema, groupByDim],
  );

  useEffect(() => {
    if (
      !sessionId ||
      !isReady ||
      !schema ||
      !activeTimeAxis ||
      !activeMetric ||
      !schema.manifest.columns[activeTimeAxis] ||
      !schema.manifest.columns[activeMetric] ||
      compareTargets.length === 0
    ) {
      setCompareSeries([]);
      return;
    }

    const drafts = draftsQ.data ?? [];
    const commits = commitsQ.data ?? [];
    const resolved = compareTargets
      .map((t) => {
        if (t.kind === "draft") {
          const d = drafts.find((x) => x.id === t.id);
          return d ? { id: d.id, kind: "draft" as const, label: d.name, rules: d.rules } : null;
        }
        const c = commits.find((x) => x.id === t.id);
        return c ? { id: c.id, kind: "commit" as const, label: c.name, rules: c.rules } : null;
      })
      .filter(
        (x): x is { id: string; kind: "draft" | "commit"; label: string; rules: AdjustmentRule[] } => x !== null,
      );

    if (resolved.length === 0) {
      setCompareSeries([]);
      return;
    }

    let cancelled = false;
    const palette = theme === "dark" ? ["#818cf8", "#f59e0b"] : ["#6366f1", "#d97706"];
    const isAvg = metricMeta?.agg === "weighted_avg";

    (async () => {
      try {
        const tables = await Promise.all(
          resolved.map((item) =>
            api.queryArrow(sessionId, {
              rules: item.rules,
              group_by: [activeTimeAxis],
              filters,
              metrics: [activeMetric],
            }),
          ),
        );
        if (cancelled) return;

        const nextSeries: CompareSeries[] = resolved.map((item, idx) => {
          const tbl = tables[idx];
          const tVec = tbl.getChild(activeTimeAxis);
          const adjVec = tbl.getChild(`${activeMetric}_adj`);
          const periods: (string | number)[] = [];
          const values: number[] = [];

          if (tVec && adjVec) {
            for (let i = 0; i < tbl.numRows; i++) {
              const rawP = tVec.get(i);
              const p = typeof rawP === "number" ? rawP : String(rawP);
              periods.push(p);
              values.push(Number(adjVec.get(i) ?? 0));
            }
          }

          const sum = values.reduce((acc, v) => acc + v, 0);
          const total = isAvg && values.length > 0 ? sum / values.length : sum;

          return {
            id: `${item.kind}:${item.id}`,
            kind: item.kind,
            label: item.label,
            color: palette[idx % palette.length],
            periods,
            values,
            total,
          };
        });

        setCompareSeries(nextSeries);
      } catch (err) {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    sessionId,
    isReady,
    schema,
    activeTimeAxis,
    activeMetric,
    metricMeta?.agg,
    filters,
    compareTargets,
    draftsQ.data,
    commitsQ.data,
    theme,
  ]);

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
    setDrillDownDim(null);
    setActiveMetric("");
    setFilters({});
    setCompareTargets([]);
    setCompareSeries([]);
  };

  const toggleCompareTarget = (id: string, kind: "draft" | "commit") => {
    setCompareTargets((prev) => {
      const exists = prev.some((t) => t.id === id && t.kind === kind);
      if (exists) return prev.filter((t) => !(t.id === id && t.kind === kind));
      if (prev.length >= 2) return prev;
      return [...prev, { id, kind }];
    });
  };

  const handleExportPack = async () => {
    if (!sessionId || !activeMetric || exportingPack) return;
    setExportingPack(true);
    try {
      const activeModelName = currentModel?.display_name ?? selectedModelId;
      const { blob, filename } = await api.exportAuditPack(sessionId, {
        name: pkgName.trim() || `${activeModelName} Audit Pack`,
        rationale: pkgNotes.trim(),
        created_by: pkgUser.trim() || "modeler",
        rules,
        target_metric: activeMetric,
        group_by: drillDownDim ? [groupByDim, drillDownDim] : [groupByDim],
        time_axis: activeTimeAxis,
        filters,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast(`Exported ${filename}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingPack(false);
    }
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
      setCompareTargets((prev) => prev.filter((t) => !(t.kind === "draft" && t.id === id)));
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
    <div
      className="app-frame"
      data-left-open={leftRailOpen ? "true" : "false"}
      data-right-open={rightRailOpen ? "true" : "false"}
    >
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      {/* Left Navigation Rail (Stageshow Sidebar App Anatomy) */}
      {leftRailOpen && (
      <nav id="nav-rail" className="nav-rail" aria-label="Models and scenarios">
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
              type="button"
              key={m.model_id}
              className={`rail-item ${m.model_id === selectedModelId ? "active" : ""}`}
              aria-current={m.model_id === selectedModelId ? "true" : undefined}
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
                    type="button"
                    key={String(val)}
                    className={`scenario-row ${active ? "active" : ""}`}
                    aria-pressed={active}
                    onClick={() => handleFilterChange(scenarioAxis.name, String(val))}
                  >
                    <span className="scenario-dot" aria-hidden="true" />
                    <span>{String(val)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="rail-footer">
          <button type="button" className="rail-link" onClick={() => setHistoryOpen(true)}>
            <History size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Drafts &amp; history</span>
          </button>
          <button type="button" className="rail-link" onClick={() => setDemoOpen(true)}>
            <Play size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Watch walkthrough</span>
          </button>
        </div>
      </nav>
      )}

      {/* Center Primary Surface */}
      <main id="main-content" className="main-surface" tabIndex={-1}>
        <TopBar
          activeModelName={currentModel?.display_name ?? "Curve Studio"}
          session={sessionQ.data ?? null}
          evalLatencyMs={evalMeta?.latency ?? null}
          cacheHit={evalMeta?.hit ?? null}
          ruleCount={activeRuleCount}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
          leftRailOpen={leftRailOpen}
          rightRailOpen={rightRailOpen}
          onToggleLeftRail={() => setLeftRailOpen((o) => !o)}
          onToggleRightRail={() => setRightRailOpen((o) => !o)}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onReset={() => updateRules(() => [])}
          onOpenPublish={() => setPublishOpen(true)}
          compareCount={compareTargets.length}
          onOpenCompare={() => setCompareOpen(true)}
          onExportPack={handleExportPack}
          exportingPack={exportingPack}
        />

        {errorBanner && (
          <div className="error-banner" role="alert" aria-live="assertive">
            <span>{errorBanner}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setErrorBanner(null)}
              aria-label="Dismiss error"
            >
              <X size={14} aria-hidden="true" />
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
                  compareSeries={compareSeries}
                />
              </div>

              <ForecastGrid
                arrowTable={matrixTable}
                groupByDim={groupByDim}
                timeAxisName={activeTimeAxis}
                metricMeta={metricMeta}
                displayMode={displayMode}
                theme={theme}
                drillDownDim={drillDownDim}
                drillDownOptions={drillDownOptions}
                onChangeDrillDownDim={(dim) => setDrillDownDim(dim && dim !== groupByDim ? dim : null)}
                childArrowTable={childMatrixTable}
                onCellQuickTweak={(dimVal, period, childDimVal) => {
                  setRightRailOpen(true);
                  setQuickDraft(
                    childDimVal && drillDownDim
                      ? { dim: drillDownDim, value: childDimVal, period }
                      : { dim: groupByDim, value: dimVal, period },
                  );
                }}
              />
            </div>
          </>
        )}
      </main>

      {/* Right Inspector Rail */}
      {rightRailOpen &&
        (schema ? (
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
          <aside id="inspector-rail" className="inspector-rail">
            <div className="inspector-body">
              <div className="inspector-heading">Layer stack</div>
              <p className="inspector-hint">Waiting for schema metadata…</p>
            </div>
          </aside>
        ))}

      {/* Review & Publish Modal */}
      {publishOpen && (
        <AccessibleModal
          titleId="publish-modal-title"
          onClose={() => setPublishOpen(false)}
          className="modal modal-wide"
        >
          <div className="modal-header">
            <h2 id="publish-modal-title" className="modal-title-heading">
              Review &amp; publish package (SR 11-7)
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPublishOpen(false)}
              aria-label="Close review and publish dialog"
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <form onSubmit={handlePublishCommit} className="modal-body">
            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="pkg-name-input">Package name</label>
                <input
                  id="pkg-name-input"
                  className="input"
                  required
                  placeholder="e.g., CCAR 2026 Q4 Overlays"
                  value={pkgName}
                  onChange={(e) => setPkgName(e.target.value)}
                />
              </div>
              <div className="field-row">
                <label htmlFor="pkg-user-input">Reviewer / modeler</label>
                <input
                  id="pkg-user-input"
                  className="input"
                  value={pkgUser}
                  onChange={(e) => setPkgUser(e.target.value)}
                />
              </div>
            </div>
            <div className="field-row">
              <label htmlFor="pkg-notes-input">Executive rationale &amp; sunset plan</label>
              <textarea
                id="pkg-notes-input"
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
            <div className="modal-footer modal-footer-split">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleExportPack}
                disabled={exportingPack || !isReady}
              >
                {exportingPack ? (
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                ) : (
                  <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>{exportingPack ? "Exporting…" : "Export SR 11-7 pack (.zip)"}</span>
              </button>
              <div className="modal-footer-right">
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
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Drafts & Published History Modal */}
      {historyOpen && (
        <AccessibleModal
          titleId="history-modal-title"
          onClose={() => setHistoryOpen(false)}
          className="modal modal-wide"
        >
          <div className="modal-header">
            <h2 id="history-modal-title" className="modal-title-heading">
              Drafts &amp; published history · {selectedModelId}
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setHistoryOpen(false)}
              aria-label="Close history dialog"
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="modal-tabs" role="tablist" aria-label="History views">
            <button
              type="button"
              id="history-tab-drafts"
              role="tab"
              aria-selected={historyTab === "drafts"}
              aria-controls="history-tabpanel"
              className={`inspector-tab ${historyTab === "drafts" ? "active" : ""}`}
              onClick={() => setHistoryTab("drafts")}
            >
              Saved drafts ({(draftsQ.data ?? []).length})
            </button>
            <button
              type="button"
              id="history-tab-commits"
              role="tab"
              aria-selected={historyTab === "commits"}
              aria-controls="history-tabpanel"
              className={`inspector-tab ${historyTab === "commits" ? "active" : ""}`}
              onClick={() => setHistoryTab("commits")}
            >
              Published commits ({(commitsQ.data ?? []).length})
            </button>
          </div>
          <div
            id="history-tabpanel"
            role="tabpanel"
            aria-labelledby={historyTab === "drafts" ? "history-tab-drafts" : "history-tab-commits"}
            className="modal-body history-list"
          >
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
                        type="button"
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
                      <button
                        type="button"
                        className="icon-btn danger"
                        onClick={() => handleDeleteDraft(d.id)}
                        title="Delete draft"
                        aria-label={`Delete draft ${d.name}`}
                      >
                        <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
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
                      type="button"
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
        </AccessibleModal>
      )}

      {/* Compare Drafts & Commits Modal */}
      {compareOpen && (
        <AccessibleModal
          titleId="compare-modal-title"
          onClose={() => setCompareOpen(false)}
          className="modal modal-wide"
        >
          <div className="modal-header">
            <h2 id="compare-modal-title" className="modal-header-title modal-title-heading">
              <GitCompareArrows size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>Compare scenarios · {currentModel?.display_name ?? selectedModelId}</span>
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setCompareOpen(false)}
              aria-label="Close compare scenarios dialog"
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="modal-body history-list">
            <div className="compare-modal-intro">
              <span>
                Overlay up to 2 saved drafts or published commits against the active sandbox ({compareTargets.length}
                /2 selected).
              </span>
              {compareTargets.length > 0 && (
                <button type="button" className="link-btn" onClick={() => setCompareTargets([])}>
                  Clear selection
                </button>
              )}
            </div>

            {(draftsQ.data ?? []).length === 0 && (commitsQ.data ?? []).length === 0 ? (
              <div className="empty-state">
                No saved drafts or published commits exist yet for this model. Use{" "}
                <strong>Review &amp; publish</strong> to save a WIP draft or publish a commit, then select up to two
                here for side-by-side comparison.
              </div>
            ) : (
              <>
                <div className="compare-section">
                  <div className="compare-section-title">
                    Saved drafts ({(draftsQ.data ?? []).length})
                  </div>
                  {(draftsQ.data ?? []).length === 0 ? (
                    <div className="empty-state">No saved drafts yet.</div>
                  ) : (
                    <div className="compare-list">
                      {(draftsQ.data ?? []).map((d) => {
                        const selIdx = compareTargets.findIndex((t) => t.kind === "draft" && t.id === d.id);
                        const checked = selIdx >= 0;
                        const disabled = !checked && compareTargets.length >= 2;
                        const swatchColor =
                          checked
                            ? (theme === "dark" ? ["#818cf8", "#f59e0b"] : ["#6366f1", "#d97706"])[selIdx % 2]
                            : undefined;
                        return (
                          <label
                            key={d.id}
                            className={`compare-option ${checked ? "selected" : ""} ${disabled ? "disabled" : ""}`}
                          >
                            <input
                              type="checkbox"
                              className="compare-option-check"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => toggleCompareTarget(d.id, "draft")}
                            />
                            <div className="compare-option-body">
                              <div className="compare-option-top">
                                <span className="compare-option-name">
                                  {swatchColor && (
                                    <span
                                      className="compare-swatch"
                                      style={{ backgroundColor: swatchColor }}
                                      aria-hidden="true"
                                    />
                                  )}
                                  <strong>{d.name}</strong>
                                </span>
                                <span className="mono chip">Draft · {d.stack_hash}</span>
                              </div>
                              <div className="compare-option-meta mono">
                                {d.updated_by} · {new Date(d.updated_at).toLocaleString()} · {d.summary.rule_count}{" "}
                                rules · Δ {formatMetric(d.summary.total_delta, metricMeta?.unit, true)}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="compare-section">
                  <div className="compare-section-title">
                    Published commits ({(commitsQ.data ?? []).length})
                  </div>
                  {(commitsQ.data ?? []).length === 0 ? (
                    <div className="empty-state">No published commits yet.</div>
                  ) : (
                    <div className="compare-list">
                      {(commitsQ.data ?? []).map((c) => {
                        const selIdx = compareTargets.findIndex((t) => t.kind === "commit" && t.id === c.id);
                        const checked = selIdx >= 0;
                        const disabled = !checked && compareTargets.length >= 2;
                        const swatchColor =
                          checked
                            ? (theme === "dark" ? ["#818cf8", "#f59e0b"] : ["#6366f1", "#d97706"])[selIdx % 2]
                            : undefined;
                        return (
                          <label
                            key={c.id}
                            className={`compare-option ${checked ? "selected" : ""} ${disabled ? "disabled" : ""}`}
                          >
                            <input
                              type="checkbox"
                              className="compare-option-check"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => toggleCompareTarget(c.id, "commit")}
                            />
                            <div className="compare-option-body">
                              <div className="compare-option-top">
                                <span className="compare-option-name">
                                  {swatchColor && (
                                    <span
                                      className="compare-swatch"
                                      style={{ backgroundColor: swatchColor }}
                                      aria-hidden="true"
                                    />
                                  )}
                                  <strong>{c.name}</strong>
                                </span>
                                <span className="mono chip">Commit · {c.stack_hash}</span>
                              </div>
                              <div className="compare-option-meta mono">
                                {c.created_by} · {new Date(c.created_at).toLocaleString()} · {c.summary.rule_count}{" "}
                                rules · Δ {formatMetric(c.summary.total_delta, metricMeta?.unit, true)}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={compareTargets.length === 0}
                onClick={() => setCompareTargets([])}
              >
                Clear selection
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setCompareOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {demoOpen && <StageshowDemoModal theme={theme} onClose={() => setDemoOpen(false)} />}

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {toastMsg ?? ""}
      </div>
      {toastMsg && (
        <div className="toast" aria-hidden="true">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
