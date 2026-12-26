import { useCallback, useEffect, useMemo, useState } from "react";
import type { Table } from "apache-arrow";
import { AgGridReact } from "ag-grid-react";
import {
  themeQuartz,
  type CellClickedEvent,
  type ColDef,
  type ICellRendererParams,
} from "ag-grid-community";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { formatMetric, formatPeriodLabel, isDeltaFavorable } from "../api/client";
import type { ColumnMeta } from "../api/types";

interface ForecastGridProps {
  arrowTable: Table | null;
  groupByDim: string;
  rowOptions?: ColumnMeta[];
  onChangeGroupByDim?: (dim: string) => void;
  timeAxisName: string;
  metricMeta: ColumnMeta | undefined;
  displayMode: "adj" | "base" | "delta";
  onDisplayModeChange?: (mode: "adj" | "base" | "delta") => void;
  theme: "light" | "dark";
  onCellQuickTweak: (dimValue: string, period: string | number | null, childDimValue?: string | null) => void;
  drillDownDim?: string | null;
  drillDownOptions?: ColumnMeta[];
  onChangeDrillDownDim?: (dim: string | null) => void;
  childArrowTable?: Table | null;
}

interface PivotRow {
  __rowId: string;
  __dimValue: string;
  __isParent: boolean;
  __isChild: boolean;
  __isExpanded: boolean;
  __parentVal: string;
  __childVal: string | null;
  __childCount: number;
  __baseTotal: number;
  __adjTotal: number;
  __deltaTotal: number;
  __deltaPct: number;
  [key: string]: string | number | boolean | null;
}

interface MetricBucket {
  base: Record<string, number>;
  adj: Record<string, number>;
  delta: Record<string, number>;
}

