import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  FileEdit,
  Layers,
  Lock,
  Moon,
  Play,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { CommitResponse, DraftResponse, ModelInfo, PersonaType } from "../api/types";
import { AccessibleModal } from "./AccessibleModal";

export interface OpenSessionIntent {
  modelId: string;
  snapshotId: string;
  persona: PersonaType;
  rebasedFromSnapshotId?: string;
  title: string;
  owner: string;
  notes: string;
  governanceMetadata?: Record<string, string>;
  sourceKind: "new" | "draft" | "commit";
  draftId: string | null;
  sourceHash?: string;
  initialRules: DraftResponse["rules"];
}

interface AdjustmentWorkbenchProps {
  models: ModelInfo[];
  drafts: DraftResponse[];
  commits: CommitResponse[];
  healthMeta: string;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenSession: (intent: OpenSessionIntent) => void;
  onDeleteDraft: (id: string) => void;
  onOpenWalkthrough: () => void;
}

interface WorkbenchItem {
  key: string;
  id: string;
  kind: "draft" | "commit";
  persona: PersonaType;
  name: string;
  modelId: string;
  modelName: string;
  snapshotId: string;
  snapshotAvailable: boolean;
  latestSnapshotId: string | null;
  actor: string;
  timestamp: string;
  ruleCount: number;
  targetMetric: string;
  totalDelta: number;
  notes: string;
  governanceMetadata: Record<string, string>;
  stackHash: string;
  rules: DraftResponse["rules"];
}

function formatSummaryDelta(val: number, metricName: string): string {
  if (!Number.isFinite(val)) return "—";
  const sign = val > 0 ? "+" : val < 0 ? "-" : "";
  const abs = Math.abs(val);
  if (metricName.includes("rate") || metricName.includes("ratio") || metricName.includes("pd") || metricName.includes("lgd") || metricName.includes("nim")) {
    return `${sign}${(abs * 100).toFixed(2)}%`;
  }
  return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
}

function formatRelTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.round((Date.now() - ts) / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function AdjustmentWorkbench({
  models,
  drafts,
  commits,
  healthMeta,
  theme,
  onToggleTheme,
  onOpenSession,
  onDeleteDraft,
  onOpenWalkthrough,
}: AdjustmentWorkbenchProps) {
  const [statusTab, setStatusTab] = useState<"all" | "drafts" | "commits">("all");
  const [modelFilter, setModelFilter] = useState("__ALL__");
  const [search, setSearch] = useState("");

  // New adjustment session modal state
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newModelId, setNewModelId] = useState("");
  const [newSnapshotId, setNewSnapshotId] = useState("");
  const [newPersona, setNewPersona] = useState<PersonaType>("risk");
  const [newTitle, setNewTitle] = useState("");
  const [newOwner, setNewOwner] = useState("modeler");

  const modelMap = useMemo(() => {
    const m = new Map<string, ModelInfo>();
    for (const item of models) m.set(item.model_id, item);
    return m;
  }, [models]);

  const selectedNewModel = useMemo(
    () => models.find((m) => m.model_id === newModelId) ?? models[0] ?? null,
    [models, newModelId],
  );

  useEffect(() => {
    if (!newModelId && models.length > 0) {
      setNewModelId(models[0].model_id);
      setNewSnapshotId(models[0].snapshots[0]?.snapshot_id ?? "");
      setNewPersona(models[0].default_persona ?? "risk");
    }
  }, [models, newModelId]);

  const handleSelectNewModel = (modelId: string) => {
    setNewModelId(modelId);
    const m = models.find((x) => x.model_id === modelId);
    setNewSnapshotId(m?.snapshots[0]?.snapshot_id ?? "");
    if (m) {
      setNewPersona(m.default_persona ?? "risk");
    }
  };

  const openNewModalForModel = (modelId?: string) => {
    const target = models.find((m) => m.model_id === modelId) ?? models[0];
    if (target) {
      setNewModelId(target.model_id);
      setNewSnapshotId(target.snapshots[0]?.snapshot_id ?? "");
      setNewPersona(target.default_persona ?? "risk");
      setNewTitle(`${target.display_name.split("(")[0].trim()} · ${target.version} Adjustments`);
    } else {
      setNewTitle("");
    }
    setNewModalOpen(true);
  };

  const handleCreateSession = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNewModel || !newSnapshotId) return;
    const title = newTitle.trim() || `${selectedNewModel.display_name} · Adjustments`;
    setNewModalOpen(false);
    onOpenSession({
      modelId: selectedNewModel.model_id,
      snapshotId: newSnapshotId,
      persona: newPersona,
      title,
      owner: newOwner.trim() || "modeler",
      notes: "",
      governanceMetadata: {},
      sourceKind: "new",
      draftId: null,
      initialRules: [],
    });
  };

  const items = useMemo<WorkbenchItem[]>(() => {
    const buildSnapMeta = (modelId: string, snapId: string) => {
      const m = modelMap.get(modelId);
      const snaps = m?.snapshots ?? [];
      const snapshotAvailable = snaps.some((s) => s.snapshot_id === snapId);
      const latestSnapshotId = snaps[0]?.snapshot_id ?? null;
      return { snapshotAvailable, latestSnapshotId };
    };

    const draftItems: WorkbenchItem[] = drafts.map((d) => {
      const { snapshotAvailable, latestSnapshotId } = buildSnapMeta(d.model_id, d.snapshot_id);
      return {
        key: `draft:${d.id}`,
        id: d.id,
        kind: "draft",
        persona: d.persona ?? modelMap.get(d.model_id)?.default_persona ?? "risk",
        name: d.name,
        modelId: d.model_id,
        modelName: modelMap.get(d.model_id)?.display_name ?? d.model_id,
        snapshotId: d.snapshot_id,
        snapshotAvailable,
        latestSnapshotId,
        actor: d.updated_by,
        timestamp: d.updated_at,
        ruleCount: d.summary?.rule_count ?? d.rules.filter((r) => r.enabled).length,
        targetMetric: d.summary?.target_metric ?? modelMap.get(d.model_id)?.primary_metric ?? "",
        totalDelta: d.summary?.total_delta ?? 0,
        notes: d.notes,
        governanceMetadata: d.governance_metadata ?? {},
        stackHash: d.stack_hash,
        rules: d.rules,
      };
    });

    const commitItems: WorkbenchItem[] = commits.map((c) => {
      const { snapshotAvailable, latestSnapshotId } = buildSnapMeta(c.model_id, c.snapshot_id);
      return {
        key: `commit:${c.id}`,
        id: c.id,
        kind: "commit",
        persona: c.persona ?? modelMap.get(c.model_id)?.default_persona ?? "risk",
        name: c.name,
        modelId: c.model_id,
        modelName: modelMap.get(c.model_id)?.display_name ?? c.model_id,
        snapshotId: c.snapshot_id,
        snapshotAvailable,
        latestSnapshotId,
        actor: c.created_by,
        timestamp: c.created_at,
        ruleCount: c.summary?.rule_count ?? c.rules.filter((r) => r.enabled).length,
        targetMetric: c.summary?.target_metric ?? modelMap.get(c.model_id)?.primary_metric ?? "",
        totalDelta: c.summary?.total_delta ?? 0,
        notes: c.rationale,
        governanceMetadata: c.governance_metadata ?? {},
        stackHash: c.stack_hash,
        rules: c.rules,
      };
    });

    return [...draftItems, ...commitItems].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );
  }, [drafts, commits, modelMap]);

  const handleOpenItem = (item: WorkbenchItem) => {
    const targetSnap = item.snapshotAvailable
      ? item.snapshotId
      : (item.latestSnapshotId ?? item.snapshotId);
    onOpenSession({
      modelId: item.modelId,
      snapshotId: targetSnap,
      persona: item.persona,
      rebasedFromSnapshotId:
        !item.snapshotAvailable && item.latestSnapshotId ? item.snapshotId : undefined,
      title: item.name,
      owner: item.actor,
      notes: item.notes,
      governanceMetadata: item.governanceMetadata,
      sourceKind: item.kind,
      draftId: item.kind === "draft" ? item.id : null,
      sourceHash: item.stackHash,
      initialRules: item.rules,
    });
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (statusTab === "drafts" && item.kind !== "draft") return false;
      if (statusTab === "commits" && item.kind !== "commit") return false;
      if (modelFilter !== "__ALL__" && item.modelId !== modelFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.modelName} ${item.snapshotId} ${item.actor} ${item.notes} ${item.stackHash}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, statusTab, modelFilter, search]);

  return (
    <div className="wb-shell">
      <a href="#workbench-main" className="skip-link">
        Skip to workbench
      </a>

      <header className="wb-header">
        <div className="wb-brand">
          <h1 className="wb-title">Adjustments Workbench</h1>
          <span className="wb-meta mono">{healthMeta}</span>
        </div>
        <div className="wb-header-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onOpenWalkthrough}
          >
            <Play size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Watch walkthrough</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
          >
            {theme === "light" ? (
              <Moon size={15} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sun size={15} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openNewModalForModel()}
            disabled={models.length === 0}
          >
            <Plus size={14} strokeWidth={2} aria-hidden="true" />
            <span>New adjustment</span>
          </button>
        </div>
      </header>

      <main id="workbench-main" className="wb-main" tabIndex={-1}>
        <div className="wb-container">
          {/* Summary Stats */}
          <section className="wb-stats" aria-label="Workbench summary">
            <div className="wb-stat-card">
              <div className="wb-stat-label">Active drafts (WIP)</div>
              <div className="wb-stat-value num">{drafts.length}</div>
            </div>
            <div className="wb-stat-card">
              <div className="wb-stat-label">Published (SR 11-7)</div>
              <div className="wb-stat-value num">{commits.length}</div>
            </div>
            <div className="wb-stat-card">
              <div className="wb-stat-label">Registered models</div>
              <div className="wb-stat-value num">{models.length}</div>
            </div>
            <div className="wb-stat-card">
              <div className="wb-stat-label">Iceberg snapshots</div>
              <div className="wb-stat-value num">
                {models.reduce((acc, m) => acc + m.snapshots.length, 0)}
              </div>
            </div>
          </section>

          {/* Adjustments List Card */}
          <section className="wb-card" aria-label="Adjustment sessions">
            <div className="wb-toolbar">
              <div className="wb-tabs" role="tablist" aria-label="Filter adjustments by status">
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "all"}
                  className={`wb-tab ${statusTab === "all" ? "active" : ""}`}
                  onClick={() => setStatusTab("all")}
                >
                  All ({items.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "drafts"}
                  className={`wb-tab ${statusTab === "drafts" ? "active" : ""}`}
                  onClick={() => setStatusTab("drafts")}
                >
                  In progress ({drafts.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "commits"}
                  className={`wb-tab ${statusTab === "commits" ? "active" : ""}`}
                  onClick={() => setStatusTab("commits")}
                >
                  Published ({commits.length})
                </button>
              </div>

              <div className="wb-toolbar-right">
                <label className="wb-search">
                  <Search size={13} strokeWidth={1.75} aria-hidden="true" />
                  <input
                    type="search"
                    className="wb-search-input"
                    placeholder="Filter by name, owner, snapshot…"
                    aria-label="Filter adjustments"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                <select
                  className="select select-sm"
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  aria-label="Filter by model"
                >
                  <option value="__ALL__">All models</option>
                  {models.map((m) => (
                    <option key={m.model_id} value={m.model_id}>
                      {m.display_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredItems.length === 0 ? (
              <div className="wb-empty">
                <div className="wb-empty-title">
                  {items.length === 0
                    ? "No adjustment sessions saved yet"
                    : "No adjustments match your current filter"}
                </div>
                <p className="wb-empty-sub">
                  {items.length === 0
                    ? "Start a new adjustment session below — you'll lock the model and Iceberg snapshot upfront, then tweak curves and save WIP drafts or publish SR 11-7 commits."
                    : "Try clearing the search query or switching tabs."}
                </p>
                {items.length === 0 && models.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => openNewModalForModel()}
                  >
                    <Plus size={14} strokeWidth={2} aria-hidden="true" />
                    <span>Create your first adjustment</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="wb-table-wrap">
                <table className="wb-table">
                  <thead>
                    <tr>
                      <th scope="col">Adjustment</th>
                      <th scope="col">Locked model &amp; snapshot</th>
                      <th scope="col">Layers &amp; delta</th>
                      <th scope="col">Updated</th>
                      <th scope="col" className="wb-col-actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((item) => (
                      <tr key={item.key}>
                        <td>
                          <div className="wb-row-title-wrap">
                            <button
                              type="button"
                              className="wb-row-link"
                              disabled={!item.snapshotAvailable && !item.latestSnapshotId}
                              onClick={() => handleOpenItem(item)}
                            >
                              {item.name}
                            </button>
                            <span className={`wb-status-pill ${item.kind}`}>
                              {item.kind === "draft" ? (
                                <>
                                  <FileEdit size={10} strokeWidth={2} aria-hidden="true" />
                                  WIP Draft
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 size={10} strokeWidth={2} aria-hidden="true" />
                                  Published
                                </>
                              )}
                            </span>
                            <span className={`wb-persona-pill ${item.persona}`}>
                              {item.persona === "finance" ? "Finance" : "Risk"}
                            </span>
                          </div>
                          {item.notes && <div className="wb-row-notes">{item.notes}</div>}
                        </td>
                        <td>
                          <div className="wb-model-cell">
                            <span className="wb-model-name">{item.modelName}</span>
                            <span
                              className={`wb-snap-pill mono ${item.snapshotAvailable ? "" : "expired"}`}
                              title={
                                item.snapshotAvailable
                                  ? `Locked Iceberg snapshot ${item.snapshotId}`
                                  : `Original snapshot ${item.snapshotId} is no longer in Iceberg — opening rebases layers onto latest snapshot ${item.latestSnapshotId ?? ""}`
                              }
                            >
                              <Lock size={10} strokeWidth={2} aria-hidden="true" />
                              <span>snap {item.snapshotId.slice(-8)}</span>
                              {!item.snapshotAvailable && (
                                <span className="wb-snap-expired-tag">expired</span>
                              )}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="wb-impact-cell num">
                            <span className="wb-layers-tag">
                              <Layers size={11} strokeWidth={1.75} aria-hidden="true" />
                              {item.ruleCount} {item.ruleCount === 1 ? "layer" : "layers"}
                            </span>
                            <span className="wb-delta-tag mono">
                              Δ {formatSummaryDelta(item.totalDelta, item.targetMetric)}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="wb-time-cell">
                            <span>{item.actor}</span>
                            <span className="wb-time-sub" title={new Date(item.timestamp).toLocaleString()}>
                              <Clock size={10} strokeWidth={1.75} aria-hidden="true" />
                              {formatRelTime(item.timestamp)}
                            </span>
                          </div>
                        </td>
                        <td className="wb-col-actions">
                          <div className="wb-row-actions">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!item.snapshotAvailable && !item.latestSnapshotId}
                              title={
                                !item.snapshotAvailable && item.latestSnapshotId
                                  ? `Rebase saved layers onto latest snapshot ${item.latestSnapshotId.slice(-8)}`
                                  : undefined
                              }
                              onClick={() => handleOpenItem(item)}
                            >
                              <span>
                                {!item.snapshotAvailable
                                  ? "Rebase"
                                  : item.kind === "draft"
                                    ? "Resume"
                                    : "Open"}
                              </span>
                              <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                            {item.kind === "draft" && (
                              <button
                                type="button"
                                className="icon-btn danger"
                                onClick={() => onDeleteDraft(item.id)}
                                title={`Delete draft ${item.name}`}
                                aria-label={`Delete draft ${item.name}`}
                              >
                                <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Quick-Start Models Shelf */}
          {models.length > 0 && (
            <section className="wb-models-section" aria-label="Start new adjustment by model">
              <div className="wb-section-head">
                <h2 className="wb-section-title">Start a new adjustment session</h2>
                <span className="wb-section-sub">
                  Model and base Iceberg snapshot are pinned once a session starts
                </span>
              </div>
              <div className="wb-models-grid">
                {models.map((m) => {
                  const latest = m.snapshots[0];
                  return (
                    <div key={m.model_id} className="wb-model-card">
                      <div className="wb-model-card-top">
                        <div>
                          <div className="wb-model-card-title-row">
                            <span className="wb-model-card-title">{m.display_name}</span>
                            <span className={`wb-persona-pill ${m.default_persona ?? "risk"}`}>
                              {m.default_persona === "finance" ? "Finance" : "Risk"}
                            </span>
                          </div>
                          <div className="wb-model-card-meta mono">
                            {m.version} · {m.snapshots.length}{" "}
                            {m.snapshots.length === 1 ? "snapshot" : "snapshots"}
                            {latest ? ` · latest ${latest.snapshot_id.slice(-8)}` : ""}
                          </div>
                        </div>
                      </div>
                      <p className="wb-model-card-desc">{m.description}</p>
                      <div className="wb-model-card-footer">
                        <span className="wb-model-card-rows num">
                          {latest ? `${latest.row_count.toLocaleString()} cohort rows` : "No snapshots"}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!latest}
                          onClick={() => openNewModalForModel(m.model_id)}
                        >
                          <span>Start session</span>
                          <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </main>

      {/* New Adjustment Session Modal */}
      {newModalOpen && (
        <AccessibleModal
          titleId="new-session-modal-title"
          onClose={() => setNewModalOpen(false)}
          className="modal modal-wide"
        >
          <div className="modal-header">
            <h2 id="new-session-modal-title" className="modal-title-heading">
              Start new adjustment session
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setNewModalOpen(false)}
              aria-label="Close new adjustment dialog"
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <form onSubmit={handleCreateSession} className="modal-body">
            <div className="field-row">
              <span className="ctrl-label">1. Select model</span>
              <div className="wb-picker-grid" role="radiogroup" aria-label="Select model">
                {models.map((m) => {
                  const selected = selectedNewModel?.model_id === m.model_id;
                  return (
                    <button
                      key={m.model_id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`wb-picker-card ${selected ? "selected" : ""}`}
                      onClick={() => handleSelectNewModel(m.model_id)}
                    >
                      <span className="wb-picker-title">{m.display_name}</span>
                      <span className="wb-picker-sub mono">
                        {m.version} · {m.snapshots.length} snapshots
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="new-session-snapshot">2. Base Iceberg snapshot (locked)</label>
                <select
                  id="new-session-snapshot"
                  className="select mono"
                  value={newSnapshotId}
                  onChange={(e) => setNewSnapshotId(e.target.value)}
                  disabled={!selectedNewModel || selectedNewModel.snapshots.length === 0}
                >
                  {(selectedNewModel?.snapshots ?? []).map((s, idx) => (
                    <option key={s.snapshot_id} value={s.snapshot_id}>
                      {idx === 0 ? "Latest" : `v-${idx}`} · snap {s.snapshot_id.slice(-8)} ·{" "}
                      {s.row_count.toLocaleString()} rows
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="new-session-persona">3. Modeller persona (locked)</label>
                <select
                  id="new-session-persona"
                  className="select"
                  value={newPersona}
                  onChange={(e) => setNewPersona(e.target.value as PersonaType)}
                >
                  <option value="risk">Risk Modeller (Credit / MRM)</option>
                  <option value="finance">Finance Modeller (PPNR / FP&amp;A / Treasury)</option>
                </select>
              </div>
            </div>

            <div className="wb-lock-notice">
              <Lock size={12} strokeWidth={2} aria-hidden="true" />
              <span>
                {newPersona === "finance"
                  ? "Finance persona opens a P&L Statement-first grid with inline top-down breakback and ALCO/CFO governance."
                  : "Risk persona opens Curve Studio first for parameter shocks, recursion, and SR 11-7 attribution."}
              </span>
            </div>

            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="new-session-name">4. Adjustment session name</label>
                <input
                  id="new-session-name"
                  className="input"
                  required
                  placeholder="e.g., CCAR 2026 Q4 Card PD Overlays"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
              </div>
              <div className="field-row">
                <label htmlFor="new-session-owner">Modeler / owner</label>
                <input
                  id="new-session-owner"
                  className="input"
                  value={newOwner}
                  onChange={(e) => setNewOwner(e.target.value)}
                />
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setNewModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!selectedNewModel || !newSnapshotId}
              >
                <span>Start adjustment session</span>
                <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </div>
  );
}
