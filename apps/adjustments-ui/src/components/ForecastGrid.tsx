import { useMemo } from "react";
import type { Table } from "apache-arrow";
import { AgGridReact } from "ag-grid-react";
import { themeQuartz, type ColDef, type CellClickedEvent } from "ag-grid-community";
import { formatMetric, formatPeriodLabel, isDeltaFavorable } from "../api/client";
import type { ColumnMeta } from "../api/types";

interface ForecastGridProps {
  arrowTable: Table | null;
  groupByDim: string;
  timeAxisName: string;
  metricMeta: ColumnMeta | undefined;
  displayMode: "adj" | "base" | "delta";
  theme: "light" | "dark";
  onCellQuickTweak: (dimValue: string, period: string | number | null) => void;
}

type PivotRow = Record<string, string | number>;

export function ForecastGrid({
  arrowTable,
  groupByDim,
  timeAxisName,
  metricMeta,
  displayMode,
  theme,
  onCellQuickTweak,
}: ForecastGridProps) {
  const unit = metricMeta?.unit ?? "usd";
  const isAvg = metricMeta?.agg === "weighted_avg";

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

  const { rowData, periods } = useMemo(() => {
    if (!arrowTable || !metricMeta) return { rowData: [] as PivotRow[], periods: [] as (string | number)[] };

    const dimCol = arrowTable.getChild(groupByDim);
    const tCol = arrowTable.getChild(timeAxisName);
    const baseCol = arrowTable.getChild(`${metricMeta.name}_base`);
    const adjCol = arrowTable.getChild(`${metricMeta.name}_adj`);
    const deltaCol = arrowTable.getChild(`${metricMeta.name}_delta`);

    if (!dimCol || !tCol || !baseCol || !adjCol || !deltaCol) {
      return { rowData: [] as PivotRow[], periods: [] as (string | number)[] };
    }

    const pMap = new Map<string, string | number>();
    const byDim = new Map<string, { base: Record<string, number>; adj: Record<string, number>; delta: Record<string, number> }>();

    for (let i = 0; i < arrowTable.numRows; i++) {
      const dimVal = String(dimCol.get(i));
      const rawP = tCol.get(i);
      const pVal = typeof rawP === "number" ? rawP : String(rawP);
      const pKey = String(pVal);
      pMap.set(pKey, pVal);
      if (!byDim.has(dimVal)) {
        byDim.set(dimVal, { base: {}, adj: {}, delta: {} });
      }
      const bucket = byDim.get(dimVal)!;
      bucket.base[pKey] = Number(baseCol.get(i) ?? 0);
      bucket.adj[pKey] = Number(adjCol.get(i) ?? 0);
      bucket.delta[pKey] = Number(deltaCol.get(i) ?? 0);
    }

    const sortedP = Array.from(pMap.values()).sort((a, b) =>
      typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)),
    );
    const rows: PivotRow[] = [];

    for (const [dimVal, bucket] of byDim.entries()) {
      const row: PivotRow = { __dimValue: dimVal };
      let sumBase = 0;
      let sumAdj = 0;
      let sumDelta = 0;
      for (const p of sortedP) {
        const pKey = String(p);
        const b = bucket.base[pKey] ?? 0;
        const a = bucket.adj[pKey] ?? 0;
        const d = bucket.delta[pKey] ?? 0;
        sumBase += b;
        sumAdj += a;
        sumDelta += d;
        row[`p_${pKey}`] = displayMode === "base" ? b : displayMode === "delta" ? d : a;
      }
      const div = isAvg && sortedP.length > 0 ? sortedP.length : 1;
      row.__baseTotal = sumBase / div;
      row.__adjTotal = sumAdj / div;
      row.__deltaTotal = sumDelta / div;
      row.__deltaPct = Math.abs(row.__baseTotal) > 1e-12 ? row.__deltaTotal / Math.abs(row.__baseTotal) : 0;
      rows.push(row);
    }

    return { rowData: rows, periods: sortedP };
  }, [arrowTable, groupByDim, timeAxisName, metricMeta, displayMode, isAvg]);

  const colDefs = useMemo<ColDef<PivotRow>[]>(() => {
    const dimLabel = groupByDim.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    const dimDef: ColDef<PivotRow> = {
      field: "__dimValue",
      headerName: dimLabel,
      pinned: "left",
      minWidth: 150,
      cellStyle: { fontWeight: 500, cursor: "pointer" },
    };

    const goodColor = theme === "dark" ? "#4ade80" : "#15803d";
    const badColor = theme === "dark" ? "#f87171" : "#c53030";
    const mutedColor = theme === "dark" ? "#6c7482" : "#8b96a0";

    const pDefs: ColDef<PivotRow>[] = periods.map((p) => {
      const pKey = String(p);
      return {
        field: `p_${pKey}`,
        headerName: formatPeriodLabel(p, timeAxisName),
        minWidth: 94,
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
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { fontWeight: 600, fontVariantNumeric: "tabular-nums" },
      },
      {
        field: "__baseTotal",
        headerName: `Base ${summaryLabel}`,
        minWidth: 112,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { color: mutedColor, fontVariantNumeric: "tabular-nums" },
      },
      {
        field: "__deltaTotal",
        headerName: "Delta",
        minWidth: 108,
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
  }, [groupByDim, periods, timeAxisName, unit, displayMode, isAvg, metricMeta?.polarity, theme]);

  const handleCellClicked = (ev: CellClickedEvent<PivotRow>) => {
    const dimVal = ev.data?.__dimValue;
    if (!dimVal) return;
    const colId = ev.column.getColId();
    if (colId.startsWith("p_")) {
      const rawKey = colId.slice(2);
      const matched = periods.find((p) => String(p) === rawKey) ?? null;
      onCellQuickTweak(String(dimVal), matched);
    } else {
      onCellQuickTweak(String(dimVal), null);
    }
  };

  return (
    <section className="matrix-section">
      <div className="section-head">
        <div>
          <div className="section-title">{metricMeta?.label ?? "Forecast"} matrix</div>
          <div className="section-sub">Arrow IPC + DuckDB roll-up · Click any cell to pre-fill the precision form</div>
        </div>
        <span className="chip">{rowData.length} cohorts</span>
      </div>
      <div className="ag-wrapper">
        <AgGridReact<PivotRow>
          theme={gridTheme}
          rowData={rowData}
          columnDefs={colDefs}
          defaultColDef={{ sortable: true, resizable: true, flex: 1 }}
          onCellClicked={handleCellClicked}
          rowHeight={34}
          headerHeight={36}
          animateRows={false}
        />
      </div>
    </section>
  );
}