function formatDimName(dim: string): string {
  return dim.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function ForecastGrid({
  arrowTable,
  groupByDim,
  rowOptions,
  onChangeGroupByDim,
  timeAxisName,
  metricMeta,
  displayMode,
  onDisplayModeChange,
  theme,
  onCellQuickTweak,
  drillDownDim = null,
  drillDownOptions,
  onChangeDrillDownDim,
  childArrowTable = null,
}: ForecastGridProps) {
  const unit = metricMeta?.unit ?? "usd";
  const isAvg = metricMeta?.agg === "weighted_avg";

  const [expandedParents, setExpandedParents] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setExpandedParents({});
  }, [groupByDim, drillDownDim]);

  const toggleParent = useCallback((parentVal: string) => {
    setExpandedParents((prev) => ({
      ...prev,
      [parentVal]: !prev[parentVal],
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
            oddRowBackgroundColor: "#181b22",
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
            oddRowBackgroundColor: "#fcfcfb",
            fontSize: 12,
            fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          }),
    [theme],
  );

  const availableDrillOptions = useMemo(
    () => (drillDownOptions ?? []).filter((opt) => opt.name !== groupByDim),
    [drillDownOptions, groupByDim],
  );

  const hasDrillDown = Boolean(drillDownDim && childArrowTable);

  const { rowData, periods, parentKeys, childRowCount } = useMemo(() => {
    if (!arrowTable || !metricMeta) {
      return {
        rowData: [] as PivotRow[],
        periods: [] as (string | number)[],
        parentKeys: [] as string[],
        childRowCount: 0,
      };
    }

    const dimCol = arrowTable.getChild(groupByDim);
    const tCol = arrowTable.getChild(timeAxisName);
    const baseCol = arrowTable.getChild(`${metricMeta.name}_base`);
    const adjCol = arrowTable.getChild(`${metricMeta.name}_adj`);
    const deltaCol = arrowTable.getChild(`${metricMeta.name}_delta`);

    if (!dimCol || !tCol || !baseCol || !adjCol || !deltaCol) {
      return {
        rowData: [] as PivotRow[],
        periods: [] as (string | number)[],
        parentKeys: [] as string[],
        childRowCount: 0,
      };
    }

    const pMap = new Map<string, string | number>();
    const byParent = new Map<string, MetricBucket>();

    for (let i = 0; i < arrowTable.numRows; i++) {
      const dimVal = String(dimCol.get(i));
      const rawP = tCol.get(i);
      const pVal = typeof rawP === "number" ? rawP : String(rawP);
      const pKey = String(pVal);
      pMap.set(pKey, pVal);
      if (!byParent.has(dimVal)) {
        byParent.set(dimVal, { base: {}, adj: {}, delta: {} });
      }
      const bucket = byParent.get(dimVal)!;
      bucket.base[pKey] = Number(baseCol.get(i) ?? 0);
      bucket.adj[pKey] = Number(adjCol.get(i) ?? 0);
      bucket.delta[pKey] = Number(deltaCol.get(i) ?? 0);
    }

    const childrenByParent = new Map<string, Map<string, MetricBucket>>();
    if (drillDownDim && childArrowTable) {
      const cParentCol = childArrowTable.getChild(groupByDim);
      const cChildCol = childArrowTable.getChild(drillDownDim);
      const cTimeCol = childArrowTable.getChild(timeAxisName);
      const cBaseCol = childArrowTable.getChild(`${metricMeta.name}_base`);
      const cAdjCol = childArrowTable.getChild(`${metricMeta.name}_adj`);
      const cDeltaCol = childArrowTable.getChild(`${metricMeta.name}_delta`);

      if (cParentCol && cChildCol && cTimeCol && cBaseCol && cAdjCol && cDeltaCol) {
        for (let i = 0; i < childArrowTable.numRows; i++) {
          const pDim = String(cParentCol.get(i));
          const cDim = String(cChildCol.get(i));
          const rawP = cTimeCol.get(i);
          const pVal = typeof rawP === "number" ? rawP : String(rawP);
          const pKey = String(pVal);
          pMap.set(pKey, pVal);

          if (!childrenByParent.has(pDim)) {
            childrenByParent.set(pDim, new Map<string, MetricBucket>());
          }
          const cMap = childrenByParent.get(pDim)!;
          if (!cMap.has(cDim)) {
            cMap.set(cDim, { base: {}, adj: {}, delta: {} });
          }
          const cBucket = cMap.get(cDim)!;
          cBucket.base[pKey] = Number(cBaseCol.get(i) ?? 0);
          cBucket.adj[pKey] = Number(cAdjCol.get(i) ?? 0);
          cBucket.delta[pKey] = Number(cDeltaCol.get(i) ?? 0);
        }
      }
    }

    const sortedP = Array.from(pMap.values()).sort((a, b) =>
      typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)),
    );

    const buildRow = (
      rowId: string,
      dimValue: string,
      isParent: boolean,
      isChild: boolean,
      isExpanded: boolean,
      parentVal: string,
      childVal: string | null,
      childCount: number,
      bucket: MetricBucket,
    ): PivotRow => {
      let sumBase = 0;
      let sumAdj = 0;
      let sumDelta = 0;
      const periodFields: Record<string, number> = {};
      for (const p of sortedP) {
        const pKey = String(p);
        const b = bucket.base[pKey] ?? 0;
        const a = bucket.adj[pKey] ?? 0;
        const d = bucket.delta[pKey] ?? 0;
        sumBase += b;
        sumAdj += a;
        sumDelta += d;
        periodFields[`p_${pKey}`] = displayMode === "base" ? b : displayMode === "delta" ? d : a;
      }
      const div = isAvg && sortedP.length > 0 ? sortedP.length : 1;
      const baseTotal = sumBase / div;
      const adjTotal = sumAdj / div;
      const deltaTotal = sumDelta / div;
      const deltaPct = Math.abs(baseTotal) > 1e-12 ? deltaTotal / Math.abs(baseTotal) : 0;

      return {
        __rowId: rowId,
        __dimValue: dimValue,
        __isParent: isParent,
        __isChild: isChild,
        __isExpanded: isExpanded,
        __parentVal: parentVal,
        __childVal: childVal,
        __childCount: childCount,
        __baseTotal: baseTotal,
        __adjTotal: adjTotal,
        __deltaTotal: deltaTotal,
        __deltaPct: deltaPct,
        ...periodFields,
      };
    };

    const rows: PivotRow[] = [];
    const pKeys: string[] = [];
    let visibleChildren = 0;

    for (const [parentVal, bucket] of byParent.entries()) {
      pKeys.push(parentVal);
      const childMap = hasDrillDown ? childrenByParent.get(parentVal) : undefined;
      const childCount = childMap ? childMap.size : 0;
      const isExpanded = Boolean(hasDrillDown && expandedParents[parentVal] && childCount > 0);

      rows.push(
        buildRow(
          `parent::${parentVal}`,
          parentVal,
          true,
          false,
          isExpanded,
          parentVal,
          null,
          childCount,
          bucket,
        ),
      );

      if (isExpanded && childMap) {
        for (const [childVal, cBucket] of childMap.entries()) {
          visibleChildren += 1;
          rows.push(
            buildRow(
              `child::${parentVal}::${childVal}`,
              childVal,
              false,
              true,
              false,
              parentVal,
              childVal,
              0,
              cBucket,
            ),
          );
        }
      }
    }

    return { rowData: rows, periods: sortedP, parentKeys: pKeys, childRowCount: visibleChildren };
  }, [
    arrowTable,
    childArrowTable,
    groupByDim,
    drillDownDim,
    hasDrillDown,
    expandedParents,
    timeAxisName,
    metricMeta,
    displayMode,
    isAvg,
  ]);

  const allExpanded = useMemo(
    () => parentKeys.length > 0 && parentKeys.every((k) => Boolean(expandedParents[k])),
    [parentKeys, expandedParents],
  );

  const handleToggleAll = () => {
    if (allExpanded) {
      setExpandedParents({});
    } else {
      const next: Record<string, boolean> = {};
      for (const k of parentKeys) {
        next[k] = true;
      }
      setExpandedParents(next);
    }
  };

  const drillDownLabel = useMemo(() => {
    if (!drillDownDim) return "";
    const meta = drillDownOptions?.find((d) => d.name === drillDownDim);
    return meta?.label ?? formatDimName(drillDownDim);
  }, [drillDownDim, drillDownOptions]);

  const colDefs = useMemo<ColDef<PivotRow>[]>(() => {
    const dimLabel = formatDimName(groupByDim);
    const dimDef: ColDef<PivotRow> = {
      field: "__dimValue",
      headerName: drillDownDim ? `${dimLabel} / ${drillDownLabel}` : dimLabel,
      pinned: "left",
      minWidth: hasDrillDown ? 196 : 150,
      sortable: !hasDrillDown,
      cellStyle: (params): Record<string, string | number> => ({
        fontWeight: params.data?.__isChild ? 400 : 500,
        cursor: "pointer",
      }),
      cellRenderer: (params: ICellRendererParams<PivotRow>) => {
        const row = params.data;
        if (!row) return null;
        if (!hasDrillDown) {
          return <span>{row.__dimValue}</span>;
        }
        if (row.__isChild) {
          return (
            <div className="grid-tree-cell grid-tree-child">
              <span className="grid-tree-connector" aria-hidden="true" />
              <span className="grid-tree-label">{row.__childVal}</span>
            </div>
          );
        }
        const isExpanded = row.__isExpanded;
        return (
          <div className="grid-tree-cell grid-tree-parent">
            <button
              type="button"
              className="grid-expand-btn"
              onClick={(e) => {
                e.stopPropagation();
                toggleParent(row.__parentVal);
              }}
              aria-label={isExpanded ? `Collapse ${row.__parentVal}` : `Expand ${row.__parentVal}`}
              aria-expanded={isExpanded}
              disabled={row.__childCount === 0}
            >
              {isExpanded ? <ChevronDown size={13} strokeWidth={2} /> : <ChevronRight size={13} strokeWidth={2} />}
            </button>
            <span className="grid-tree-label">{row.__dimValue}</span>
            {row.__childCount > 0 && <span className="grid-child-count num">{row.__childCount}</span>}
          </div>
        );
      },
    };

    const goodColor = theme === "dark" ? "#4ade80" : "#15803d";
    const badColor = theme === "dark" ? "#f87171" : "#c53030";
    const mutedColor = theme === "dark" ? "#919ba8" : "#5f6b76";

    const pDefs: ColDef<PivotRow>[] = periods.map((p) => {
      const pKey = String(p);
      return {
        field: `p_${pKey}`,
        headerName: formatPeriodLabel(p, timeAxisName),
        minWidth: 94,
        sortable: !hasDrillDown,
        type: "rightAligned",
        valueFormatter: (params) => formatMetric(Number(params.value ?? 0), unit, displayMode === "delta"),
        cellStyle: (params): Record<string, string | number> => {
          const v = Number(params.value ?? 0);
          if (displayMode === "delta" && Math.abs(v) > 1e-6) {
            return {
              color: isDeltaFavorable(v, metricMeta?.polarity) ? goodColor : badColor,
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
              cursor: "pointer",
            };
          }
          return { fontVariantNumeric: "tabular-nums", cursor: "pointer" };
        },
      };
    });

    const summaryLabel = isAvg ? "Avg" : "Total";
    const summaryDefs: ColDef<PivotRow>[] = [
      {
        field: "__adjTotal",
        headerName: `Adj ${summaryLabel}`,
        minWidth: 112,
        sortable: !hasDrillDown,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { fontWeight: 600, fontVariantNumeric: "tabular-nums" },
      },
      {
        field: "__baseTotal",
        headerName: `Base ${summaryLabel}`,
        minWidth: 112,
        sortable: !hasDrillDown,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { color: mutedColor, fontVariantNumeric: "tabular-nums" },
      },
      {
        field: "__deltaTotal",
        headerName: "Delta",
        minWidth: 108,
        sortable: !hasDrillDown,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit, true),
        cellStyle: (p): Record<string, string | number> => {
          const v = Number(p.value ?? 0);
          return {
            color: Math.abs(v) < 1e-6 ? mutedColor : isDeltaFavorable(v, metricMeta?.polarity) ? goodColor : badColor,
            fontWeight: 600,
            fontVariantNumeric: "tabular-nums",
          };
        },
      },
      {
        field: "__deltaPct",
        headerName: "Delta %",
        minWidth: 84,
        sortable: !hasDrillDown,
        type: "rightAligned",
        valueFormatter: (p) => {
          const v = Number(p.value ?? 0);
          return `${v > 0 ? "+" : ""}${(v * 100).toFixed(2)}%`;
        },
        cellStyle: (p): Record<string, string | number> => {
          const v = Number(p.value ?? 0);
          return {
            color: Math.abs(v) < 1e-6 ? mutedColor : isDeltaFavorable(v, metricMeta?.polarity) ? goodColor : badColor,
            fontVariantNumeric: "tabular-nums",
          };
        },
      },
    ];

    return [dimDef, ...pDefs, ...summaryDefs];
  }, [
    groupByDim,
    drillDownDim,
    drillDownLabel,
    hasDrillDown,
    toggleParent,
    periods,
    timeAxisName,
    unit,
    displayMode,
    isAvg,
    metricMeta?.polarity,
    theme,
  ]);

  const handleCellClicked = (ev: CellClickedEvent<PivotRow>) => {
    const target = ev.event?.target as HTMLElement | null;
    if (target?.closest(".grid-expand-btn")) return;

    const row = ev.data;
    if (!row || !row.__parentVal) return;

    const colId = ev.column.getColId();
    const matched = colId.startsWith("p_")
      ? (periods.find((p) => String(p) === colId.slice(2)) ?? null)
      : null;

    if (row.__isChild) {
      onCellQuickTweak(row.__parentVal, matched, row.__childVal);
    } else {
      onCellQuickTweak(row.__parentVal, matched, null);
    }
  };

  const handleExportCsv = () => {
    if (rowData.length === 0) return;

    const summaryLabel = isAvg ? "Avg" : "Total";
    const headers: string[] = [groupByDim];
    if (drillDownDim) headers.push(drillDownDim);
    for (const p of periods) {
      headers.push(formatPeriodLabel(p, timeAxisName));
    }
    headers.push(`Adj ${summaryLabel}`, `Base ${summaryLabel}`, "Delta", "Delta %");

    const lines: string[] = [headers.map(escapeCsvCell).join(",")];
    for (const row of rowData) {
      const cells: (string | number)[] = [row.__parentVal];
      if (drillDownDim) {
        cells.push(row.__isChild ? (row.__childVal ?? "") : "");
      }
      for (const p of periods) {
        const val = Number(row[`p_${String(p)}`] ?? 0);
        cells.push(Number.isFinite(val) ? val : "");
      }
      cells.push(
        Number.isFinite(row.__adjTotal) ? row.__adjTotal : "",
        Number.isFinite(row.__baseTotal) ? row.__baseTotal : "",
        Number.isFinite(row.__deltaTotal) ? row.__deltaTotal : "",
        `${(row.__deltaPct * 100).toFixed(2)}%`,
      );
      lines.push(cells.map(escapeCsvCell).join(","));
    }

    const csv = lines.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const metricSlug = metricMeta?.name ?? "forecast";
    const dimSlug = drillDownDim ? `${groupByDim}_${drillDownDim}` : groupByDim;
    link.href = url;
    link.download = `${metricSlug}_${dimSlug}_${displayMode}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section className="matrix-section">
      <div className="section-head">
        <div>
          <div className="section-title">{metricMeta?.label ?? "Forecast"} matrix</div>
          <div className="section-sub">Arrow IPC + DuckDB roll-up · Click any cell to pre-fill the precision form</div>
        </div>
        <div className="matrix-head-actions">
          {onChangeGroupByDim && rowOptions && rowOptions.length > 0 && (
            <label className="inline-ctrl">
              <span className="ctrl-label">Rows</span>
              <select
                className="select select-sm"
                value={groupByDim}
                onChange={(e) => onChangeGroupByDim(e.target.value)}
                aria-label="Rows dimension"
              >
                {rowOptions.map((opt) => (
                  <option key={opt.name} value={opt.name}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {onChangeDrillDownDim && availableDrillOptions.length > 0 && (
            <label className="inline-ctrl">
              <span className="ctrl-label">Sub Rows</span>
              <select
                className="select select-sm"
                value={drillDownDim ?? ""}
                onChange={(e) => onChangeDrillDownDim(e.target.value || null)}
                aria-label="Sub Rows dimension"
              >
                <option value="">None</option>
                {availableDrillOptions.map((opt) => (
                  <option key={opt.name} value={opt.name}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {onDisplayModeChange && (
            <div className="segmented" role="group" aria-label="Grid display mode">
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
          )}
          {drillDownDim && parentKeys.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleToggleAll}
              disabled={!hasDrillDown}
            >
              {allExpanded ? "Collapse all" : "Expand all"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleExportCsv}
            disabled={rowData.length === 0}
            title="Export displayed matrix rows as CSV"
          >
            <Download size={13} strokeWidth={1.75} />
            <span>Export CSV</span>
          </button>
          <span className="chip">
            {parentKeys.length} cohorts{childRowCount > 0 ? ` · ${childRowCount} sub` : ""}
          </span>
        </div>
      </div>
      <div className="ag-wrapper">
        <AgGridReact<PivotRow>
          theme={gridTheme}
          rowData={rowData}
          columnDefs={colDefs}
          getRowId={(params) => params.data.__rowId}
          getRowClass={(params) =>
            params.data?.__isChild
              ? "grid-row-child"
              : hasDrillDown && params.data?.__isParent
                ? "grid-row-parent"
                : undefined
          }
          defaultColDef={{ sortable: !hasDrillDown, resizable: true, flex: 1 }}
          onCellClicked={handleCellClicked}
          onGridReady={() => {
            document
              .querySelectorAll(".ag-wrapper .ag-header-viewport[role='presentation'][tabindex]")
              .forEach((el) => el.removeAttribute("tabindex"));
          }}
          rowHeight={34}
          headerHeight={36}
          animateRows={false}
        />
      </div>
    </section>
  );
}
