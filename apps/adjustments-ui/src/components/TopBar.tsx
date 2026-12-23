import { CheckCircle2, Database, History, Loader2, Save, XCircle } from "lucide-react";
import type { ModelInfo, SessionResponse } from "../api/types";

interface TopBarProps {
  models: ModelInfo[];
  selectedModelId: string;
  selectedSnapshotId: string;
  onSelectModel: (modelId: string) => void;
  onSelectSnapshot: (snapshotId: string) => void;
  session: SessionResponse | null;
  evalLatencyMs: number | null;
  cacheHit: boolean | null;
  storageInfo: { storage_mode: string; db_dialect: string } | null;
  ruleCount: number;
  onOpenCommit: () => void;
  onOpenHistory: () => void;
}

export function TopBar({
  models,
  selectedModelId,
  selectedSnapshotId,
  onSelectModel,
  onSelectSnapshot,
  session,
  evalLatencyMs,
  cacheHit,
  storageInfo,
  ruleCount,
  onOpenCommit,
  onOpenHistory,
}: TopBarProps) {
  const currentModel = models.find((m) => m.model_id === selectedModelId);

  const renderStatus = () => {
    if (!session) return null;
    if (session.status === "READY") {
      return (
        <span className="status-pill ready" title={session.status_detail}>
          <CheckCircle2 size={14} /> READY · {session.row_count.toLocaleString()} rows
        </span>
      );
    }
    if (session.status === "FAILED") {
      return (
        <span className="status-pill failed" title={session.error ?? session.status_detail}>
          <XCircle size={14} /> FAILED
        </span>
      );
    }
    return (
      <span className="status-pill starting" title={session.status_detail}>
        <Loader2 size={14} className="spin" /> {session.status}
      </span>
    );
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <span className="brand-mark">CCAR</span>
          <div>
            <div className="brand-title">Adjustments Studio</div>
            <div className="brand-sub">
              {storageInfo ? `${storageInfo.storage_mode} · ${storageInfo.db_dialect}` : "Generic Runtime"}
            </div>
          </div>
        </div>

        <div className="control-group">
          <label className="control-label">Model</label>
          <select
            className="select"
            value={selectedModelId}
            onChange={(e) => onSelectModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={m.model_id} value={m.model_id}>
                {m.display_name} ({m.version})
              </option>
            ))}
          </select>
        </div>

        <div className="control-group">
          <label className="control-label">
            <Database size={11} /> Iceberg Snapshot
          </label>
          <select
            className="select mono"
            value={selectedSnapshotId}
            onChange={(e) => onSelectSnapshot(e.target.value)}
            disabled={!currentModel || currentModel.snapshots.length === 0}
          >
            {(currentModel?.snapshots ?? []).map((s, idx) => (
              <option key={s.snapshot_id} value={s.snapshot_id}>
                #{idx === 0 ? "latest" : `v-${idx}`} · {s.snapshot_id.slice(-8)} · {new Date(s.timestamp_ms).toLocaleTimeString()}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="topbar-right">
        {renderStatus()}
        {evalLatencyMs !== null && (
          <span className="metric-pill mono">
            {cacheHit ? "CACHE" : "EVAL"} {evalLatencyMs.toFixed(1)} ms
          </span>
        )}
        <button className="btn btn-secondary" onClick={onOpenHistory} title="View committed SR 11-7 audit history">
          <History size={14} /> History
        </button>
        <button
          className="btn btn-primary"
          onClick={onOpenCommit}
          disabled={session?.status !== "READY"}
        >
          <Save size={14} /> Commit ({ruleCount})
        </button>
      </div>
    </header>
  );
}
