import { useEffect, useMemo, useRef, useState } from "react";
import type { Table } from "apache-arrow";
import { ClipboardPaste, Lock, Unlock, X } from "lucide-react";
import { formatMetric, formatPeriodLabel } from "../api/client";
import type { AdjustmentRule, AllocationType, ColumnMeta } from "../api/types";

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

interface ParsedToken {
  raw: number;
  hasPercent: boolean;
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

function allocationLabel(allocation: AllocationType): string {
  if (allocation === "equal") return "equal split";
  if (allocation === "weight_col") return "weight col";
  if (allocation === "pro_rata") return "pro-rata";
  return "direct";
}

function parseVectorInput(text: string): { tokens: ParsedToken[]; invalidCount: number } {
  const rawTokens = text
    .split(/[\t,\r\n\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const tokens: ParsedToken[] = [];
  let invalidCount = 0;

  for (const tok of rawTokens) {
    const hasPercent = tok.endsWith("%");
    let cleaned = hasPercent ? tok.slice(0, -1) : tok;
    cleaned = cleaned.replace(/\$/g, "").replace(/[mM]$/, "");
    if (!cleaned) {
      invalidCount += 1;
      continue;
    }
    const num = Number(cleaned);
    if (Number.isFinite(num)) {
      tokens.push({ raw: num, hasPercent });
    } else {
      invalidCount += 1;
    }
  }

  return { tokens, invalidCount };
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

  // Hold / Lock periods (Anaplan Breakback style)
  const [lockedPeriods, setLockedPeriods] = useState<(string | number)[]>([]);

  // Allocation mode for overlay (`sum`) input metrics
  const [overlayAlloc, setOverlayAlloc] = useState<AllocationType>("pro_rata");

  // Excel / CSV Vector Paste Popover
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [interpretAsPctOverride, setInterpretAsPctOverride] = useState<boolean | null>(null);

  useEffect(() => {
    setLockedPeriods([]);
    setPasteText("");
    setInterpretAsPctOverride(null);
  }, [inputMeta?.name, timeAxisName]);

  const isOverlay = inputMeta?.agg === "sum";
  const unit = inputMeta?.unit ?? (isOverlay ? "usd" : "pct");
  const scopeLabel = buildScopeLabel(activeFilters, scenarioAxisName);
  const filterKey = stableFiltersKey(activeFilters);

  const hasMinBound = inputMeta?.min_val !== null && inputMeta?.min_val !== undefined;
  const hasMaxBound = inputMeta?.max_val !== null && inputMeta?.max_val !== undefined;

  const boundsLabel = useMemo(() => {
    if (hasMinBound && hasMaxBound) {
      return `Bounds: ${formatBoundValue(inputMeta!.min_val as number, unit)} – ${formatBoundValue(inputMeta!.max_val as number, unit)}`;
    }
    if (hasMinBound) {
      return `Min: ${formatBoundValue(inputMeta!.min_val as number, unit)}`;
    }
    if (hasMaxBound) {
      return `Max: ${formatBoundValue(inputMeta!.max_val as number, unit)}`;
    }
    return null;
  }, [hasMinBound, hasMaxBound, inputMeta, unit]);

  const lockedSet = useMemo(() => new Set(lockedPeriods.map(String)), [lockedPeriods]);
  const isPeriodLocked = (period: string | number) => lockedSet.has(String(period));

  const toggleLockPeriod = (period: string | number) => {
    const key = String(period);
    setLockedPeriods((prev) =>
      prev.some((p) => String(p) === key)
        ? prev.filter((p) => String(p) !== key)
        : [...prev, period],
    );
  };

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
  const height = 240;
  const pad = { l: 54, r: 20, t: 26, b: 26 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;

  const { yMin, yMax } = useMemo(() => {
    const vals = points.flatMap((pt, idx) => [pt.base, dragIdx === idx && dragValue !== null ? dragValue : pt.adj]);
    if (vals.length === 0) return { yMin: 0, yMax: 0.1 };
    if (isOverlay) {
      return { yMin: Math.min(-10, ...vals) - 4, yMax: Math.max(30, ...vals) + 6 };
    }
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const loFloor = hasMinBound ? Math.min(0, inputMeta!.min_val as number) : 0;
    const lo = minV < 0 ? minV * 1.2 : Math.max(loFloor, minV * 0.65);
    const hi = Math.max(0.01, maxV * 1.35);
    return { yMin: lo, yMax: hi - lo < 1e-4 ? lo + 0.05 : hi };
  }, [points, isOverlay, dragIdx, dragValue, hasMinBound, inputMeta]);

  const clampVal = (v: number) => {
    const fallbackLo = isOverlay ? -200 : unit === "pct" ? 0.0001 : 0;
    const fallbackHi = isOverlay ? 200 : unit === "pct" ? 0.95 : Number.POSITIVE_INFINITY;
    const lo = hasMinBound ? (inputMeta!.min_val as number) : fallbackLo;
    const hi = hasMaxBound ? (inputMeta!.max_val as number) : Math.max(fallbackHi, lo);
    return Math.min(hi, Math.max(lo, v));
  };

  const overlayWeightCol =
    isOverlay && overlayAlloc === "weight_col" ? (inputMeta?.weight_col ?? undefined) : undefined;

  const buildLockedScopes = (): Record<string, (string | number)[]>[] | undefined => {
    if (lockedPeriods.length === 0) return undefined;
    return lockedPeriods.map((p) => ({ [timeAxisName]: [p] }));
  };

  const xFor = (i: number) => (points.length <= 1 ? pad.l + plotW / 2 : pad.l + (i / (points.length - 1)) * plotW);
  const yFor = (v: number) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const vForY = (py: number) => clampVal(yMin + (1 - (py - pad.t) / plotH) * (yMax - yMin));

  const commitPointValue = (idx: number, targetValue: number) => {
    const pt = points[idx];
    if (!pt || !inputMeta || isPeriodLocked(pt.period)) return;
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
          allocation: overlayAlloc,
          ...(overlayWeightCol ? { weight_col: overlayWeightCol } : {}),
          rationale: `Graph drag on ${pt.label} (${allocationLabel(overlayAlloc)} across slice)`,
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
    if (ev.button !== 0) return;
    const pt = points[idx];
    if (!pt || isPeriodLocked(pt.period)) return;
    ev.preventDefault();
    const svg = svgRef.current;
    if (!svg) return;
    setDragIdx(idx);
    let latest = pt.adj ?? 0;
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
    const pt = points[idx];
    if (!pt) return;
    if (ev.key === "l" || ev.key === "L") {
      ev.preventDefault();
      toggleLockPeriod(pt.period);
      return;
    }
    if (isPeriodLocked(pt.period)) return;
    if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
    ev.preventDefault();
    const baseStep = isOverlay ? 2.0 : 0.001;
    const step = ev.shiftKey ? baseStep * 5 : baseStep;
    const dir = ev.key === "ArrowUp" ? 1 : -1;
    commitPointValue(idx, pt.adj + dir * step);
  };

  const applyShock = (kind: "mul110" | "mul125" | "add50" | "ramp" | "reset") => {
    if (!inputMeta || activeRangeIndices.length === 0) return;
    const selectedPts = activeRangeIndices.map((i) => points[i]);
    const unlockedPts = selectedPts.filter((p) => !isPeriodLocked(p.period));
    const periods = selectedPts.map((p) => p.period);

    if (kind === "reset") {
      const resetPeriods = unlockedPts.map((p) => p.period);
      if (resetPeriods.length > 0) {
        onResetSlice(inputMeta.name, resetPeriods);
      }
      setShiftVal(0);
      return;
    }

    if (unlockedPts.length === 0) return;

    const lockedScopes = buildLockedScopes();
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
      const rampRules: AdjustmentRule[] = unlockedPts.map((pt, idx) => {
        const factor = (idx + 1) / unlockedPts.length;
        return isOverlay
          ? {
              id: `${rulePrefix}=${pt.period}`,
              name: `${scopeLabel} ${inputMeta.label} ${pt.label} +$${(20 * factor).toFixed(1)}M`,
              enabled: true,
              filters: { ...activeFilters, [timeAxisName]: [pt.period] },
              ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
              target_metric: inputMeta.name,
              operation: "add",
              value: Number((20 * factor).toFixed(2)),
              allocation: overlayAlloc,
              ...(overlayWeightCol ? { weight_col: overlayWeightCol } : {}),
              rationale: `Smooth ramp curve shape (${allocationLabel(overlayAlloc)})`,
            }
          : {
              id: `${rulePrefix}=${pt.period}`,
              name: `${scopeLabel} ${inputMeta.label} ${pt.label} ×${(1 + 0.3 * factor).toFixed(2)}`,
              enabled: true,
              filters: { ...activeFilters, [timeAxisName]: [pt.period] },
              ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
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
          ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
          target_metric: inputMeta.name,
          operation: "add",
          value: kind === "mul110" ? 10 : kind === "mul125" ? 25 : 15,
          allocation: overlayAlloc,
          ...(overlayWeightCol ? { weight_col: overlayWeightCol } : {}),
          rationale: `Curve shaper overlay across ${periodLabel} (${allocationLabel(overlayAlloc)})`,
        }
      : kind === "add50"
        ? {
            id: ruleId,
            name: `${scopeLabel} ${inputMeta.label} ${periodLabel} +50 bps`,
            enabled: true,
            filters,
            ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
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
            ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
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
    if (selectedPts.every((p) => isPeriodLocked(p.period))) return;
    const periods = selectedPts.map((p) => p.period);
    const periodLabel =
      selectedPts.length === 1
        ? selectedPts[0].label
        : `${selectedPts[0].label}–${selectedPts[selectedPts.length - 1].label}`;
    const lockedScopes = buildLockedScopes();
    const mergeKey = `shift|${inputMeta.name}|${filterKey}|${timeAxisName}|${rangePreset}`;
    onApplyGraphRule(
      {
        id: mergeKey,
        name: isOverlay
          ? `${scopeLabel} ${inputMeta.label} ${periodLabel} ${raw > 0 ? "+" : ""}$${raw}M`
          : `${scopeLabel} ${inputMeta.label} ${periodLabel} ${raw > 0 ? "+" : ""}${raw} bps`,
        enabled: true,
        filters: { ...activeFilters, [timeAxisName]: periods },
        ...(lockedScopes ? { locked_scopes: lockedScopes } : {}),
        target_metric: inputMeta.name,
        operation: "add",
        value: isOverlay ? raw : raw / 10000,
        allocation: isOverlay ? overlayAlloc : "direct",
        ...(overlayWeightCol ? { weight_col: overlayWeightCol } : {}),
        rationale: isOverlay
          ? `Parallel shift on ${periodLabel} (${allocationLabel(overlayAlloc)})`
          : `Parallel shift on ${periodLabel}`,
      },
      mergeKey,
    );
  };

  // Vector paste parsing & preview
  const parsedPaste = useMemo(() => parseVectorInput(pasteText), [pasteText]);
  const hasBareTokens = useMemo(
    () => parsedPaste.tokens.some((t) => !t.hasPercent),
    [parsedPaste.tokens],
  );
  const anyBareGtOne = useMemo(
    () => parsedPaste.tokens.some((t) => !t.hasPercent && Math.abs(t.raw) > 1),
    [parsedPaste.tokens],
  );
  const interpretAsPct = unit === "pct" ? (interpretAsPctOverride ?? anyBareGtOne) : false;

  const vectorPreview = useMemo(() => {
    if (parsedPaste.tokens.length === 0 || points.length === 0) return [];
    const count = Math.min(parsedPaste.tokens.length, points.length);
    return Array.from({ length: count }).map((_, idx) => {
      const pt = points[idx];
      const tok = parsedPaste.tokens[idx];
      const resolved =
        unit === "pct" && (tok.hasPercent || interpretAsPct) ? tok.raw / 100 : tok.raw;
      const clamped = clampVal(resolved);
      const wasClamped = Math.abs(clamped - resolved) > 1e-9;
      const locked = isPeriodLocked(pt.period);
      const changed = !locked && Math.abs(clamped - pt.base) > 1e-6;
      return {
        pt,
        resolved,
        clamped,
        wasClamped,
        locked,
        changed,
      };
    });
  }, [parsedPaste.tokens, points, unit, interpretAsPct, lockedSet, inputMeta, isOverlay]);

  const applicableVectorRows = useMemo(
    () => vectorPreview.filter((row) => !row.locked && row.changed),
    [vectorPreview],
  );

  const handleApplyVector = () => {
    if (!inputMeta || applicableVectorRows.length === 0) return;
    const replacePrefix = `vector|${inputMeta.name}|${filterKey}|${timeAxisName}=`;
    const batchRules: AdjustmentRule[] = applicableVectorRows.map(({ pt, clamped }) => {
      const filters: Record<string, (string | number)[]> = {
        ...activeFilters,
        [timeAxisName]: [pt.period],
      };
      const id = `${replacePrefix}${pt.period}`;
      if (isOverlay) {
        const delta = clamped - pt.base;
        return {
          id,
          name: `${scopeLabel} ${inputMeta.label} ${pt.label} ${delta >= 0 ? "+" : ""}$${delta.toFixed(1)}M`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "add",
          value: Number(delta.toFixed(4)),
          allocation: overlayAlloc,
          ...(overlayWeightCol ? { weight_col: overlayWeightCol } : {}),
          rationale: `Vector paste on ${pt.label} (${allocationLabel(overlayAlloc)})`,
        };
      }
      if (pt.base > 1e-8) {
        const ratio = clamped / pt.base;
        return {
          id,
          name: `${scopeLabel} ${inputMeta.label} ${pt.label} ×${ratio.toFixed(2)}`,
          enabled: true,
          filters,
          target_metric: inputMeta.name,
          operation: "multiply",
          value: Number(ratio.toFixed(4)),
          allocation: "direct",
          rationale: `Vector paste (${formatMetric(pt.base, unit)} → ${formatMetric(clamped, unit)})`,
        };
      }
      return {
        id,
        name: `${scopeLabel} ${inputMeta.label} ${pt.label} =${formatMetric(clamped, unit)}`,
        enabled: true,
        filters,
        target_metric: inputMeta.name,
        operation: "override",
        value: Number(clamped.toFixed(6)),
        allocation: "direct",
        rationale: `Vector paste override on ${pt.label}`,
      };
    });

    onApplyBatchRules(batchRules, replacePrefix);
    setPasteOpen(false);
    setPasteText("");
    setInterpretAsPctOverride(null);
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
            Dashed base · Solid adjusted · Drag handles or Tab + ↑↓ (Shift 5×) · Right-click to lock
            {boundsLabel && <span className="bounds-hint"> · {boundsLabel}</span>}
          </div>
        </div>
        <div className="curve-head-actions">
          <button
            type="button"
            className={`btn btn-secondary btn-sm ${pasteOpen ? "active" : ""}`}
            onClick={() => setPasteOpen((o) => !o)}
            title="Paste tab-, comma-, or newline-separated values from Excel"
          >
            <ClipboardPaste size={13} strokeWidth={1.75} />
            Paste vector
          </button>
          <span className="chip">{timeAxisLabel}</span>
        </div>
      </div>

      {pasteOpen && (
        <div className="vector-paste-panel">
          <div className="vector-paste-header">
            <span className="vector-paste-title">
              Paste Excel / CSV vector ({points.length} periods)
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPasteOpen(false)}
              aria-label="Close vector paste"
            >
              <X size={13} strokeWidth={1.75} />
            </button>
          </div>

          <textarea
            className="textarea mono vector-paste-input"
            rows={2}
            aria-label={`Paste ${inputMeta?.label ?? "curve"} values across ${points.length} periods`}
            placeholder={
              unit === "pct"
                ? "e.g. 3.5%, 4.1%, 4.8%, 5.2% (tab, comma, space, or newline separated)"
                : "e.g. 5, 10, 15, 25 (tab, comma, space, or newline separated)"
            }
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
              if (!e.target.value.trim()) setInterpretAsPctOverride(null);
            }}
          />

          {unit === "pct" && hasBareTokens && (
            <label className="vector-paste-toggle">
              <input
                type="checkbox"
                checked={interpretAsPct}
                onChange={(e) => setInterpretAsPctOverride(e.target.checked)}
              />
              <span>Interpret values as % (÷100)</span>
            </label>
          )}

          {vectorPreview.length > 0 && (
            <div className="vector-preview-grid">
              {vectorPreview.map((row) => (
                <div
                  key={String(row.pt.period)}
                  className={`vector-preview-item ${row.locked ? "locked" : row.changed ? "changed" : ""}`}
                >
                  <span className="vector-preview-period">{row.pt.label}</span>
                  <span className="vector-preview-val mono">
                    {row.locked ? "Locked — skipped" : formatMetric(row.clamped, unit)}
                  </span>
                  {!row.locked && row.wasClamped && (
                    <span className="vector-preview-note">clamped</span>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="vector-paste-footer">
            <span className="vector-paste-meta">
              {parsedPaste.tokens.length === 0
                ? "Paste numbers to preview per-period overrides."
                : `${applicableVectorRows.length} unlocked ${applicableVectorRows.length === 1 ? "period" : "periods"} will update${
                    parsedPaste.tokens.length > points.length
                      ? ` · ignoring ${parsedPaste.tokens.length - points.length} extra`
                      : ""
                  }${parsedPaste.invalidCount > 0 ? ` · ${parsedPaste.invalidCount} ignored` : ""}`}
            </span>
            <div className="vector-paste-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setPasteText("");
                  setInterpretAsPctOverride(null);
                }}
                disabled={!pasteText}
              >
                Clear
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleApplyVector}
                disabled={applicableVectorRows.length === 0}
              >
                Apply vector
              </button>
            </div>
          </div>
        </div>
      )}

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
            const locked = isPeriodLocked(pt.period);
            const showTip = dragIdx === i || hoverIdx === i || changed;
            return (
              <g key={String(pt.period)}>
                {changed && (
                  <line
                    x1={cx}
                    y1={yFor(pt.base)}
                    x2={cx}
                    y2={cy}
                    stroke={locked ? "var(--ss-text-faint)" : "var(--ss-warning)"}
                    strokeWidth={1.5}
                    opacity={0.65}
                  />
                )}
                {locked && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={10.5}
                    fill="none"
                    stroke="var(--ss-text-faint)"
                    strokeWidth={1.25}
                    strokeDasharray="2.5,2"
                  />
                )}
                <circle
                  className={`curve-handle ${locked ? "locked" : ""}`}
                  style={{ cursor: locked ? "not-allowed" : "ns-resize" }}
                  cx={cx}
                  cy={cy}
                  r={dragIdx === i ? 8 : locked ? 7 : 6}
                  fill={locked ? "var(--ss-text-faint)" : changed ? "var(--ss-warning)" : "var(--ss-accent)"}
                  stroke="var(--ss-surface)"
                  strokeWidth={2}
                  tabIndex={0}
                  role="slider"
                  aria-label={`${scopeLabel} ${inputMeta?.label ?? "input"} ${pt.label}${locked ? " (locked)" : ""}`}
                  aria-disabled={locked}
                  aria-valuemin={Number((inputMeta?.min_val ?? yMin).toFixed(4))}
                  aria-valuemax={Number((inputMeta?.max_val ?? yMax).toFixed(4))}
                  aria-valuenow={Number(val.toFixed(4))}
                  aria-valuetext={formatMetric(val, unit)}
                  onPointerDown={(e) => handlePointerDown(e, i)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    toggleLockPeriod(pt.period);
                  }}
                  onKeyDown={(e) => handleKeyDown(e, i)}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                />
                {locked && (
                  <g pointerEvents="none" transform={`translate(${cx - 3.5}, ${cy - 4})`}>
                    <path
                      d="M1.5 3.5V2.3a2 2 0 0 1 4 0v1.2"
                      fill="none"
                      stroke="var(--ss-surface)"
                      strokeWidth={1.1}
                      strokeLinecap="round"
                    />
                    <rect x={0.75} y={3.4} width={5.5} height={4} rx={1} fill="var(--ss-surface)" />
                  </g>
                )}
                {showTip && (
                  <text
                    x={cx}
                    y={Math.max(pad.t - 8, cy - (locked ? 15 : 12))}
                    textAnchor="middle"
                    fill={locked ? "var(--ss-text)" : "var(--ss-text-strong)"}
                    fontSize={11}
                    fontWeight={600}
                  >
                    {formatMetric(val, unit)}
                  </text>
                )}
                <text
                  x={cx}
                  y={height - 9}
                  textAnchor="middle"
                  fill={locked ? "var(--ss-text-strong)" : "var(--ss-text-faint)"}
                  fontWeight={locked ? 600 : 400}
                  fontSize={11}
                  style={{ cursor: "pointer" }}
                  onClick={() => toggleLockPeriod(pt.period)}
                >
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {points.length > 0 && (
        <div className="period-lock-strip">
          <span className="ctrl-label period-lock-label">
            <Lock size={11} strokeWidth={1.75} />
            Hold
          </span>
          <div className="period-lock-chips" role="group" aria-label="Hold or lock periods">
            {points.map((pt) => {
              const locked = isPeriodLocked(pt.period);
              return (
                <button
                  key={String(pt.period)}
                  type="button"
                  className={`chip period-lock-chip ${locked ? "locked" : ""}`}
                  aria-pressed={locked}
                  onClick={() => toggleLockPeriod(pt.period)}
                  title={locked ? `Unlock ${pt.label}` : `Lock ${pt.label} (hold constant during shocks)`}
                >
                  {locked ? <Lock size={10} strokeWidth={2} /> : <Unlock size={10} strokeWidth={1.75} />}
                  <span>{pt.label}</span>
                </button>
              );
            })}
          </div>
          {lockedPeriods.length > 0 && (
            <button
              type="button"
              className="link-btn period-lock-clear"
              onClick={() => setLockedPeriods([])}
            >
              Clear locks ({lockedPeriods.length})
            </button>
          )}
        </div>
      )}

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
          {isOverlay && (
            <select
              className="select select-sm curve-alloc-select"
              value={overlayAlloc}
              onChange={(e) => setOverlayAlloc(e.target.value as AllocationType)}
              aria-label="Overlay allocation mode"
              title="How overlay deltas are allocated across unlocked rows"
            >
              <option value="pro_rata">Pro-rata</option>
              <option value="equal">Equal split</option>
              <option value="weight_col">Weight col</option>
            </select>
          )}
        </div>

        <label className="shaper-slider">
          <span className="ctrl-label">Shift</span>
          <input
            type="range"
            aria-label={`Parallel shift ${inputMeta?.label ?? "curve"}`}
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
