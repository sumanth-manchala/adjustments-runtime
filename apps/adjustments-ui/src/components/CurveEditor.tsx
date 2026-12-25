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

  const width = 620;
  const height = 276;
  const pad = { l: 58, r: 22, t: 30, b: 30 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const { yMin, yMax } = useMemo(() => {
    const vals = points.flatMap((pt, idx) => [pt.base, dragIdx === idx && dragValue !== null ? dragValue : pt.adj]);
    if (vals.length === 0) return { yMin: 0, yMax: 0.1 };
    if (isOverlay) {
      return { yMin: Math.min(-10, ...vals) - 4, yMax: Math.max(30, ...vals) + 6 };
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
          rationale: `Graph drag (${formatMetric(pt.base, unit)} → ${formatMetric(cleaned, unit)})`,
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
    const baseStep = isOverlay ? 2.0 : 0.001;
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
    const rule: AdjustmentRule = isOverlay
      ? {
          id: ruleId,
          name: `${scopeLabel} ${inputMeta.label} ${periodLabel} +$${kind === "mul110" ? 10 : kind === "mul125" ? 25 : 15}M`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "add",
          value: kind === "mul110" ? 10 : kind === "mul125" ? 25 : 15,
          allocation: "pro_rata",
          rationale: `Curve shaper overlay across ${periodLabel}`,
        }
      : kind === "add50"
        ? {
            id: ruleId,
            name: `${scopeLabel} ${inputMeta.label} ${periodLabel} +50 bps`,
            enabled: true,
            filters,
            target_metric: inputMeta.name,
            operation: "add",
            value: 0.005,
            allocation: "direct",
            rationale: `Curve shaper additive shock (+50 bps across ${periodLabel})`,
          }
        : {
            id: ruleId,
            name: `${scopeLabel} ${inputMeta.label} ${periodLabel} ×${kind === "mul110" ? "1.10" : "1.25"}`,
            enabled: true,
            filters,
            target_metric: inputMeta.name,
            operation: "multiply",
            value: kind === "mul110" ? 1.1 : 1.25,
            allocation: "direct",
            rationale: `Curve shaper shock (×${kind === "mul110" ? "1.10" : "1.25"} across ${periodLabel})`,
          };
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
        rationale: `Parallel shift on ${periodLabel}`,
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

  const adjCoords = points.map((p, i) => ({ x: xFor(i), y: yFor(dragIdx === i && dragValue !== null ? dragValue : p.adj) }));
  const basePolyline = points.map((p, i) => `${xFor(i)},${yFor(p.base)}`).join(" ");
  const adjPolyline = adjCoords.map((pt) => `${pt.x},${pt.y}`).join(" ");
  const areaPath =
    adjCoords.length > 0
      ? `M${adjCoords[0].x},${pad.t + plotH} L${adjCoords.map((pt) => `${pt.x},${pt.y}`).join(" L")} L${adjCoords[adjCoords.length - 1].x},${pad.t + plotH} Z`
      : "";

  return (
    <section className="studio-pane">
      <div className="section-head">
        <div>
          <div className="section-title">
            {scopeLabel} · {inputMeta?.label ?? "Input"} curve
          </div>
          <div className="section-sub">
            Dashed base · Solid adjusted · Drag handles or Tab + ↑↓ (Shift 5×)
          </div>
        </div>
        <span className="chip">{timeAxisLabel}</span>
      </div>

      <div className="curve-svg-wrap">
        <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className="curve-svg">
          {Array.from({ length: yTicks + 1 }).map((_, t) => {
            const val = yMin + (t / yTicks) * (yMax - yMin);
            const y = yFor(val);
            return (
              <g key={t}>
                <line x1={pad.l} y1={y} x2={width - pad.r} y2={y} stroke="var(--ss-line-faint)" strokeWidth={1} />
                <text x={pad.l - 10} y={y + 4} textAnchor="end" fill="var(--ss-text-faint)" fontSize={11}>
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
              fill="var(--ss-accent)"
              opacity={0.055}
              rx={6}
            />
          )}

          {points.length > 0 && (
            <>
              <path d={areaPath} fill="var(--ss-accent)" opacity={0.06} />
              <polyline fill="none" stroke="var(--ss-text-faint)" strokeWidth={1.5} strokeDasharray="4,4" opacity={0.75} points={basePolyline} />
              <polyline fill="none" stroke="var(--ss-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={adjPolyline} />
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
                  <line x1={cx} y1={yFor(pt.base)} x2={cx} y2={cy} stroke="var(--ss-warning)" strokeWidth={1.5} opacity={0.65} />
                )}
                <circle
                  className="curve-handle"
                  cx={cx}
                  cy={cy}
                  r={dragIdx === i ? 8 : 6}
                  fill={changed ? "var(--ss-warning)" : "var(--ss-accent)"}
                  stroke="var(--ss-surface)"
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
                  <text
                    x={cx}
                    y={Math.max(pad.t - 8, cy - 12)}
                    textAnchor="middle"
                    fill="var(--ss-text-strong)"
                    fontSize={11}
                    fontWeight={600}
                  >
                    {formatMetric(val, unit)}
                  </text>
                )}
                <text x={cx} y={height - 9} textAnchor="middle" fill="var(--ss-text-faint)" fontSize={11}>
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="shaper-bar">
        <div className="shaper-group">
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
            Ramp
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => applyShock("reset")}>
            Reset slice
          </button>
        </div>

        <label className="shaper-slider">
          <span className="ctrl-label">Shift</span>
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
    </section>
  );
}
