import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Plus, Trash2 } from "lucide-react";
import { formatPeriodLabel } from "../api/client";
import {
  isEditableByPersona,
  type AdjustmentRule,
  type AllocationType,
  type ColumnMeta,
  type OperationType,
  type PersonaType,
  type SchemaResponse,
} from "../api/types";

interface RulesSidebarProps {
  schema: SchemaResponse;
  persona: PersonaType;
  activeTimeAxis: string;
  activeScenario: string | null;
  rules: AdjustmentRule[];
  onAddRule: (rule: AdjustmentRule) => void;
  onToggleRule: (id: string) => void;
  onMoveRule: (id: string, dir: -1 | 1) => void;
  onDeleteRule: (id: string) => void;
  onClearRules: () => void;
  quickDraft: { dim: string; value: string; period: string | number | null } | null;
}

function formatBoundValue(value: number, unit: string | null | undefined): string {
  if (unit === "pct") {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (unit === "usd") {
    const sign = value < 0 ? "-" : "";
    const abs = Math.abs(value);
    return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
  }
  if (unit === "bps") {
    return `${value.toFixed(0)} bps`;
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

function formatAllocationTag(rule: AdjustmentRule): string | null {
  if (rule.operation !== "add" || rule.allocation === "direct") return null;
  if (rule.allocation === "pro_rata") return "pro-rata";
  if (rule.allocation === "equal") return "equal";
  if (rule.allocation === "weight_col") {
    return rule.weight_col ? `weight: ${rule.weight_col}` : "weight col";
  }
  return rule.allocation;
}

function formatLockedScopesSummary(
  lockedScopes: Record<string, (string | number)[]>[],
  timeAxisNames: Set<string>,
): string {
  const keys = new Set<string>();
  for (const scope of lockedScopes) {
    for (const k of Object.keys(scope)) keys.add(k);
  }
  if (keys.size === 1) {
    const [onlyKey] = Array.from(keys);
    const isTime = timeAxisNames.has(onlyKey);
    const vals = lockedScopes.flatMap((s) => s[onlyKey] ?? []);
    const formatted = vals.map((v) => (isTime ? formatPeriodLabel(v, onlyKey) : String(v)));
    return formatted.join(", ");
  }
  return lockedScopes
    .map((scope) =>
      Object.entries(scope)
        .map(([k, vals]) => {
          const isTime = timeAxisNames.has(k);
          const fVals = vals.map((v) => (isTime ? formatPeriodLabel(v, k) : String(v))).join("/");
          return `${k}:${fVals}`;
        })
        .join("·"),
    )
    .join(", ");
}

export function RulesSidebar({
  schema,
  persona,
  activeTimeAxis,
  activeScenario,
  rules,
  onAddRule,
  onToggleRule,
  onMoveRule,
  onDeleteRule,
  onClearRules,
  quickDraft,
}: RulesSidebarProps) {
  const [tab, setTab] = useState<"diffs" | "form">("diffs");
  const editableMetrics = useMemo(
    () => schema.manifest.input_metrics.filter((m) => isEditableByPersona(m, persona)),
    [schema.manifest.input_metrics, persona],
  );
  const regularDims = schema.manifest.dimensions;
  const periodVals = schema.dimension_values[activeTimeAxis] ?? [];

  const timeAxisNames = useMemo(() => {
    const names = new Set<string>();
    if (activeTimeAxis) names.add(activeTimeAxis);
    if (schema.manifest.time_axis) names.add(schema.manifest.time_axis.name);
    for (const ax of schema.manifest.time_axes) names.add(ax.name);
    return names;
  }, [activeTimeAxis, schema.manifest.time_axis, schema.manifest.time_axes]);

  const numericWeightCols = useMemo<ColumnMeta[]>(() => {
    const allCols = Object.values(schema.manifest.columns);
    const eligible = allCols.filter(
      (c) =>
        (c.role === "output_metric" || c.role === "input_metric" || c.role === "internal") &&
        /int|float|double|decimal/i.test(c.dtype),
    );
    if (eligible.length > 0) return eligible;
    return allCols.filter(
      (c) => c.role === "output_metric" || c.role === "input_metric" || c.role === "internal",
    );
  }, [schema.manifest.columns]);

  const [targetMetric, setTargetMetric] = useState(editableMetrics[0]?.name ?? "");
  const [operation, setOperation] = useState<OperationType>("multiply");
  const [allocation, setAllocation] = useState<AllocationType>("direct");
  const [weightCol, setWeightCol] = useState<string>(editableMetrics[0]?.weight_col ?? "");
  const [value, setValue] = useState("1.15");
  const [filterDim, setFilterDim] = useState(regularDims[0]?.name ?? "");
  const [filterVal, setFilterVal] = useState("__ALL__");
  const [pStart, setPStart] = useState<string>("__ALL__");
  const [pEnd, setPEnd] = useState<string>("__ALL__");
  const [lockedPeriods, setLockedPeriods] = useState<(string | number)[]>([]);
  const [name, setName] = useState("");
  const [rationale, setRationale] = useState("");

  const selectedMetricMeta = useMemo(
    () => editableMetrics.find((m) => m.name === targetMetric),
    [editableMetrics, targetMetric],
  );

  useEffect(() => {
    const first = editableMetrics[0];
    setTargetMetric(first?.name ?? "");
    setWeightCol(first?.weight_col ?? "");
    setFilterDim(regularDims[0]?.name ?? "");
    setFilterVal("__ALL__");
    setPStart("__ALL__");
    setPEnd("__ALL__");
    setLockedPeriods([]);
  }, [schema.model_id]);

  useEffect(() => {
    setPStart("__ALL__");
    setPEnd("__ALL__");
    setLockedPeriods([]);
  }, [activeTimeAxis]);

  useEffect(() => {
    setWeightCol(selectedMetricMeta?.weight_col ?? "");
  }, [selectedMetricMeta?.name]);

  useEffect(() => {
    if (!quickDraft) return;
    if (regularDims.some((d) => d.name === quickDraft.dim)) {
      setFilterDim(quickDraft.dim);
      setFilterVal(quickDraft.value);
    }
    if (quickDraft.period !== null) {
      setPStart(String(quickDraft.period));
      setPEnd(String(quickDraft.period));
    }
    setTab("form");
  }, [quickDraft]);

  const hasMinBound =
    selectedMetricMeta?.min_val !== null && selectedMetricMeta?.min_val !== undefined;
  const hasMaxBound =
    selectedMetricMeta?.max_val !== null && selectedMetricMeta?.max_val !== undefined;

  const boundsHintText = useMemo(() => {
    if (!selectedMetricMeta) return null;
    if (hasMinBound && hasMaxBound) {
      return `[${formatBoundValue(selectedMetricMeta.min_val as number, selectedMetricMeta.unit)}, ${formatBoundValue(selectedMetricMeta.max_val as number, selectedMetricMeta.unit)}]`;
    }
    if (hasMinBound) {
      return `≥ ${formatBoundValue(selectedMetricMeta.min_val as number, selectedMetricMeta.unit)}`;
    }
    if (hasMaxBound) {
      return `≤ ${formatBoundValue(selectedMetricMeta.max_val as number, selectedMetricMeta.unit)}`;
    }
    return null;
  }, [selectedMetricMeta, hasMinBound, hasMaxBound]);

  const parsedNumVal = Number(value);
  const overrideOutOfBounds = useMemo(() => {
    if (operation !== "override" || !Number.isFinite(parsedNumVal)) return false;
    if (hasMinBound && parsedNumVal < (selectedMetricMeta!.min_val as number)) return true;
    if (hasMaxBound && parsedNumVal > (selectedMetricMeta!.max_val as number)) return true;
    return false;
  }, [operation, parsedNumVal, hasMinBound, hasMaxBound, selectedMetricMeta]);

  const clampedOverrideVal = useMemo(() => {
    if (!Number.isFinite(parsedNumVal)) return parsedNumVal;
    let v = parsedNumVal;
    if (hasMinBound) v = Math.max(selectedMetricMeta!.min_val as number, v);
    if (hasMaxBound) v = Math.min(selectedMetricMeta!.max_val as number, v);
    return v;
  }, [parsedNumVal, hasMinBound, hasMaxBound, selectedMetricMeta]);

  const lockedSet = useMemo(() => new Set(lockedPeriods.map(String)), [lockedPeriods]);
  const toggleLockPeriod = (p: string | number) => {
    const key = String(p);
    setLockedPeriods((prev) =>
      prev.some((x) => String(x) === key) ? prev.filter((x) => String(x) !== key) : [...prev, p],
    );
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const rawNum = Number(value);
    if (!targetMetric || !Number.isFinite(rawNum)) return;

    let finalVal = rawNum;
    if (operation === "override") {
      if (hasMinBound) finalVal = Math.max(selectedMetricMeta!.min_val as number, finalVal);
      if (hasMaxBound) finalVal = Math.min(selectedMetricMeta!.max_val as number, finalVal);
    }

    const filters: Record<string, (string | number)[]> = {};
    const scenarioAxisName = schema.manifest.scenario_axis?.name;
    if (scenarioAxisName && activeScenario) {
      filters[scenarioAxisName] = [activeScenario];
    }
    if (filterDim && filterVal !== "__ALL__") {
      filters[filterDim] = [filterVal];
    }
    if (activeTimeAxis && (pStart !== "__ALL__" || pEnd !== "__ALL__")) {
      const idxStart = pStart === "__ALL__" ? 0 : periodVals.findIndex((p) => String(p) === pStart);
      const idxEnd = pEnd === "__ALL__" ? periodVals.length - 1 : periodVals.findIndex((p) => String(p) === pEnd);
      if (idxStart >= 0 && idxEnd >= 0) {
        const lo = Math.min(idxStart, idxEnd);
        const hi = Math.max(idxStart, idxEnd);
        filters[activeTimeAxis] = periodVals.slice(lo, hi + 1);
      }
    }

    const lockedScopes =
      activeTimeAxis && lockedPeriods.length > 0
        ? lockedPeriods.map((p) => ({ [activeTimeAxis]: [p] }))
        : undefined;

    const metricLabel = selectedMetricMeta?.label ?? targetMetric;
    const scopeLabel = filterVal !== "__ALL__" ? filterVal : "All";
    const opLabel = operation === "multiply" ? `×${finalVal}` : operation === "add" ? `+${finalVal}` : `=${finalVal}`;
    const autoName = name.trim() || `${scopeLabel} ${metricLabel} ${opLabel}`;

    const effectiveAlloc: AllocationType = operation === "add" ? allocation : "direct";
    const resolvedWeightCol = weightCol || selectedMetricMeta?.weight_col || "";
    const effectiveWeightCol =
      operation === "add" && allocation === "weight_col" && resolvedWeightCol
        ? resolvedWeightCol
        : undefined;

    onAddRule({
      id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: autoName,
      enabled: true,
      filters,
      ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
      target_metric: targetMetric,
      operation,
      value: finalVal,
      allocation: effectiveAlloc,
      ...(effectiveWeightCol ? { weight_col: effectiveWeightCol } : {}),
      rationale: rationale.trim() || "Precision form adjustment",
    });
    setName("");
    setRationale("");
    setLockedPeriods([]);
    setTab("diffs");
  };

  return (
    <aside id="inspector-rail" className="inspector-rail" aria-label="Adjustment layers and precision form">
      <div className="inspector-tabs" role="tablist" aria-label="Inspector views">
        <button
          type="button"
          id="inspector-tab-diffs"
          role="tab"
          aria-selected={tab === "diffs"}
          aria-controls="inspector-panel-diffs"
          className={`inspector-tab ${tab === "diffs" ? "active" : ""}`}
          onClick={() => setTab("diffs")}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") setTab("form");
          }}
        >
          Captured diffs ({rules.length})
        </button>
        <button
          type="button"
          id="inspector-tab-form"
          role="tab"
          aria-selected={tab === "form"}
          aria-controls="inspector-panel-form"
          className={`inspector-tab ${tab === "form" ? "active" : ""}`}
          onClick={() => setTab("form")}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setTab("diffs");
          }}
        >
          Precision form
        </button>
      </div>

      {tab === "diffs" ? (
        <div
          id="inspector-panel-diffs"
          role="tabpanel"
          aria-labelledby="inspector-tab-diffs"
          className="inspector-body"
        >
          <div className="stack-header">
            <span className="inspector-heading">Layer stack</span>
            {rules.length > 0 && (
              <button className="link-btn" onClick={onClearRules}>
                Clear all
              </button>
            )}
          </div>
          <p className="inspector-hint">
            Curve drags, shaper shocks, and form edits are captured in execution order.
          </p>

          {rules.length === 0 ? (
            <div className="empty-state">
              No edits yet. Drag any handle on the curve, apply a shaper shock, or use <strong>Precision form</strong> for keyboard entry.
            </div>
          ) : (
            <div className="rule-list">
              {rules.map((r, idx) => {
                const allocTag = formatAllocationTag(r);
                const hasLocks = Boolean(r.locked_scopes && r.locked_scopes.length > 0);
                const hasFilters = Object.keys(r.filters).length > 0;
                return (
                  <div key={r.id} className={`rule-card ${r.enabled ? "" : "disabled"}`}>
                    <div className="rule-card-top">
                      <span className="rule-index num">#{idx + 1}</span>
                      <span className="rule-name">{r.name}</span>
                    </div>
                    <div className="rule-meta mono">
                      <span>
                        {r.target_metric} · {r.operation} {r.value}
                      </span>
                      {allocTag && <span className="alloc-badge">{allocTag}</span>}
                    </div>
                    {(hasFilters || hasLocks) && (
                      <div className="rule-filters">
                        {Object.entries(r.filters).map(([k, vals]) => (
                          <span key={k} className="filter-tag">
                            {k}: {vals.length > 2 ? `${vals[0]}..${vals[vals.length - 1]}` : vals.join(", ")}
                          </span>
                        ))}
                        {hasLocks && r.locked_scopes && (
                          <span className="filter-tag lock-tag">
                            <Lock size={10} strokeWidth={2} />
                            Locked: {formatLockedScopesSummary(r.locked_scopes, timeAxisNames)}
                          </span>
                        )}
                      </div>
                    )}
                    {r.rationale && <div className="rule-rationale">{r.rationale}</div>}
                    <div className="rule-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onToggleRule(r.id)}
                        title={r.enabled ? "Mute layer" : "Enable layer"}
                        aria-label={r.enabled ? `Mute layer ${r.name}` : `Enable layer ${r.name}`}
                      >
                        {r.enabled ? (
                          <Eye size={14} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onMoveRule(r.id, -1)}
                        disabled={idx === 0}
                        title="Move up"
                        aria-label={`Move layer ${r.name} up`}
                      >
                        <ArrowUp size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onMoveRule(r.id, 1)}
                        disabled={idx === rules.length - 1}
                        title="Move down"
                        aria-label={`Move layer ${r.name} down`}
                      >
                        <ArrowDown size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn danger"
                        onClick={() => onDeleteRule(r.id)}
                        title="Revert layer"
                        aria-label={`Revert layer ${r.name}`}
                      >
                        <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div
          id="inspector-panel-form"
          role="tabpanel"
          aria-labelledby="inspector-tab-form"
          className="inspector-body"
        >
          <div className="inspector-heading">Precision form</div>
          <p className="inspector-hint">Keyboard-accessible parity with the curve editor.</p>
          <form className="rule-form" onSubmit={handleCreate}>
            <div className="field-row">
              <label htmlFor="pf-metric">Editable metric</label>
              <select
                id="pf-metric"
                className="select"
                value={targetMetric}
                onChange={(e) => setTargetMetric(e.target.value)}
              >
                {editableMetrics.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.label} ({m.unit ?? "val"})
                  </option>
                ))}
              </select>
            </div>

            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="pf-operation">Operation</label>
                <select
                  id="pf-operation"
                  className="select"
                  value={operation}
                  onChange={(e) => setOperation(e.target.value as OperationType)}
                >
                  <option value="multiply">Multiply (×)</option>
                  <option value="add">Add (+)</option>
                  <option value="override">Override (=)</option>
                </select>
              </div>
              <div className="field-row">
                <div className="field-label-row">
                  <label htmlFor="pf-value">Value</label>
                  {(operation === "override" || operation === "add") && boundsHintText && (
                    <span className="bounds-hint mono" title="Economic bounds for selected metric">
                      {boundsHintText}
                    </span>
                  )}
                </div>
                <input
                  id="pf-value"
                  className="input mono"
                  type="number"
                  step="any"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
                {overrideOutOfBounds && (
                  <span className="bounds-warn" role="alert">
                    Outside bounds — clamps to {formatBoundValue(clampedOverrideVal, selectedMetricMeta?.unit)}
                  </span>
                )}
              </div>
            </div>

            {operation === "add" && (
              <div className="field-row">
                <label htmlFor="pf-allocation">Allocation</label>
                <select
                  id="pf-allocation"
                  className="select"
                  value={allocation}
                  onChange={(e) => setAllocation(e.target.value as AllocationType)}
                >
                  <option value="direct">Direct (+val per row)</option>
                  <option value="pro_rata">Pro-rata (proportional to current/weight)</option>
                  <option value="equal">Equal (even split across unlocked rows)</option>
                  <option value="weight_col">By weight column (proportional)</option>
                </select>
              </div>
            )}

            {operation === "add" && allocation === "weight_col" && (
              <div className="field-row">
                <label htmlFor="pf-weight-col">Weight column</label>
                <select
                  id="pf-weight-col"
                  className="select"
                  value={weightCol}
                  onChange={(e) => setWeightCol(e.target.value)}
                >
                  <option value="">
                    {selectedMetricMeta?.weight_col
                      ? `Default (${selectedMetricMeta.weight_col})`
                      : "Default (metric weight / equal)"}
                  </option>
                  {numericWeightCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.label} ({c.name})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="pf-slice-dim">Slice dimension</label>
                <select
                  id="pf-slice-dim"
                  className="select"
                  value={filterDim}
                  onChange={(e) => {
                    setFilterDim(e.target.value);
                    setFilterVal("__ALL__");
                  }}
                >
                  {regularDims.map((d) => (
                    <option key={d.name} value={d.name}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="pf-slice-val">Slice value</label>
                <select
                  id="pf-slice-val"
                  className="select"
                  value={filterVal}
                  onChange={(e) => setFilterVal(e.target.value)}
                >
                  <option value="__ALL__">All</option>
                  {(schema.dimension_values[filterDim] ?? []).map((v) => (
                    <option key={String(v)} value={String(v)}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="pf-from-period">From {activeTimeAxis}</label>
                <select
                  id="pf-from-period"
                  className="select"
                  value={pStart}
                  onChange={(e) => setPStart(e.target.value)}
                >
                  <option value="__ALL__">All</option>
                  {periodVals.map((p) => (
                    <option key={String(p)} value={String(p)}>
                      {formatPeriodLabel(p, activeTimeAxis)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="pf-to-period">To {activeTimeAxis}</label>
                <select
                  id="pf-to-period"
                  className="select"
                  value={pEnd}
                  onChange={(e) => setPEnd(e.target.value)}
                >
                  <option value="__ALL__">All</option>
                  {periodVals.map((p) => (
                    <option key={String(p)} value={String(p)}>
                      {formatPeriodLabel(p, activeTimeAxis)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {periodVals.length > 0 && (
              <div className="field-row">
                <div className="field-label-row">
                  <span className="ctrl-label">Hold / lock periods</span>
                  {lockedPeriods.length > 0 && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setLockedPeriods([])}
                    >
                      Clear ({lockedPeriods.length})
                    </button>
                  )}
                </div>
                <div className="lock-chips-strip" role="group" aria-label="Hold or lock periods">
                  {periodVals.map((p) => {
                    const locked = lockedSet.has(String(p));
                    return (
                      <button
                        key={String(p)}
                        type="button"
                        className={`chip period-lock-chip ${locked ? "locked" : ""}`}
                        aria-pressed={locked}
                        onClick={() => toggleLockPeriod(p)}
                      >
                        {locked && <Lock size={10} strokeWidth={2} aria-hidden="true" />}
                        <span>{formatPeriodLabel(p, activeTimeAxis)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="field-row">
              <label htmlFor="pf-layer-name">Layer name</label>
              <input
                id="pf-layer-name"
                className="input"
                placeholder="Optional label"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field-row">
              <label htmlFor="pf-rationale">Rationale (SR 11-7)</label>
              <input
                id="pf-rationale"
                className="input"
                placeholder="Document driver"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-primary full-width">
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" /> Apply layer &amp; recalculate
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}
