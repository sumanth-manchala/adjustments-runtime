import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Table } from "apache-arrow";
import { AgGridReact } from "ag-grid-react";
import {
  themeQuartz,
  type CellClickedEvent,
  type CellDoubleClickedEvent,
  type CellKeyDownEvent,
  type ColDef,
  type ICellRendererParams,
} from "ag-grid-community";
import { ChevronDown, ChevronRight, Download, Lock, Pencil, Unlock, X } from "lucide-react";
import { formatMetric, formatPeriodLabel, isDeltaFavorable } from "../api/client";
import {
  isEditableByPersona,
  isVisibleToPersona,
  type AdjustmentRule,
  type AllocationType,
  type ColumnMeta,
  type PersonaType,
} from "../api/types";

interface FinanceStatementGridProps {
  statementTable: Table | null;
  subRowsTable: Table | null;
  outputMetrics: ColumnMeta[];
  allColumns: Record<string, ColumnMeta>;
  dimensions: ColumnMeta[];
  persona: PersonaType;
  timeAxisName: string;
  activeMetric: string;
  onSelectActiveMetric: (metricName: string) => void;
  displayMode: "adj" | "base" | "delta";
  onDisplayModeChange: (mode: "adj" | "base" | "delta") => void;
  subRowDim: string | null;
  onChangeSubRowDim: (dim: string | null) => void;
  activeFilters: Record<string, (string | number)[]>;
  scenarioAxisName: string | null;
  theme: "light" | "dark";
  onApplyBreakbackRule: (rule: AdjustmentRule) => void;
}

interface MetricPeriodMap {
  base: Record<string, number>;
  adj: Record<string, number>;
  delta: Record<string, number>;
}

interface StatementRow {
  __rowId: string;
  __rowKind: "group" | "metric" | "subrow";
  __groupLabel: string;
  __metricName: string;
  __metricMeta: ColumnMeta | null;
  __label: string;
  __subVal: string | null;
  __isSummary: boolean;
  __editable: boolean;
  __overlayInput: string | null;
  __childCount: number;
  __isExpanded: boolean;
  __isLocked: boolean;
  __baseTotal: number;
  __adjTotal: number;
  __deltaTotal: number;
  __deltaPct: number;
  __adjByPeriod: Record<string, number>;
  __baseByPeriod: Record<string, number>;
  [key: string]: unknown;
}

