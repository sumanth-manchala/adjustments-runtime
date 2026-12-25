import { Loader2, Moon, Redo2, RotateCcw, Sun, Undo2 } from "lucide-react";
import type { SessionResponse } from "../api/types";

interface TopBarProps {
  activeModelName: string;
  session: SessionResponse | null;
  evalLatencyMs: number | null;
  cacheHit: boolean | null;
  ruleCount: number;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
  onOpenPublish: () => void;
}

export function TopBar({
  activeModelName,
  session,
  evalLatencyMs,
  cacheHit,
  ruleCount,
  theme,
  onToggleTheme,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onReset,
  onOpenPublish,
}: TopBarProps) {
  const renderStatus = () => {
    if (!session) return null;
    if (session.status === "READY") {
      return (
        <span className="status-badge ready" title={session.status_detail}>
          <span className="status-dot" />
          Ready · {session.row_count.toLocaleString()} rows
        </span>
      );
    }
    if (session.status === "FAILED") {
      return (
        <span className="status-badge failed" title={session.error ?? session.status_detail}>
          <span className="status-dot" />
          Failed
        </span>
      );
    }
    return (
      <span className="status-badge starting" title={session.status_detail}>
        <Loader2 size={12} className="spin" />
        {session.status}
      </span>
    );
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="topbar-title">{activeModelName || "Curve Studio"}</div>
        {renderStatus()}
        {evalLatencyMs !== null && (
          <span className="latency-pill mono">
            {cacheHit ? "Cached" : "Evaluated"} {evalLatencyMs.toFixed(1)} ms
          </span>
        )}
      </div>

      <div className="topbar-right">
        <div className="toolbar-icons">
          <button className="icon-btn" onClick={onUndo} disabled={!canUndo} title="Undo">
            <Undo2 size={14} strokeWidth={1.75} />
          </button>
          <button className="icon-btn" onClick={onRedo} disabled={!canRedo} title="Redo">
            <Redo2 size={14} strokeWidth={1.75} />
          </button>
          <button className="icon-btn" onClick={onReset} disabled={ruleCount === 0} title="Reset adjustments">
            <RotateCcw size={14} strokeWidth={1.75} />
          </button>
          <button
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            aria-label="Toggle theme"
          >
            {theme === "light" ? <Moon size={14} strokeWidth={1.75} /> : <Sun size={14} strokeWidth={1.75} />}
          </button>
        </div>
        <button
          className="btn btn-primary"
          onClick={onOpenPublish}
          disabled={session?.status !== "READY"}
        >
          Review &amp; publish ({ruleCount})
        </button>
      </div>
    </header>
  );
}
