import { useMemo, useRef, useState } from "react";
import type { Table } from "apache-arrow";
import { formatMetric, formatPeriodLabel } from "../api/client";
import type { AdjustmentRule, ColumnMeta } from "../api/types";

interface CurveEditorProps {
  inputSeriesTable: Table | null;
  timeAxisName: string;
  timeAxisLabel: string;
  inputMeta: ColumnMeta | undefined;
  activeFilters: Record<string, (string | number)[]>;
  scenarioAxisName: string | null;
  onApplyGraphRule: (rule: AdjustmentRule, mergeKey: string) => void;
  onApplyBatchRules: (rulesToAdd: AdjustmentRule[], replacePrefix: string) => void;
  onResetSlice: (metric: string, periods: (string | number)[]) => void;
}

interface CurvePoint {
  period: string | number;
  label: string;
  base: number;
  adj: number;
}

function buildScopeLabel(filters: Record<string, (string | number)[]>, scenarioAxisName: string | null): string {
  const parts = Object.entries(filters)
    .filter(([k, vals]) => k !== scenarioAxisName && vals.length > 0)
    .map(([, vals]) => vals.join("/"));
  return parts.length > 0 ? parts.join(" · ") : "Portfolio";
}

function stableFiltersKey(filters: Record<string, (string | number)[]>): string {
  return Object.entries(filters)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v.join(",")}`)
    .join("|");
}

export function CurveEditor({
  inputSeriesTable,
  timeAxisName,
  timeAxisLabel,
  inputMeta,
  activeFilters,
  scenarioAxisName,
  onApplyGraphRule,
  onApplyBatchRules,
  onResetSlice,
}: CurveEditorProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [rangePreset, setRangePreset] = useState<"all" | "early" | "mid" | "late">("mid");
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [shiftVal, setShiftVal] = useState(0);

  const isOverlay = inputMeta?.agg === "sum";
  const unit = inputMeta?.unit ?? (isOverlay ? "usd" : "pct");
  const scopeLabel = buildScopeLabel(activeFilters, scenarioAxisName);
  const filterKey = stableFiltersKey(activeFilters);

  const points = useMemo<CurvePoint[]>(() => {
    if (!inputSeriesTable || !inputMeta) return [];
    const tVec = inputSeriesTable.getChild(timeAxisName);
    const bVec = inputSeriesTable.getChild(`${inputMeta.name}_base`);
    const aVec = inputSeriesTable.getChild(`${inputMeta.name}_adj`);
    if (!tVec || !bVec || !aVec) return [];

    const out: CurvePoint[] = [];
    for (let i = 0; i < inputSeriesTable.numRows; i++) {
      const rawPeriod = tVec.get(i);
      const period = typeof rawPeriod === "number" ? rawPeriod : String(rawPeriod);
      out.push({
        period,
        label: formatPeriodLabel(period, timeAxisName),
        base: Number(bVec.get(i) ?? 0),
        adj: Number(aVec.get(i) ?? 0),
      });
    }
    return out;
  }, [inputSeriesTable, inputMeta, timeAxisName]);

  const activeRangeIndices = useMemo(() => {
    const n = points.length;
    if (n === 0) return [] as number[];
    if (rangePreset === "all" || n <= 3) return points.map((_, i) => i);
    if (rangePreset === "early") return points.map((_, i) => i).slice(0, Math.max(2, Math.ceil(n * 0.45)));
    if (rangePreset === "mid") {
      const start = Math.max(0, Math.floor(n * 0.1));
      const end = Math.min(n, start + Math.max(2, Math.floor(n * 0.45)));
      return points.map((_, i) => i).slice(start, end);
    }
    return points.map((_, i) => i).slice(Math.floor(n * 0.45));
  }, [points, rangePreset]);

  const width = 640;
  const height = 250;
  const pad = { l: 62, r: 22, t: 28, b: 30 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const { yMin, yMax } = useMemo(() => {
    const vals = points.flatMap((pt, idx) => [pt.base, dragIdx === idx && dragValue !== null ? dragValue : pt.adj]);
    if (vals.length === 0) return { yMin: 0, yMax: 0.1 };
    if (isOverlay) {
      const lo = Math.min(-10, ...vals) - 4;
      const hi = Math.max(30, ...vals) + 6;
      return { yMin: lo, yMax: hi };
    }
    const lo = Math.max(0, Math.min(...vals) * 0.65);
    const hi = Math.max(0.01, Math.max(...vals) * 1.35);
    return { yMin: lo, yMax: hi - lo < 1e-4 ? lo + 0.05 : hi };
  }, [points, isOverlay, dragIdx, dragValue]);

  const clampVal = (v: number) => {
    if (isOverlay) return Math.min(200, Math.max(-200, v));
    if (unit === "pct") return Math.min(0.95, Math.max(0.0001, v));
    return Math.max(0, v);
  };

  const xFor = (i: number) => (points.length <= 1 ? pad.l + plotW / 2 : pad.l + (i / (points.length - 1)) * plotW);
  const yFor = (v: number) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const vForY = (py: number) => clampVal(yMin + (1 - (py - pad.t) / plotH) * (yMax - yMin));

  const commitPointValue = (idx: number, targetValue: number) => {
    const pt = points[idx];
    if (!pt || !inputMeta) return;
    const cleaned = clampVal(targetValue);
    const mergeKey = `curve|${inputMeta.name}|${filterKey}|${timeAxisName}=${pt.period}`;
    const filters: Record<string, (string | number)[]> = {
      ...activeFilters,
      [timeAxisName]: [pt.period],
    };

    if (isOverlay) {
      const delta = cleaned - pt.base;
      onApplyGraphRule(
        {
          id: mergeKey,
          name: `${scopeLabel} ${inputMeta.label} ${pt.label} ${delta >= 0 ? "+" : ""}$${delta.toFixed(1)}M`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "add",
          value: Number(delta.toFixed(4)),
          allocation: "pro_rata",
          rationale: `Graph drag on ${pt.label} (pro-rata across slice)`,
        },
        mergeKey,
      );
    } else if (pt.base > 1e-8) {
      const ratio = cleaned / pt.base;
      onApplyGraphRule(
        {
          id: mergeKey,
          name: `${scopeLabel} ${inputMeta.label} ${pt.label} ×${ratio.toFixed(2)}`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "multiply",
          value: Number(ratio.toFixed(4)),
          allocation: "direct",
          rationale: `Graph curve drag (${formatMetric(pt.base, unit)} → ${formatMetric(cleaned, unit)})`,
        },
        mergeKey,
      );
    } else {
      onApplyGraphRule(
        {
          id: mergeKey,
          name: `${scopeLabel} ${inputMeta.label} ${pt.label} =${formatMetric(cleaned, unit)}`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "override",
          value: Number(cleaned.toFixed(6)),
          allocation: "direct",
          rationale: `Graph override on ${pt.label}`,
        },
        mergeKey,
      );
    }
  };

  const handlePointerDown = (ev: React.PointerEvent<SVGCircleElement>, idx: number) => {
    ev.preventDefault();
    const svg = svgRef.current;
    if (!svg) return;
    setDragIdx(idx);
    let latest = points[idx]?.adj ?? 0;
    setDragValue(latest);

    const onMove = (e: PointerEvent) => {
      const rect = svg.getBoundingClientRect();
      const py = (e.clientY - rect.top) * (height / rect.height);
      latest = vForY(py);
      setDragValue(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragIdx(null);
      setDragValue(null);
      commitPointValue(idx, latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleKeyDown = (ev: React.KeyboardEvent<SVGCircleElement>, idx: number) => {
    if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
    ev.preventDefault();
    const pt = points[idx];
    if (!pt) return;
    const baseStep = isOverlay ? 2.0 : 0.001; // ±$2M or ±10 bps
    const step = ev.shiftKey ? baseStep * 5 : baseStep;
    const dir = ev.key === "ArrowUp" ? 1 : -1;
    commitPointValue(idx, pt.adj + dir * step);
  };

  const applyShock = (kind: "mul110" | "mul125" | "add50" | "ramp" | "reset") => {
    if (!inputMeta || activeRangeIndices.length === 0) return;
    const selectedPts = activeRangeIndices.map((i) => points[i]);
    const periods = selectedPts.map((p) => p.period);
    if (kind === "reset") {
      onResetSlice(inputMeta.name, periods);
      setShiftVal(0);
      return;
    }

    const periodLabel =
      selectedPts.length === 1
        ? selectedPts[0].label
        : `${selectedPts[0].label}–${selectedPts[selectedPts.length - 1].label}`;
    const filters: Record<string, (string | number)[]> = {
      ...activeFilters,
      [timeAxisName]: periods,
    };
    const rulePrefix = `shaper|${inputMeta.name}|${filterKey}|${timeAxisName}`;

    if (kind === "ramp") {
      const rampRules: AdjustmentRule[] = selectedPts.map((pt, idx) => {
        const factor = (idx + 1) / selectedPts.length;
        return isOverlay
          ? {
              id: `${rulePrefix}=${pt.period}`,
              name: `${scopeLabel} ${inputMeta.label} ${pt.label} +$${(20 * factor).toFixed(1)}M`,
              enabled: true,
              filters: { ...activeFilters, [timeAxisName]: [pt.period] },
              target_metric: inputMeta.name,
              operation: "add",
              value: Number((20 * factor).toFixed(2)),
              allocation: "pro_rata",
              rationale: "Smooth ramp curve shape",
            }
          : {
              id: `${rulePrefix}=${pt.period}`,
              name: `${scopeLabel} ${inputMeta.label} ${pt.label} ×${(1 + 0.3 * factor).toFixed(2)}`,
              enabled: true,
              filters: { ...activeFilters, [timeAxisName]: [pt.period] },
              target_metric: inputMeta.name,
              operation: "multiply",
              value: Number((1 + 0.3 * factor).toFixed(3)),
              allocation: "direct",
              rationale: "Smooth ramp curve shape",
            };
      });
      onApplyBatchRules(rampRules, `${rulePrefix}=`);
      return;
    }

    const ruleId = `${rulePrefix}|${rangePreset}|${kind}`;
    let rule: AdjustmentRule;
    if (isOverlay) {
      const delta = kind === "mul110" ? 10 : kind === "mul125" ? 25 : 15;
      rule = {
        id: ruleId,
        name: `${scopeLabel} ${inputMeta.label} ${periodLabel} +$${delta}M`,
        enabled: true,
        filters,
        target_metric: inputMeta.name,
        operation: "add",
        value: delta,
        allocation: "pro_rata",
        rationale: `Curve shaper overlay (+$${delta}M pro-rata across ${periodLabel})`,
      };
    } else if (kind === "add50") {
      rule = {
        id: ruleId,
        name: `${scopeLabel} ${inputMeta.label} ${periodLabel} +50 bps`,
        enabled: true,
        filters,
        target_metric: inputMeta.name,
        operation: "add",
        value: 0.005,
        allocation: "direct",
        rationale: `Curve shaper additive shock (+50 bps across ${periodLabel})`,
      };
    } else {
      const mult = kind === "mul110" ? 1.1 : 1.25;
      rule = {
        id: ruleId,
        name: `${scopeLabel} ${inputMeta.label} ${periodLabel} ×${mult.toFixed(2)}`,
        enabled: true,
        filters,
        target_metric: inputMeta.name,
        operation: "multiply",
        value: mult,
        allocation: "direct",
        rationale: `Curve shaper shock (×${mult.toFixed(2)} across ${periodLabel})`,
      };
    }
    onApplyGraphRule(rule, ruleId);
  };

  const applyParallelShift = (raw: number) => {
    setShiftVal(0);
    if (!inputMeta || raw === 0 || activeRangeIndices.length === 0) return;
    const selectedPts = activeRangeIndices.map((i) => points[i]);
    const periods = selectedPts.map((p) => p.period);
    const periodLabel =
      selectedPts.length === 1
        ? selectedPts[0].label
        : `${selectedPts[0].label}–${selectedPts[selectedPts.length - 1].label}`;
    const mergeKey = `shift|${inputMeta.name}|${filterKey}|${timeAxisName}|${rangePreset}`;
    onApplyGraphRule(
      {
        id: mergeKey,
        name: isOverlay
          ? `${scopeLabel} ${inputMeta.label} ${periodLabel} ${raw > 0 ? "+" : ""}$${raw}M`
          : `${scopeLabel} ${inputMeta.label} ${periodLabel} ${raw > 0 ? "+" : ""}${raw} bps`,
        enabled: true,
        filters: { ...activeFilters, [timeAxisName]: periods },
        target_metric: inputMeta.name,
        operation: "add",
        value: isOverlay ? raw : raw / 10000,
        allocation: isOverlay ? "pro_rata" : "direct",
        rationale: `Parallel shift slider on ${periodLabel}`,
      },
      mergeKey,
    );
  };

  const yTicks = 4;
  const bandStart = activeRangeIndices.length > 0 ? Math.max(pad.l, xFor(activeRangeIndices[0]) - 20) : pad.l;
  const bandEnd =
    activeRangeIndices.length > 0
      ? Math.min(width - pad.r, xFor(activeRangeIndices[activeRangeIndices.length - 1]) + 20)
      : pad.l;

  const basePolyline = points.map((p, i) => `${xFor(i)},${yFor(p.base)}`).join(" ");
  const adjPolyline = points
    .map((p, i) => `${xFor(i)},${yFor(dragIdx === i && dragValue !== null ? dragValue : p.adj)}`)
    .join(" ");

  return (
    <div className="panel curve-panel">
      <div className="panel-header">
        <div>
          <span className="panel-title">
            {scopeLabel} · {inputMeta?.label ?? "Input"} Curve
          </span>
          <span className="panel-subtitle">
            Dashed = Base · Solid = Adjusted · Drag handles or Tab + ↑↓ (Shift 5×)
          </span>
        </div>
        <span className="chip">X: {timeAxisLabel}</span>
      </div>

      <div className="curve-svg-wrap">
        <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className="curve-svg">
          {Array.from({ length: yTicks + 1 }).map((_, t) => {
            const val = yMin + (t / yTicks) * (yMax - yMin);
            const y = yFor(val);
            return (
              <g key={t}>
                <line x1={pad.l} y1={y} x2={width - pad.r} y2={y} stroke="#1e293b" strokeDasharray="3,3" />
                <text x={pad.l - 8} y={y + 4} textAnchor="end" fill="#94a3b8" fontSize={11}>
                  {isOverlay ? `$${val.toFixed(0)}M` : `${(val * 100).toFixed(1)}%`}
                </text>
              </g>
            );
          })}

          {activeRangeIndices.length > 0 && (
            <rect
              x={bandStart}
              y={pad.t}
              width={Math.max(12, bandEnd - bandStart)}
              height={plotH}
              fill="rgba(59, 130, 246, 0.08)"
              rx={6}
            />
          )}

          {points.length > 0 && (
            <>
              <polyline fill="none" stroke="#64748b" strokeWidth={2} strokeDasharray="5,4" points={basePolyline} />
              <polyline fill="none" stroke="#3b82f6" strokeWidth={2.5} points={adjPolyline} />
            </>
          )}

          {points.map((pt, i) => {
            const val = dragIdx === i && dragValue !== null ? dragValue : pt.adj;
            const cx = xFor(i);
            const cy = yFor(val);
            const changed = Math.abs(val - pt.base) > 1e-6;
            const showTip = dragIdx === i || hoverIdx === i || changed;
            return (
              <g key={String(pt.period)}>
                {changed && (
                  <line x1={cx} y1={yFor(pt.base)} x2={cx} y2={cy} stroke="#f59e0b" strokeWidth={2} opacity={0.65} />
                )}
                <circle
                  className="curve-handle"
                  cx={cx}
                  cy={cy}
                  r={dragIdx === i ? 9 : 7}
                  fill={changed ? "#f59e0b" : "#3b82f6"}
                  stroke="#0f172a"
                  strokeWidth={2}
                  tabIndex={0}
                  role="slider"
                  aria-label={`${scopeLabel} ${inputMeta?.label ?? "input"} ${pt.label}`}
                  aria-valuenow={Number(val.toFixed(4))}
                  aria-valuetext={formatMetric(val, unit)}
                  onPointerDown={(e) => handlePointerDown(e, i)}
                  onKeyDown={(e) => handleKeyDown(e, i)}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                />
                {showTip && (
                  <text x={cx} y={Math.max(pad.t - 6, cy - 13)} textAnchor="middle" fill="#f8fafc" fontSize={11} fontWeight={600}>
                    {formatMetric(val, unit)}
                  </text>
                )}
                <text x={cx} y={height - 9} textAnchor="middle" fill="#94a3b8" fontSize={11}>
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="shaper-bar">
        <div className="shaper-group">
          <span className="control-label">Range</span>
          <div className="segmented">
            {(["all", "early", "mid", "late"] as const).map((r) => (
              <button
                key={r}
                type="button"
                className={`seg-btn ${rangePreset === r ? "active" : ""}`}
                onClick={() => setRangePreset(r)}
              >
                {r === "all" ? "All" : r === "early" ? "Early" : r === "mid" ? "Mid" : "Late"}
              </button>
            ))}
          </div>
        </div>

        <div className="shaper-group">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyShock("mul110")}>
            {isOverlay ? "+$10M" : "×1.10"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyShock("mul125")}>
            {isOverlay ? "+$25M" : "×1.25"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyShock("add50")}>
            {isOverlay ? "+$15M" : "+50 bps"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyShock("ramp")}>
            Smooth Ramp
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyShock("reset")}>
            Reset Slice
          </button>
        </div>

        <label className="shaper-slider">
          <span className="control-label">Shift</span>
          <input
            type="range"
            min={isOverlay ? -30 : -150}
            max={isOverlay ? 50 : 250}
            step={isOverlay ? 5 : 10}
            value={shiftVal}
            onChange={(e) => applyParallelShift(Number(e.target.value))}
          />
        </label>
      </div>
    </div>
  );
}
