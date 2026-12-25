import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { formatPeriodLabel } from "../api/client";
import type {
  AdjustmentRule,
  AllocationType,
  OperationType,
  SchemaResponse,
} from "../api/types";

interface RulesSidebarProps {
  schema: SchemaResponse;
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

export function RulesSidebar({
  schema,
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
  const editableMetrics = schema.manifest.input_metrics.filter((m) => m.editable);
  const regularDims = schema.manifest.dimensions;
  const periodVals = schema.dimension_values[activeTimeAxis] ?? [];

  const [targetMetric, setTargetMetric] = useState(editableMetrics[0]?.name ?? "");
  const [operation, setOperation] = useState<OperationType>("multiply");
  const [allocation, setAllocation] = useState<AllocationType>("direct");
  const [value, setValue] = useState("1.15");
  const [filterDim, setFilterDim] = useState(regularDims[0]?.name ?? "");
  const [filterVal, setFilterVal] = useState("__ALL__");
  const [pStart, setPStart] = useState<string>("__ALL__");
  const [pEnd, setPEnd] = useState<string>("__ALL__");
  const [name, setName] = useState("");
  const [rationale, setRationale] = useState("");

  useEffect(() => {
    setTargetMetric(editableMetrics[0]?.name ?? "");
    setFilterDim(regularDims[0]?.name ?? "");
    setFilterVal("__ALL__");
    setPStart("__ALL__");
    setPEnd("__ALL__");
  }, [schema.model_id]);

  useEffect(() => {
    setPStart("__ALL__");
    setPEnd("__ALL__");
  }, [activeTimeAxis]);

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

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const numVal = Number(value);
    if (!targetMetric || !Number.isFinite(numVal)) return;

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

    const metricLabel = editableMetrics.find((m) => m.name === targetMetric)?.label ?? targetMetric;
    const scopeLabel = filterVal !== "__ALL__" ? filterVal : "All";
    const opLabel = operation === "multiply" ? `×${numVal}` : operation === "add" ? `+${numVal}` : `=${numVal}`;
    const autoName = name.trim() || `${scopeLabel} ${metricLabel} ${opLabel}`;

    onAddRule({
      id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: autoName,
      enabled: true,
      filters,
      target_metric: targetMetric,
      operation,
      value: numVal,
      allocation: operation === "add" ? allocation : "direct",
      rationale: rationale.trim() || "Precision form adjustment",
    });
    setName("");
    setRationale("");
    setTab("diffs");
  };

  return (
    <aside className="inspector-rail">
      <div className="inspector-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className={`inspector-tab ${tab === "diffs" ? "active" : ""}`}
          onClick={() => setTab("diffs")}
        >
          Captured diffs ({rules.length})
        </button>
        <button
          type="button"
          role="tab"
          className={`inspector-tab ${tab === "form" ? "active" : ""}`}
          onClick={() => setTab("form")}
        >
          Precision form
        </button>
      </div>

      {tab === "diffs" ? (
        <div className="inspector-body">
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
              {rules.map((r, idx) => (
                <div key={r.id} className={`rule-card ${r.enabled ? "" : "disabled"}`}>
                  <div className="rule-card-top">
                    <span className="rule-index num">#{idx + 1}</span>
                    <span className="rule-name">{r.name}</span>
                  </div>
                  <div className="rule-meta mono">
                    {r.target_metric} · {r.operation} {r.value}
                    {r.operation === "add" && r.allocation === "pro_rata" ? " (pro-rata)" : ""}
                  </div>
                  {Object.keys(r.filters).length > 0 && (
                    <div className="rule-filters">
                      {Object.entries(r.filters).map(([k, vals]) => (
                        <span key={k} className="filter-tag">
                          {k}: {vals.length > 2 ? `${vals[0]}..${vals[vals.length - 1]}` : vals.join(", ")}
                        </span>
                      ))}
                    </div>
                  )}
                  {r.rationale && <div className="rule-rationale">{r.rationale}</div>}
                  <div className="rule-actions">
                    <button
                      className="icon-btn"
                      onClick={() => onToggleRule(r.id)}
                      title={r.enabled ? "Mute layer" : "Enable layer"}
                    >
                      {r.enabled ? <Eye size={14} strokeWidth={1.75} /> : <EyeOff size={14} strokeWidth={1.75} />}
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onMoveRule(r.id, -1)}
                      disabled={idx === 0}
                      title="Move up"
                    >
                      <ArrowUp size={14} strokeWidth={1.75} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onMoveRule(r.id, 1)}
                      disabled={idx === rules.length - 1}
                      title="Move down"
                    >
                      <ArrowDown size={14} strokeWidth={1.75} />
                    </button>
                    <button
                      className="icon-btn danger"
                      onClick={() => onDeleteRule(r.id)}
                      title="Revert layer"
                    >
                      <Trash2 size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="inspector-body">
          <div className="inspector-heading">Precision form</div>
          <p className="inspector-hint">Keyboard-accessible parity with the curve editor.</p>
          <form className="rule-form" onSubmit={handleCreate}>
            <div className="field-row">
              <label>Editable metric</label>
              <select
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
                <label>Operation</label>
                <select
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
                <label>Value</label>
                <input
                  className="input mono"
                  type="number"
                  step="any"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </div>
            </div>

            {operation === "add" && (
              <div className="field-row">
                <label>Allocation</label>
                <select
                  className="select"
                  value={allocation}
                  onChange={(e) => setAllocation(e.target.value as AllocationType)}
                >
                  <option value="direct">Direct (each cohort)</option>
                  <option value="pro_rata">Pro-rata (split total)</option>
                </select>
              </div>
            )}

            <div className="field-grid-2">
              <div className="field-row">
                <label>Slice dimension</label>
                <select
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
                <label>Value</label>
                <select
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
                <label>From {activeTimeAxis}</label>
                <select className="select" value={pStart} onChange={(e) => setPStart(e.target.value)}>
                  <option value="__ALL__">All</option>
                  {periodVals.map((p) => (
                    <option key={String(p)} value={String(p)}>
                      {formatPeriodLabel(p, activeTimeAxis)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-row">
                <label>To {activeTimeAxis}</label>
                <select className="select" value={pEnd} onChange={(e) => setPEnd(e.target.value)}>
                  <option value="__ALL__">All</option>
                  {periodVals.map((p) => (
                    <option key={String(p)} value={String(p)}>
                      {formatPeriodLabel(p, activeTimeAxis)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-row">
              <label>Layer name</label>
              <input
                className="input"
                placeholder="Optional label"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="field-row">
              <label>Rationale (SR 11-7)</label>
              <input
                className="input"
                placeholder="Document driver"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-primary full-width">
              <Plus size={14} strokeWidth={1.75} /> Apply layer &amp; recalculate
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}
