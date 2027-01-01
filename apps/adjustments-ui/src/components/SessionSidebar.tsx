import { useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  History,
  Lock,
  Play,
  SlidersHorizontal,
  Table2,
} from "lucide-react";
import {
  isEditableByPersona,
  isVisibleToPersona,
  type AdjustmentRule,
  type ModelInfo,
  type PersonaType,
  type SchemaResponse,
  type SessionResponse,
} from "../api/types";

interface SessionSidebarProps {
  model: ModelInfo | undefined;
  snapshotId: string;
  persona: PersonaType;
  session: SessionResponse | null;
  schema: SchemaResponse | null;
  rules: AdjustmentRule[];
  filters: Record<string, (string | number)[]>;
  activeTimeAxis: string;
  activeInputMetric: string;
  activeMetric: string;
  groupByDim: string;
  onBackToWorkbench: () => void;
  onScenarioChange: (scenarioCol: string, value: string) => void;
  onToggleDimensionValue: (dim: string, value: string | number) => void;
  onClearDimension: (dim: string) => void;
  onClearAllSlices: () => void;
  onTimeAxisChange: (axis: string) => void;
  onInputMetricChange: (metric: string) => void;
  onMetricChange: (metric: string) => void;
  onGroupByChange: (dim: string) => void;
  onOpenHistory: () => void;
  onOpenWalkthrough: () => void;
}