interface BreakbackTarget {
  metricName: string;
  metricMeta: ColumnMeta;
  overlayInput: string;
  subVal: string | null;
  period: string | number | null; // null => full horizon (Adj Total)
  periodLabel: string;
  currentBase: number;
  currentAdj: number;
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function buildScopePrefix(
  filters: Record<string, (string | number)[]>,
  scenarioAxisName: string | null,
  subVal: string | null,
): string {
  const parts = Object.entries(filters)
    .filter(([k, vals]) => k !== scenarioAxisName && vals.length > 0)
    .map(([, vals]) => vals.join("/"));
  if (subVal) parts.push(subVal);
  return parts.length > 0 ? parts.join(" · ") : "Total";
}

export function FinanceStatementGrid({
  statementTable,
  subRowsTable,
  outputMetrics,
  allColumns,
  dimensions,
  persona,
  timeAxisName,
  activeMetric,
  onSelectActiveMetric,
  displayMode,
  onDisplayModeChange,
  subRowDim,
  onChangeSubRowDim,
  activeFilters,
  scenarioAxisName,
  theme,
  onApplyBreakbackRule,
}: FinanceStatementGridProps) {
  const [expandedMetrics, setExpandedMetrics] = useState<Record<string, boolean>>({});
  const [lockedPeriods, setLockedPeriods] = useState<(string | number)[]>([]);
  const [lockedSubVals, setLockedSubVals] = useState<string[]>([]);
  const [editing, setEditing] = useState<BreakbackTarget | null>(null);
  const [editInput, setEditInput] = useState("");
  const [editAlloc, setEditAlloc] = useState<AllocationType>("pro_rata");
  const editInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setExpandedMetrics({});
    setLockedSubVals([]);
    setEditing(null);
  }, [subRowDim]);

  useEffect(() => {
    setLockedPeriods([]);
    setEditing(null);
  }, [timeAxisName]);

  useEffect(() => {
    if (editing) {
      window.setTimeout(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      }, 0);
    }
  }, [editing]);

  const sortedMetrics = useMemo(() => {
    return outputMetrics
      .filter((m) => isVisibleToPersona(m, persona))
      .sort((a, b) => {
        const ao = a.statement_order ?? 999;
        const bo = b.statement_order ?? 999;
        if (ao !== bo) return ao - bo;
        return a.label.localeCompare(b.label);
      });
  }, [outputMetrics, persona]);

  const lockedPeriodSet = useMemo(() => new Set(lockedPeriods.map(String)), [lockedPeriods]);
  const lockedSubSet = useMemo(() => new Set(lockedSubVals), [lockedSubVals]);

  const togglePeriodLock = (p: string | number) => {
    const k = String(p);
    setLockedPeriods((prev) =>
      prev.some((x) => String(x) === k) ? prev.filter((x) => String(x) !== k) : [...prev, p],
    );
  };

  const toggleSubLock = useCallback((subVal: string) => {
    setLockedSubVals((prev) =>
      prev.includes(subVal) ? prev.filter((x) => x !== subVal) : [...prev, subVal],
    );
  }, []);

  const toggleMetricExpand = useCallback((metricName: string) => {
    setExpandedMetrics((prev) => ({
      ...prev,
      [metricName]: !prev[metricName],
    }));
  }, []);

  const gridTheme = useMemo(
    () =>
      theme === "dark"
        ? themeQuartz.withParams({
            backgroundColor: "#16191f",
            foregroundColor: "#eceef2",
            headerBackgroundColor: "#1a1e25",
            headerTextColor: "#9aa3b0",
            borderColor: "rgba(255, 255, 255, 0.08)",
            rowHoverColor: "#1e222a",
            oddRowBackgroundColor: "#16191f",
            fontSize: 12,
            fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          })
        : themeQuartz.withParams({
            backgroundColor: "#ffffff",
            foregroundColor: "#1c242b",
            headerBackgroundColor: "#fbfbfa",
            headerTextColor: "#5b6872",
            borderColor: "rgba(0, 0, 0, 0.065)",
            rowHoverColor: "#f6f5f4",
            oddRowBackgroundColor: "#ffffff",
            fontSize: 12,
            fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          }),
    [theme],
  );

  const { rowData, periods } = useMemo(() => {
    if (!statementTable || sortedMetrics.length === 0) {
      return { rowData: [] as StatementRow[], periods: [] as (string | number)[] };
    }
    const tCol = statementTable.getChild(timeAxisName);
    if (!tCol) return { rowData: [] as StatementRow[], periods: [] as (string | number)[] };

    const pMap = new Map<string, string | number>();
    const metricBuckets = new Map<string, MetricPeriodMap>();
    for (const m of sortedMetrics) {
      metricBuckets.set(m.name, { base: {}, adj: {}, delta: {} });
    }

    for (let i = 0; i < statementTable.numRows; i++) {
      const rawP = tCol.get(i);
      const pVal = typeof rawP === "number" ? rawP : String(rawP);
      const pKey = String(pVal);
      pMap.set(pKey, pVal);

      for (const m of sortedMetrics) {
        const bCol = statementTable.getChild(`${m.name}_base`);
        const aCol = statementTable.getChild(`${m.name}_adj`);
        const dCol = statementTable.getChild(`${m.name}_delta`);
        if (!bCol || !aCol || !dCol) continue;
        const bucket = metricBuckets.get(m.name)!;
        bucket.base[pKey] = Number(bCol.get(i) ?? 0);
        bucket.adj[pKey] = Number(aCol.get(i) ?? 0);
        bucket.delta[pKey] = Number(dCol.get(i) ?? 0);
      }
    }

    // Sub-row buckets: metricName -> subVal -> MetricPeriodMap
    const subBuckets = new Map<string, Map<string, MetricPeriodMap>>();
    if (subRowDim && subRowsTable) {
      const sDimCol = subRowsTable.getChild(subRowDim);
      const sTimeCol = subRowsTable.getChild(timeAxisName);
      if (sDimCol && sTimeCol) {
        for (const m of sortedMetrics) subBuckets.set(m.name, new Map());
        for (let i = 0; i < subRowsTable.numRows; i++) {
          const sVal = String(sDimCol.get(i));
          const rawP = sTimeCol.get(i);
          const pVal = typeof rawP === "number" ? rawP : String(rawP);
          const pKey = String(pVal);
          pMap.set(pKey, pVal);
          for (const m of sortedMetrics) {
            const bCol = subRowsTable.getChild(`${m.name}_base`);
            const aCol = subRowsTable.getChild(`${m.name}_adj`);
            const dCol = subRowsTable.getChild(`${m.name}_delta`);
            if (!bCol || !aCol || !dCol) continue;
            const mMap = subBuckets.get(m.name)!;
            if (!mMap.has(sVal)) mMap.set(sVal, { base: {}, adj: {}, delta: {} });
            const bucket = mMap.get(sVal)!;
            bucket.base[pKey] = Number(bCol.get(i) ?? 0);
            bucket.adj[pKey] = Number(aCol.get(i) ?? 0);
            bucket.delta[pKey] = Number(dCol.get(i) ?? 0);
          }
        }
      }
    }

    const sortedP = Array.from(pMap.values()).sort((a, b) =>
      typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)),
    );

    const buildDataRow = (
      rowId: string,
      rowKind: "metric" | "subrow",
      m: ColumnMeta,
      label: string,
      subVal: string | null,
      childCount: number,
      isExpanded: boolean,
      bucket: MetricPeriodMap,
    ): StatementRow => {
      const isAvg = m.agg === "weighted_avg";
      let sumBase = 0;
      let sumAdj = 0;
      let sumDelta = 0;
      const periodFields: Record<string, number> = {};
      const adjByPeriod: Record<string, number> = {};
      const baseByPeriod: Record<string, number> = {};
      for (const p of sortedP) {
        const pKey = String(p);
        const b = bucket.base[pKey] ?? 0;
        const a = bucket.adj[pKey] ?? 0;
        const d = bucket.delta[pKey] ?? 0;
        sumBase += b;
        sumAdj += a;
        sumDelta += d;
        adjByPeriod[pKey] = a;
        baseByPeriod[pKey] = b;
        periodFields[`p_${pKey}`] = displayMode === "base" ? b : displayMode === "delta" ? d : a;
      }
      const div = isAvg && sortedP.length > 0 ? sortedP.length : 1;
      const baseTotal = sumBase / div;
      const adjTotal = sumAdj / div;
      const deltaTotal = sumDelta / div;
      const deltaPct = Math.abs(baseTotal) > 1e-12 ? deltaTotal / Math.abs(baseTotal) : 0;
      const isSummary = (m.statement_group ?? "").toLowerCase() === "summary";
      const overlayInput = m.overlay_input ?? null;
      const overlayCol = overlayInput ? allColumns[overlayInput] : undefined;
      const isEditable = Boolean(overlayInput && isEditableByPersona(overlayCol, persona));

      return {
        __rowId: rowId,
        __rowKind: rowKind,
        __groupLabel: m.statement_group ?? "",
        __metricName: m.name,
        __metricMeta: m,
        __label: label,
        __subVal: subVal,
        __isSummary: isSummary,
        __editable: isEditable,
        __overlayInput: isEditable ? overlayInput : null,
        __childCount: childCount,
        __isExpanded: isExpanded,
        __isLocked: subVal !== null && lockedSubSet.has(subVal),
        __baseTotal: baseTotal,
        __adjTotal: adjTotal,
        __deltaTotal: deltaTotal,
        __deltaPct: deltaPct,
        __adjByPeriod: adjByPeriod,
        __baseByPeriod: baseByPeriod,
        ...periodFields,
      };
    };

    const rows: StatementRow[] = [];
    let lastGroup: string | null = null;

    for (const m of sortedMetrics) {
      const grp = m.statement_group ?? "";
      if (grp && grp !== lastGroup) {
        lastGroup = grp;
        rows.push({
          __rowId: `group::${grp}`,
          __rowKind: "group",
          __groupLabel: grp,
          __metricName: "",
          __metricMeta: null,
          __label: grp,
          __subVal: null,
          __isSummary: false,
          __editable: false,
          __overlayInput: null,
          __childCount: 0,
          __isExpanded: false,
          __isLocked: false,
          __baseTotal: 0,
          __adjTotal: 0,
          __deltaTotal: 0,
          __deltaPct: 0,
          __adjByPeriod: {},
          __baseByPeriod: {},
        });
      }

      const mSubMap = subRowDim ? subBuckets.get(m.name) : undefined;
      const childCount = mSubMap ? mSubMap.size : 0;
      const isExpanded = Boolean(subRowDim && expandedMetrics[m.name] && childCount > 0);
      const bucket = metricBuckets.get(m.name) ?? { base: {}, adj: {}, delta: {} };

      rows.push(
        buildDataRow(
          `metric::${m.name}`,
          "metric",
          m,
          m.label,
          null,
          childCount,
          isExpanded,
          bucket,
        ),
      );

      if (isExpanded && mSubMap) {
        const sortedSubKeys = Array.from(mSubMap.keys()).sort((a, b) => a.localeCompare(b));
        for (const sVal of sortedSubKeys) {
          rows.push(
            buildDataRow(
              `sub::${m.name}::${sVal}`,
              "subrow",
              m,
              sVal,
              sVal,
              0,
              false,
              mSubMap.get(sVal)!,
            ),
          );
        }
      }
    }

    return { rowData: rows, periods: sortedP };
  }, [statementTable, subRowsTable, sortedMetrics, timeAxisName, subRowDim, expandedMetrics, displayMode, lockedSubSet]);

  const openEditorForCell = useCallback(
    (row: StatementRow | undefined, colId: string) => {
      if (!row || row.__rowKind === "group" || !row.__editable || !row.__overlayInput || !row.__metricMeta) {
        return;
      }
      if (row.__isLocked) return;

      if (colId === "__adjTotal") {
        setEditing({
          metricName: row.__metricName,
          metricMeta: row.__metricMeta,
          overlayInput: row.__overlayInput,
          subVal: row.__subVal,
          period: null,
          periodLabel: "Full horizon",
          currentBase: row.__baseTotal,
          currentAdj: row.__adjTotal,
        });
        setEditInput(row.__adjTotal.toFixed(2));
        return;
      }

      if (!colId.startsWith("p_")) return;
      const pKey = colId.slice(2);
      if (lockedPeriodSet.has(pKey)) return;
      const matched = periods.find((p) => String(p) === pKey);
      if (matched === undefined) return;
      const curAdj = row.__adjByPeriod[pKey] ?? 0;
      const curBase = row.__baseByPeriod[pKey] ?? 0;
      setEditing({
        metricName: row.__metricName,
        metricMeta: row.__metricMeta,
        overlayInput: row.__overlayInput,
        subVal: row.__subVal,
        period: matched,
        periodLabel: formatPeriodLabel(matched, timeAxisName),
        currentBase: curBase,
        currentAdj: curAdj,
      });
      setEditInput(curAdj.toFixed(2));
    },
    [periods, timeAxisName, lockedPeriodSet],
  );

  const handleApplyBreakback = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const rawStr = editInput.trim().replace(/\$/g, "").replace(/[mM]$/, "");
    if (!rawStr) return;

    const isRelative = rawStr.startsWith("+") || rawStr.startsWith("-");
    const parsed = Number(rawStr);
    if (!Number.isFinite(parsed)) return;

    const delta = isRelative ? parsed : parsed - editing.currentAdj;
    if (Math.abs(delta) < 1e-6) {
      setEditing(null);
      return;
    }

    const filters: Record<string, (string | number)[]> = { ...activeFilters };
    if (editing.period !== null) {
      filters[timeAxisName] = [editing.period];
    }
    if (editing.subVal !== null && subRowDim) {
      filters[subRowDim] = [editing.subVal];
    }

    const lockedScopes: Record<string, (string | number)[]>[] = [];
    if (editing.period === null && lockedPeriods.length > 0) {
      for (const lp of lockedPeriods) {
        lockedScopes.push({ [timeAxisName]: [lp] });
      }
    }
    if (editing.subVal === null && subRowDim && lockedSubVals.length > 0) {
      for (const ls of lockedSubVals) {
        lockedScopes.push({ [subRowDim]: [ls] });
      }
    }

    const overlayMeta = allColumns[editing.overlayInput];
    const weightCol =
      editAlloc === "weight_col" ? (overlayMeta?.weight_col ?? undefined) : undefined;
    const scopeLabel = buildScopePrefix(activeFilters, scenarioAxisName, editing.subVal);
    const signStr = `${delta >= 0 ? "+" : "-"}$${Math.abs(delta).toFixed(1)}M`;
    const allocName =
      editAlloc === "equal" ? "equal split" : editAlloc === "weight_col" ? "weight col" : "pro-rata";

    onApplyBreakbackRule({
      id: `breakback_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${scopeLabel} ${editing.metricMeta.label.replace(" ($M)", "")} ${editing.periodLabel} ${signStr}`,
      enabled: true,
      filters,
      ...(lockedScopes.length > 0 ? { locked_scopes: lockedScopes } : {}),
      target_metric: editing.overlayInput,
      operation: "add",
      value: Number(delta.toFixed(4)),
      allocation: editAlloc,
      ...(weightCol ? { weight_col: weightCol } : {}),
      rationale: isRelative
        ? `P&L breakback delta (${signStr}, ${allocName}) on ${editing.periodLabel}`
        : `P&L breakback target ($${parsed.toFixed(2)}M, ${signStr}, ${allocName}) on ${editing.periodLabel}`,
    });

    setEditing(null);
  };

  const allExpanded = useMemo(
    () =>
      Boolean(subRowDim) &&
      sortedMetrics.length > 0 &&
      sortedMetrics.every((m) => Boolean(expandedMetrics[m.name])),
    [subRowDim, sortedMetrics, expandedMetrics],
  );

  const handleToggleAll = () => {
    if (allExpanded) {
      setExpandedMetrics({});
    } else {
      const next: Record<string, boolean> = {};
      for (const m of sortedMetrics) next[m.name] = true;
      setExpandedMetrics(next);
    }
  };

  const colDefs = useMemo<ColDef<StatementRow>[]>(() => {
    const goodColor = theme === "dark" ? "#4ade80" : "#15803d";
    const badColor = theme === "dark" ? "#f87171" : "#c53030";
    const mutedColor = theme === "dark" ? "#919ba8" : "#5f6b76";
    const editableTint =
      theme === "dark" ? "rgba(79, 209, 197, 0.06)" : "rgba(44, 122, 112, 0.045)";

    const labelDef: ColDef<StatementRow> = {
      field: "__label",
      headerName: "Statement line",
      pinned: "left",
      minWidth: 244,
      sortable: false,
      cellRenderer: (params: ICellRendererParams<StatementRow>) => {
        const row = params.data;
        if (!row) return null;
        if (row.__rowKind === "group") {
          return <span className="stmt-group-label">{row.__label}</span>;
        }
        if (row.__rowKind === "subrow") {
          const locked = row.__isLocked;
          return (
            <div className="grid-tree-cell grid-tree-child">
              <span className="grid-tree-connector" aria-hidden="true" />
              <span className="grid-tree-label">{row.__label}</span>
              {row.__editable && row.__subVal && (
                <button
                  type="button"
                  className={`stmt-lock-btn ${locked ? "locked" : ""}`}
                  aria-pressed={locked}
                  aria-label={locked ? `Unlock ${row.__subVal}` : `Lock ${row.__subVal} during breakback`}
                  title={locked ? `Unlock ${row.__subVal}` : `Hold ${row.__subVal} constant during top-down breakback`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSubLock(row.__subVal!);
                  }}
                >
                  {locked ? <Lock size={11} strokeWidth={2} aria-hidden="true" /> : <Unlock size={11} strokeWidth={1.75} aria-hidden="true" />}
                </button>
              )}
            </div>
          );
        }
        const isActive = row.__metricName === activeMetric;
        return (
          <div className={`grid-tree-cell stmt-metric-cell ${row.__isSummary ? "summary" : ""} ${isActive ? "tracked" : ""}`}>
            {subRowDim && (
              <button
                type="button"
                className="grid-expand-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMetricExpand(row.__metricName);
                }}
                aria-label={row.__isExpanded ? `Collapse ${row.__label}` : `Expand ${row.__label}`}
                aria-expanded={row.__isExpanded}
                disabled={row.__childCount === 0}
              >
                {row.__isExpanded ? (
                  <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
                )}
              </button>
            )}
            <span className="grid-tree-label">{row.__label}</span>
            {row.__editable && (
              <span className="stmt-edit-badge" title="Double-click or press Enter on any period cell to edit top-down">
                <Pencil size={9} strokeWidth={2} aria-hidden="true" />
                <span>Edit</span>
              </span>
            )}
            {subRowDim && row.__childCount > 0 && (
              <span className="grid-child-count num">{row.__childCount}</span>
            )}
          </div>
        );
      },
    };

    const pDefs: ColDef<StatementRow>[] = periods.map((p) => {
      const pKey = String(p);
      const isLockedP = lockedPeriodSet.has(pKey);
      return {
        field: `p_${pKey}`,
        headerName: `${formatPeriodLabel(p, timeAxisName)}${isLockedP ? " 🔒" : ""}`,
        minWidth: 104,
        sortable: false,
        type: "rightAligned",
        valueFormatter: (params) => {
          const row = params.data;
          if (!row || row.__rowKind === "group") return "";
          return formatMetric(Number(params.value ?? 0), row.__metricMeta?.unit, displayMode === "delta");
        },
        cellStyle: (params): Record<string, string | number> => {
          const row = params.data;
          if (!row || row.__rowKind === "group") return {};
          const v = Number(params.value ?? 0);
          const style: Record<string, string | number> = {
            fontVariantNumeric: "tabular-nums",
            fontWeight: row.__isSummary ? 600 : row.__rowKind === "metric" ? 500 : 400,
          };
          if (row.__editable && !isLockedP && !row.__isLocked) {
            style.backgroundColor = editableTint;
            style.cursor = "cell";
          } else if (row.__editable && (isLockedP || row.__isLocked)) {
            style.color = mutedColor;
            style.cursor = "not-allowed";
          }
          if (displayMode === "delta" && Math.abs(v) > 1e-6) {
            style.color = isDeltaFavorable(v, row.__metricMeta?.polarity) ? goodColor : badColor;
          }
          return style;
        },
      };
    });

    const summaryDefs: ColDef<StatementRow>[] = [
      {
        field: "__adjTotal",
        headerName: "Adj Total",
        minWidth: 112,
        sortable: false,
        type: "rightAligned",
        valueFormatter: (p) => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return "";
          return formatMetric(Number(p.value ?? 0), row.__metricMeta?.unit);
        },
        cellStyle: (p): Record<string, string | number> => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return {};
          return {
            fontWeight: 600,
            fontVariantNumeric: "tabular-nums",
            ...(row.__editable && !row.__isLocked ? { backgroundColor: editableTint, cursor: "cell" } : {}),
          };
        },
      },
      {
        field: "__baseTotal",
        headerName: "Base Total",
        minWidth: 110,
        sortable: false,
        type: "rightAligned",
        valueFormatter: (p) => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return "";
          return formatMetric(Number(p.value ?? 0), row.__metricMeta?.unit);
        },
        cellStyle: { color: mutedColor, fontVariantNumeric: "tabular-nums" },
      },
      {
        field: "__deltaTotal",
        headerName: "Delta",
        minWidth: 104,
        sortable: false,
        type: "rightAligned",
        valueFormatter: (p) => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return "";
          return formatMetric(Number(p.value ?? 0), row.__metricMeta?.unit, true);
        },
        cellStyle: (p): Record<string, string | number> => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return {};
          const v = Number(p.value ?? 0);
          return {
            color:
              Math.abs(v) < 1e-6
                ? mutedColor
                : isDeltaFavorable(v, row.__metricMeta?.polarity)
                  ? goodColor
                  : badColor,
            fontWeight: 600,
            fontVariantNumeric: "tabular-nums",
          };
        },
      },
      {
        field: "__deltaPct",
        headerName: "Delta %",
        minWidth: 82,
        sortable: false,
        type: "rightAligned",
        valueFormatter: (p) => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return "";
          const v = Number(p.value ?? 0);
          return `${v > 0 ? "+" : ""}${(v * 100).toFixed(2)}%`;
        },
        cellStyle: (p): Record<string, string | number> => {
          const row = p.data;
          if (!row || row.__rowKind === "group") return {};
          const v = Number(p.value ?? 0);
          return {
            color:
              Math.abs(v) < 1e-6
                ? mutedColor
                : isDeltaFavorable(v, row.__metricMeta?.polarity)
                  ? goodColor
                  : badColor,
            fontVariantNumeric: "tabular-nums",
          };
        },
      },
    ];

    return [labelDef, ...pDefs, ...summaryDefs];
  }, [
    periods,
    timeAxisName,
    displayMode,
    subRowDim,
    activeMetric,
    lockedPeriodSet,
    theme,
    toggleMetricExpand,
    toggleSubLock,
  ]);

  const handleCellClicked = (ev: CellClickedEvent<StatementRow>) => {
    const row = ev.data;
    if (!row || row.__rowKind === "group") return;
    if (row.__metricName && row.__metricName !== activeMetric) {
      onSelectActiveMetric(row.__metricName);
    }
  };

  const handleCellDoubleClicked = (ev: CellDoubleClickedEvent<StatementRow>) => {
    openEditorForCell(ev.data, ev.column.getColId());
  };

  const handleCellKeyDown = (ev: CellKeyDownEvent<StatementRow>) => {
    const keyEv = ev.event as KeyboardEvent | undefined;
    if (keyEv?.key === "Enter") {
      openEditorForCell(ev.data, ev.column.getColId());
    }
  };

  const handleExportCsv = () => {
    const dataRows = rowData.filter((r) => r.__rowKind !== "group");
    if (dataRows.length === 0) return;

    const headers = ["section", "statement_line"];
    if (subRowDim) headers.push(subRowDim);
    for (const p of periods) headers.push(formatPeriodLabel(p, timeAxisName));
    headers.push("Adj Total", "Base Total", "Delta", "Delta %");

    const lines = [headers.map(escapeCsvCell).join(",")];
    for (const r of dataRows) {
      const cells: (string | number)[] = [r.__groupLabel, r.__metricMeta?.label ?? r.__label];
      if (subRowDim) cells.push(r.__subVal ?? "");
      for (const p of periods) {
        cells.push(Number(r[`p_${String(p)}`] ?? 0));
      }
      cells.push(r.__adjTotal, r.__baseTotal, r.__deltaTotal, `${(r.__deltaPct * 100).toFixed(2)}%`);
      lines.push(cells.map(escapeCsvCell).join(","));
    }

    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pnl_statement_${displayMode}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const editUnitShort =
    editing?.metricMeta.unit === "usd"
      ? "$M"
      : editing?.metricMeta.unit === "pct"
        ? "%"
        : editing?.metricMeta.unit === "bps"
          ? "bps"
          : "";

  const breakbackPreview = useMemo(() => {
    if (!editing) return null;
    const rawStr = editInput.trim().replace(/\$/g, "").replace(/[mM]$/, "");
    if (!rawStr) return null;
    const isRelative = rawStr.startsWith("+") || rawStr.startsWith("-");
    const parsed = Number(rawStr);
    if (!Number.isFinite(parsed)) return { invalid: true as const };
    const delta = isRelative ? parsed : parsed - editing.currentAdj;
    const nextVal = editing.currentAdj + delta;
    const looksLikeFullDollars =
      editing.metricMeta.unit === "usd" && Math.abs(parsed) >= 100_000;
    return {
      invalid: false as const,
      isRelative,
      parsed,
      delta,
      nextVal,
      looksLikeFullDollars,
    };
  }, [editing, editInput]);

  return (
    <section className="statement-section" aria-label="P&L Statement grid">
      <div className="section-head">
        <div>
          <div className="section-title">P&amp;L &amp; Balance Statement</div>
          <div className="section-sub">
            Click a row to inspect attribution · Double-click or press Enter on highlighted cells for top-down breakback
          </div>
        </div>
        <div className="matrix-head-actions">
          {dimensions.length > 0 && (
            <label className="inline-ctrl">
              <span className="ctrl-label">Sub Rows</span>
              <select
                className="select select-sm"
                value={subRowDim ?? ""}
                onChange={(e) => onChangeSubRowDim(e.target.value || null)}
                aria-label="Sub Rows dimension"
              >
                <option value="">None</option>
                {dimensions.map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="segmented" role="group" aria-label="Statement value display mode">
            {(["adj", "base", "delta"] as const).map((mode) => (
              <button
                type="button"
                key={mode}
                className={`seg-btn ${displayMode === mode ? "active" : ""}`}
                aria-pressed={displayMode === mode}
                onClick={() => onDisplayModeChange(mode)}
              >
                {mode === "adj" ? "Adjusted" : mode === "base" ? "Base" : "Delta"}
              </button>
            ))}
          </div>
          {subRowDim && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleToggleAll}>
              {allExpanded ? "Collapse all" : "Expand all"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleExportCsv}
            disabled={rowData.length === 0}
          >
            <Download size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Period Hold / Lock Strip for top-down breakback */}
      {periods.length > 0 && (
        <div className="period-lock-strip stmt-lock-strip">
          <span className="ctrl-label period-lock-label">
            <Lock size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>Hold periods</span>
          </span>
          <div className="period-lock-chips" role="group" aria-label="Hold or lock periods during breakback">
            {periods.map((p) => {
              const locked = lockedPeriodSet.has(String(p));
              const label = formatPeriodLabel(p, timeAxisName);
              return (
                <button
                  key={String(p)}
                  type="button"
                  className={`chip period-lock-chip ${locked ? "locked" : ""}`}
                  aria-pressed={locked}
                  onClick={() => togglePeriodLock(p)}
                >
                  {locked ? <Lock size={10} strokeWidth={2} aria-hidden="true" /> : <Unlock size={10} strokeWidth={1.75} aria-hidden="true" />}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          {(lockedPeriods.length > 0 || lockedSubVals.length > 0) && (
            <button
              type="button"
              className="link-btn period-lock-clear"
              onClick={() => {
                setLockedPeriods([]);
                setLockedSubVals([]);
              }}
            >
              Clear locks ({lockedPeriods.length + lockedSubVals.length})
            </button>
          )}
        </div>
      )}

      {/* Inline Breakback Editor Bar */}
      {editing && (
        <form className="breakback-bar" onSubmit={handleApplyBreakback} aria-label="Inline top-down breakback editor">
          <div className="breakback-info">
            <span className="breakback-title">
              Edit {editing.metricMeta.label}
              {editing.subVal ? ` · ${editing.subVal}` : ""} · {editing.periodLabel}
            </span>
            <span className="breakback-current mono">
              Base {formatMetric(editing.currentBase, editing.metricMeta.unit)} · Current{" "}
              {formatMetric(editing.currentAdj, editing.metricMeta.unit)}
              {breakbackPreview && !breakbackPreview.invalid && (
                <>
                  {" → "}
                  <strong>{formatMetric(breakbackPreview.nextVal, editing.metricMeta.unit)}</strong>{" "}
                  ({formatMetric(breakbackPreview.delta, editing.metricMeta.unit, true)})
                </>
              )}
            </span>
            {breakbackPreview && !breakbackPreview.invalid && breakbackPreview.looksLikeFullDollars && (
              <span className="bounds-warn" role="alert">
                Amounts are in $M (millions) — enter -25 for -$25M, not -25,000,000.
              </span>
            )}
          </div>

          <div className="breakback-controls">
            <label className="inline-ctrl">
              <span className="ctrl-label">
                Target or +/- Δ{editUnitShort ? ` (${editUnitShort})` : ""}
              </span>
              <span className="breakback-input-wrap">
                <input
                  ref={editInputRef}
                  type="text"
                  className="input mono breakback-input"
                  value={editInput}
                  onChange={(e) => setEditInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing(null);
                  }}
                  placeholder={editing.metricMeta.unit === "usd" ? "e.g. 950 or -25 ($M)" : "e.g. 950 or -25"}
                  aria-label={`Target value or relative delta in ${editUnitShort || "units"} for ${editing.metricMeta.label} ${editing.periodLabel}`}
                />
                {editUnitShort && (
                  <span className="breakback-unit-tag mono" aria-hidden="true">
                    {editUnitShort}
                  </span>
                )}
              </span>
            </label>

            <label className="inline-ctrl">
              <span className="ctrl-label">Allocation</span>
              <select
                className="select select-sm"
                value={editAlloc}
                onChange={(e) => setEditAlloc(e.target.value as AllocationType)}
                aria-label="Breakback allocation method"
              >
                <option value="pro_rata">Pro-rata</option>
                <option value="equal">Equal split</option>
                <option value="weight_col">Weight column</option>
              </select>
            </label>

            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={!breakbackPreview || breakbackPreview.invalid}
            >
              Apply breakback
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setEditing(null)}
              aria-label="Cancel breakback edit"
            >
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </form>
      )}

      <div className="ag-wrapper statement-ag-wrapper">
        <AgGridReact<StatementRow>
          theme={gridTheme}
          rowData={rowData}
          columnDefs={colDefs}
          getRowId={(params) => params.data.__rowId}
          getRowClass={(params) => {
            const d = params.data;
            if (!d) return undefined;
            if (d.__rowKind === "group") return "stmt-row-group";
            if (d.__rowKind === "subrow") return "grid-row-child";
            if (d.__isSummary) return "stmt-row-summary";
            return undefined;
          }}
          defaultColDef={{ sortable: false, resizable: true, flex: 1 }}
          onCellClicked={handleCellClicked}
          onCellDoubleClicked={handleCellDoubleClicked}
          onCellKeyDown={handleCellKeyDown}
          onGridReady={() => {
            document
              .querySelectorAll(".statement-ag-wrapper .ag-header-viewport[role='presentation'][tabindex]")
              .forEach((el) => el.removeAttribute("tabindex"));
          }}
          rowHeight={32}
          headerHeight={34}
          animateRows={false}
        />
      </div>
    </section>
  );
}
