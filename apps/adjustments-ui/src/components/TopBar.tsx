import {
  Download,
  GitCompareArrows,
  Loader2,
  Moon,
  PanelLeft,
  PanelRight,
  Redo2,
  RotateCcw,
  Sun,
  Undo2,
} from "lucide-react";
import type { SessionResponse } from "../api/types";

interface TopBarProps {
  activeModelName: string;
  session: SessionResponse | null;
  evalLatencyMs: number | null;
  cacheHit: boolean | null;
  ruleCount: number;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  onToggleLeftRail: () => void;
  onToggleRightRail: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
  onOpenPublish: () => void;
  compareCount?: number;
  onOpenCompare?: () => void;
  onExportPack?: () => void;
  exportingPack?: boolean;
}

export function TopBar({
  activeModelName,
  session,
  evalLatencyMs,
  cacheHit,
  ruleCount,
  theme,
  onToggleTheme,
  leftRailOpen,
  rightRailOpen,
  onToggleLeftRail,
  onToggleRightRail,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onReset,
  onOpenPublish,
  compareCount = 0,
  onOpenCompare,
  onExportPack,
  exportingPack = false,
}: TopBarProps) {
  const isReady = session?.status === "READY";
  const latencyText =
    evalLatencyMs !== null
      ? `${cacheHit ? "Cached" : "Evaluated"} ${evalLatencyMs.toFixed(1)} ms`
      : null;

  const renderStatus = () => {
    if (!session) return null;
    if (session.status === "READY") {
      const fullTitle = [
        session.status_detail,
        `${session.row_count.toLocaleString()} rows`,
        latencyText,
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        <span className="status-badge ready" title={fullTitle}>
          <span className="status-dot" />
          <span>Ready</span>
          <span className="status-rows"> · {session.row_count.toLocaleString()} rows</span>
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
        <Loader2 size={12} className="spin" aria-hidden="true" />
        {session.status}
      </span>
    );
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className={`icon-btn rail-toggle-btn ${leftRailOpen ? "active" : ""}`}
          onClick={onToggleLeftRail}
          aria-expanded={leftRailOpen}
          aria-controls="nav-rail"
          title={leftRailOpen ? "Collapse models & scenarios sidebar" : "Expand models & scenarios sidebar"}
          aria-label={leftRailOpen ? "Collapse models and scenarios sidebar" : "Expand models and scenarios sidebar"}
        >
          <PanelLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <h1 className="topbar-title" title={activeModelName || "Curve Studio"}>
          {activeModelName || "Curve Studio"}
        </h1>
        <span aria-live="polite">{renderStatus()}</span>
        {latencyText && <span className="latency-pill mono">{latencyText}</span>}
      </div>

      <div className="topbar-right">
        <div className="toolbar-icons">
          <button
            type="button"
            className="icon-btn"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo"
            aria-label="Undo last adjustment"
          >
            <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo"
            aria-label="Redo adjustment"
          >
            <Redo2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onReset}
            disabled={ruleCount === 0}
            title="Reset adjustments"
            aria-label="Reset all adjustments"
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            title={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
          >
            {theme === "light" ? (
              <Moon size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sun size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
        {onOpenCompare && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenCompare}
            disabled={!isReady}
            title="Compare drafts and published commits side-by-side"
            aria-label={`Compare scenarios${compareCount > 0 ? ` (${compareCount} active)` : ""}`}
          >
            <GitCompareArrows size={13} strokeWidth={1.75} aria-hidden="true" />
            <span className="btn-label-md">Compare</span>
            {compareCount > 0 && <span className="topbar-badge num">{compareCount}</span>}
          </button>
        )}
        {onExportPack && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onExportPack}
            disabled={!isReady || exportingPack}
            title="Download SR 11-7 audit evidence pack (.zip)"
            aria-label={exportingPack ? "Exporting audit evidence pack" : "Export SR 11-7 audit pack"}
          >
            {exportingPack ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <Download size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span className="btn-label-md">
              {exportingPack ? "Exporting…" : "Export"}
              <span className="btn-label-lg"> pack</span>
            </span>
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={onOpenPublish}
          disabled={!isReady}
          title="Review active layers, save WIP draft, or publish immutable commit"
        >
          <span className="btn-label-full">Review &amp; publish ({ruleCount})</span>
          <span className="btn-label-compact">Publish ({ruleCount})</span>
        </button>
        <button
          type="button"
          className={`icon-btn rail-toggle-btn ${rightRailOpen ? "active" : ""}`}
          onClick={onToggleRightRail}
          aria-expanded={rightRailOpen}
          aria-controls="inspector-rail"
          title={rightRailOpen ? "Collapse layers & precision form sidebar" : "Expand layers & precision form sidebar"}
          aria-label={
            rightRailOpen
              ? "Collapse adjustment layers and precision form sidebar"
              : "Expand adjustment layers and precision form sidebar"
          }
        >
          <PanelRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