export function SessionSidebar({
  model,
  snapshotId,
  persona,
  session,
  schema,
  rules,
  filters,
  activeTimeAxis,
  activeInputMetric,
  activeMetric,
  groupByDim,
  onBackToWorkbench,
  onScenarioChange,
  onToggleDimensionValue,
  onClearDimension,
  onClearAllSlices,
  onTimeAxisChange,
  onInputMetricChange,
  onMetricChange,
  onGroupByChange,
  onOpenHistory,
  onOpenWalkthrough,
}: SessionSidebarProps) {
  const [contextOpen, setContextOpen] = useState(true);
  const [slicesOpen, setSlicesOpen] = useState(true);
  const [expandedDim, setExpandedDim] = useState<string | null>(null);
  const [axesOpen, setAxesOpen] = useState(false);

  const scenarioAxis = schema?.manifest.scenario_axis ?? null;
  const editableInputs = useMemo(
    () =>
      schema
        ? schema.manifest.input_metrics.filter((m) => isEditableByPersona(m, persona))
        : [],
    [schema, persona],
  );
  const dollarOverlays = useMemo(
    () => editableInputs.filter((m) => m.agg === "sum"),
    [editableInputs],
  );
  const rateDrivers = useMemo(
    () => editableInputs.filter((m) => m.agg !== "sum"),
    [editableInputs],
  );
  const outputMetrics = useMemo(
    () =>
      schema
        ? schema.manifest.output_metrics.filter((m) => isVisibleToPersona(m, persona))
        : [],
    [schema, persona],
  );
  const regularDims = schema?.manifest.dimensions ?? [];
  const timeAxes = schema?.manifest.time_axes ?? [];

  const activeScenario =
    scenarioAxis && filters[scenarioAxis.name]?.[0] !== undefined
      ? String(filters[scenarioAxis.name][0])
      : "";

  // Count enabled rules per scenario & per input metric so users see where edits live
  const scenarioRuleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!scenarioAxis) return counts;
    for (const r of rules) {
      if (!r.enabled) continue;
      const scVals = r.filters[scenarioAxis.name];
      if (!scVals || scVals.length === 0) {
        counts.set("__ALL__", (counts.get("__ALL__") ?? 0) + 1);
      } else {
        for (const v of scVals) {
          const k = String(v);
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [rules, scenarioAxis]);

  const inputRuleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rules) {
      if (!r.enabled) continue;
      counts.set(r.target_metric, (counts.get(r.target_metric) ?? 0) + 1);
    }
    return counts;
  }, [rules]);

  const activeSliceCount = useMemo(() => {
    const scName = scenarioAxis?.name;
    return Object.entries(filters).filter(([k, vals]) => k !== scName && vals.length > 0).length;
  }, [filters, scenarioAxis]);

  const activeScenarioEditCount =
    (activeScenario ? (scenarioRuleCounts.get(activeScenario) ?? 0) : 0) +
    (scenarioRuleCounts.get("__ALL__") ?? 0);
  const activeInputEditCount = inputRuleCounts.get(activeInputMetric) ?? 0;

  const activeInputLabel =
    editableInputs.find((m) => m.name === activeInputMetric)?.label ?? activeInputMetric;
  const activeOutputLabel =
    outputMetrics.find((m) => m.name === activeMetric)?.label ?? activeMetric;
  const activeTimeLabel =
    timeAxes.find((t) => t.name === activeTimeAxis)?.label ?? activeTimeAxis;
  const activeGroupLabel =
    regularDims.find((d) => d.name === groupByDim)?.label ?? groupByDim;

  return (
    <nav id="nav-rail" className="nav-rail session-rail" aria-label="Session context and model controls">
      {/* Back to Workbench + Locked Model/Snapshot Card */}
      <div className="rail-locked-top">
        <button type="button" className="rail-back-btn" onClick={onBackToWorkbench}>
          <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Workbench</span>
        </button>

        <div
          className="locked-context-card"
          title={`Locked to ${model?.display_name ?? session?.model_id ?? "model"} · Iceberg snapshot ${snapshotId} · ${persona === "finance" ? "Finance" : "Risk"} persona`}
        >
          <div className="locked-context-head">
            <Lock size={11} strokeWidth={2} aria-hidden="true" />
            <span>Locked · {persona === "finance" ? "Finance" : "Risk"}</span>
          </div>
          <div className="locked-context-model">
            {model?.display_name ?? session?.model_id ?? "Loading model…"}
          </div>
          <div className="locked-context-meta mono">
            <span className="locked-snap-id">snap {snapshotId.slice(-8)}</span>
            {model?.version && (
              <>
                <span aria-hidden="true">·</span>
                <span>{model.version}</span>
              </>
            )}
          </div>
        </div>
      </div>

      {schema && (
        <div className="rail-sections">
          {/* Collapsible Context & Metrics Card */}
          <section className="rail-accordion">
            <button
              type="button"
              className="rail-accordion-trigger"
              aria-expanded={contextOpen}
              aria-controls="rail-section-context"
              onClick={() => setContextOpen((o) => !o)}
            >
              <span className="rail-accordion-title">
                {contextOpen ? (
                  <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
                )}
                <span>Context &amp; metrics</span>
              </span>
              {!contextOpen && (
                <span className="rail-accordion-summary">
                  {activeScenario ? `${activeScenario.slice(0, 10)} · ` : ""}
                  {activeInputLabel}
                </span>
              )}
            </button>

            {contextOpen && (
              <div id="rail-section-context" className="rail-accordion-body">
                {scenarioAxis && (
                  <div className="rail-field">
                    <div className="rail-field-head">
                      <label htmlFor="rail-scenario-select">{scenarioAxis.label}</label>
                      {activeScenarioEditCount > 0 && (
                        <span
                          className="edited-pill"
                          tabIndex={0}
                          role="note"
                          aria-label={`${activeScenarioEditCount} active ${activeScenarioEditCount === 1 ? "edit" : "edits"} on ${activeScenario}`}
                          data-tooltip={`${activeScenarioEditCount} active ${activeScenarioEditCount === 1 ? "layer" : "layers"} apply to ${activeScenario}`}
                          title={`${activeScenarioEditCount} active ${activeScenarioEditCount === 1 ? "layer" : "layers"} apply to ${activeScenario}`}
                        >
                          <span className="edited-pill-dot" aria-hidden="true" />
                          <span>Edited</span>
                        </span>
                      )}
                    </div>
                    <select
                      id="rail-scenario-select"
                      className="select select-sm select-full"
                      value={activeScenario}
                      onChange={(e) => onScenarioChange(scenarioAxis.name, e.target.value)}
                    >
                      {(schema.dimension_values[scenarioAxis.name] ?? []).map((val) => {
                        const sVal = String(val);
                        return (
                          <option key={sVal} value={sVal}>
                            {sVal}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                <div className="rail-field">
                  <div className="rail-field-head">
                    <label htmlFor="rail-input-select">Adjust input</label>
                    {activeInputEditCount > 0 && (
                      <span
                        className="edited-pill"
                        tabIndex={0}
                        role="note"
                        aria-label={`${activeInputEditCount} active ${activeInputEditCount === 1 ? "edit" : "edits"} on ${activeInputLabel}`}
                        data-tooltip={`${activeInputEditCount} active ${activeInputEditCount === 1 ? "layer" : "layers"} modify ${activeInputLabel}`}
                        title={`${activeInputEditCount} active ${activeInputEditCount === 1 ? "layer" : "layers"} modify ${activeInputLabel}`}
                      >
                        <span className="edited-pill-dot" aria-hidden="true" />
                        <span>Edited</span>
                      </span>
                    )}
                  </div>
                  <select
                    id="rail-input-select"
                    className="select select-sm select-full"
                    value={activeInputMetric}
                    onChange={(e) => onInputMetricChange(e.target.value)}
                  >
                    {persona === "finance" && dollarOverlays.length > 0 && rateDrivers.length > 0 ? (
                      <>
                        <optgroup label="Rate &amp; Volume Drivers">
                          {rateDrivers.map((m) => (
                            <option key={m.name} value={m.name}>
                              {m.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Dollar Overlays ($M)">
                          {dollarOverlays.map((m) => (
                            <option key={m.name} value={m.name}>
                              {m.label}
                            </option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      editableInputs.map((m) => (
                        <option key={m.name} value={m.name}>
                          {m.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="rail-field">
                  <label htmlFor="rail-output-select">Track output</label>
                  <select
                    id="rail-output-select"
                    className="select select-sm select-full"
                    value={activeMetric}
                    onChange={(e) => onMetricChange(e.target.value)}
                  >
                    {outputMetrics.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </section>

          {/* Collapsible Slice Dimensions Accordion */}
          <section className="rail-accordion">
            <div className="rail-accordion-head-row">
              <button
                type="button"
                className="rail-accordion-trigger"
                aria-expanded={slicesOpen}
                aria-controls="rail-section-slices"
                onClick={() => setSlicesOpen((o) => !o)}
              >
                <span className="rail-accordion-title">
                  {slicesOpen ? (
                    <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
                  )}
                  <span>Slices</span>
                </span>
                {activeSliceCount > 0 ? (
                  <span className="topbar-badge num">{activeSliceCount}</span>
                ) : (
                  <span className="rail-accordion-summary">All</span>
                )}
              </button>
              {activeSliceCount > 0 && (
                <button
                  type="button"
                  className="link-btn rail-clear-btn"
                  onClick={onClearAllSlices}
                >
                  Clear
                </button>
              )}
            </div>

            {slicesOpen && (
              <div id="rail-section-slices" className="rail-dim-list">
                {regularDims.map((dim) => {
                  const vals = schema.dimension_values[dim.name] ?? [];
                  const selected = filters[dim.name] ?? [];
                  const selectedSet = new Set(selected.map(String));
                  const isExpanded = expandedDim === dim.name;
                  const statusLabel =
                    selected.length === 0
                      ? "All"
                      : selected.length === 1
                        ? String(selected[0])
                        : `${selected.length} selected`;

                  return (
                    <div
                      key={dim.name}
                      className={`dim-accordion-item ${selected.length > 0 ? "filtered" : ""}`}
                    >
                      <button
                        type="button"
                        className="dim-accordion-btn"
                        aria-expanded={isExpanded}
                        aria-controls={`dim-panel-${dim.name}`}
                        onClick={() => setExpandedDim(isExpanded ? null : dim.name)}
                      >
                        <span className="dim-accordion-left">
                          {isExpanded ? (
                            <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={12} strokeWidth={2} aria-hidden="true" />
                          )}
                          <span className="dim-accordion-name">{dim.label}</span>
                        </span>
                        <span
                          className={`dim-accordion-val ${selected.length > 0 ? "active" : ""}`}
                          title={selected.length > 0 ? selected.join(", ") : "All values"}
                        >
                          {statusLabel}
                        </span>
                      </button>

                      {isExpanded && (
                        <div id={`dim-panel-${dim.name}`} className="dim-accordion-panel">
                          <div className="dim-panel-actions">
                            <button
                              type="button"
                              className="link-btn"
                              disabled={selected.length === 0}
                              onClick={() => onClearDimension(dim.name)}
                            >
                              All
                            </button>
                            <button
                              type="button"
                              className={`dim-rows-pin ${groupByDim === dim.name ? "active" : ""}`}
                              aria-pressed={groupByDim === dim.name}
                              onClick={() => onGroupByChange(dim.name)}
                              title={`Group forecast matrix rows by ${dim.label}`}
                            >
                              <Table2 size={11} strokeWidth={1.75} aria-hidden="true" />
                              <span>{groupByDim === dim.name ? "Matrix rows" : "Use as rows"}</span>
                            </button>
                          </div>
                          <div className="dim-checkbox-list" role="group" aria-label={`Filter by ${dim.label}`}>
                            {vals.map((v) => {
                              const checked = selectedSet.has(String(v));
                              return (
                                <label key={String(v)} className="dim-checkbox-row">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => onToggleDimensionValue(dim.name, v)}
                                  />
                                  <span>{String(v)}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Collapsible Axes & Matrix Options (collapsed by default) */}
          <section className="rail-accordion">
            <button
              type="button"
              className="rail-accordion-trigger"
              aria-expanded={axesOpen}
              aria-controls="rail-section-axes"
              onClick={() => setAxesOpen((o) => !o)}
            >
              <span className="rail-accordion-title">
                <SlidersHorizontal size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>Axes &amp; matrix</span>
              </span>
              <span className="rail-accordion-summary">
                {activeTimeLabel} · {activeGroupLabel}
              </span>
            </button>

            {axesOpen && (
              <div id="rail-section-axes" className="rail-accordion-body">
                {timeAxes.length > 1 && (
                  <div className="rail-field">
                    <label htmlFor="rail-xaxis-select">X-axis</label>
                    <select
                      id="rail-xaxis-select"
                      className="select select-sm select-full"
                      value={activeTimeAxis}
                      onChange={(e) => onTimeAxisChange(e.target.value)}
                    >
                      {timeAxes.map((ax) => (
                        <option key={ax.name} value={ax.name}>
                          {ax.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="rail-field">
                  <label htmlFor="rail-rows-select">Matrix rows</label>
                  <select
                    id="rail-rows-select"
                    className="select select-sm select-full"
                    value={groupByDim}
                    onChange={(e) => onGroupByChange(e.target.value)}
                  >
                    {regularDims.map((d) => (
                      <option key={d.name} value={d.name}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="rail-meta-hint">
                  Output: <strong>{activeOutputLabel}</strong>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      <div className="rail-footer">
        <button type="button" className="rail-link" onClick={onOpenHistory}>
          <History size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Drafts &amp; history</span>
        </button>
        <button type="button" className="rail-link" onClick={onOpenWalkthrough}>
          <Play size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Watch walkthrough</span>
        </button>
      </div>
    </nav>
  );
}
