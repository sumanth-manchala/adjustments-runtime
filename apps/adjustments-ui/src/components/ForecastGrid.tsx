import { useMemo } from "react";
import type { Table } from "apache-arrow";
import { AgGridReact } from "ag-grid-react";
import { themeQuartz, type ColDef, type CellClickedEvent } from "ag-grid-community";
import { formatMetric } from "../api/client";
import type { ColumnMeta } from "../api/types";

interface ForecastGridProps {
  arrowTable: Table | null;
  groupByDim: string;
  timeAxisName: string;
  metricMeta: ColumnMeta | undefined;
  displayMode: "adj" | "base" | "delta";
  onCellQuickTweak: (dimValue: string, quarter: number | null) => void;
}

const gridTheme = themeQuartz.withParams({
  backgroundColor: "#0f172a",
  foregroundColor: "#e2e8f0",
  headerBackgroundColor: "#1e293b",
  headerTextColor: "#cbd5e1",
  borderColor: "#334155",
  rowHoverColor: "#1e293b",
  oddRowBackgroundColor: "#111b30",
  fontSize: 12,
  fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
});

type PivotRow = Record<string, string | number>;

export function ForecastGrid({
  arrowTable,
  groupByDim,
  timeAxisName,
  metricMeta,
  displayMode,
  onCellQuickTweak,
}: ForecastGridProps) {
  const unit = metricMeta?.unit ?? "usd";
  const isAvg = metricMeta?.agg === "weighted_avg";

  const { rowData, quarters } = useMemo(() => {
    if (!arrowTable || !metricMeta) return { rowData: [] as PivotRow[], quarters: [] as number[] };

    const dimCol = arrowTable.getChild(groupByDim);
    const tCol = arrowTable.getChild(timeAxisName);
    const baseCol = arrowTable.getChild(`${metricMeta.name}_base`);
    const adjCol = arrowTable.getChild(`${metricMeta.name}_adj`);
    const deltaCol = arrowTable.getChild(`${metricMeta.name}_delta`);

    if (!dimCol || !tCol || !baseCol || !adjCol || !deltaCol) {
      return { rowData: [] as PivotRow[], quarters: [] as number[] };
    }

    const qSet = new Set<number>();
    const byDim = new Map<string, { base: Record<number, number>; adj: Record<number, number>; delta: Record<number, number> }>();

    for (let i = 0; i < arrowTable.numRows; i++) {
      const dimVal = String(dimCol.get(i));
      const q = Number(tCol.get(i));
      qSet.add(q);
      if (!byDim.has(dimVal)) {
        byDim.set(dimVal, { base: {}, adj: {}, delta: {} });
      }
      const bucket = byDim.get(dimVal)!;
      bucket.base[q] = Number(baseCol.get(i) ?? 0);
      bucket.adj[q] = Number(adjCol.get(i) ?? 0);
      bucket.delta[q] = Number(deltaCol.get(i) ?? 0);
    }

    const sortedQ = Array.from(qSet).sort((a, b) => a - b);
    const rows: PivotRow[] = [];

    for (const [dimVal, bucket] of byDim.entries()) {
      const row: PivotRow = { __dimValue: dimVal };
      let sumBase = 0;
      let sumAdj = 0;
      let sumDelta = 0;
      for (const q of sortedQ) {
        const b = bucket.base[q] ?? 0;
        const a = bucket.adj[q] ?? 0;
        const d = bucket.delta[q] ?? 0;
        sumBase += b;
        sumAdj += a;
        sumDelta += d;
        row[`q${q}`] = displayMode === "base" ? b : displayMode === "delta" ? d : a;
      }
      const div = isAvg && sortedQ.length > 0 ? sortedQ.length : 1;
      row.__baseTotal = sumBase / div;
      row.__adjTotal = sumAdj / div;
      row.__deltaTotal = sumDelta / div;
      row.__deltaPct = Math.abs(row.__baseTotal) > 1e-12 ? row.__deltaTotal / Math.abs(row.__baseTotal) : 0;
      rows.push(row);
    }

    return { rowData: rows, quarters: sortedQ };
  }, [arrowTable, groupByDim, timeAxisName, metricMeta, displayMode, isAvg]);

  const colDefs = useMemo<ColDef<PivotRow>[]>(() => {
    const dimDef: ColDef<PivotRow> = {
      field: "__dimValue",
      headerName: groupByDim.replace("_", " ").toUpperCase(),
      pinned: "left",
      minWidth: 140,
      cellStyle: { fontWeight: 600, color: "#f8fafc", cursor: "pointer" },
    };

    const qDefs: ColDef<PivotRow>[] = quarters.map((q) => ({
      field: `q${q}`,
      headerName: `Q${q}`,
      minWidth: 96,
      type: "rightAligned",
      valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit, displayMode === "delta"),
      cellStyle: (p): Record<string, string | number> => {
        const v = Number(p.value ?? 0);
        if (displayMode === "delta" && Math.abs(v) > 1e-6) {
          return {
            color: v > 0 ? "#fbbf24" : "#34d399",
            fontWeight: 600,
            cursor: "pointer",
          };
        }
        return { cursor: "pointer" };
      },
    }));

    const summaryLabel = isAvg ? "9Q Avg" : "9Q Total";
    const summaryDefs: ColDef<PivotRow>[] = [
      {
        field: "__adjTotal",
        headerName: `Adj ${summaryLabel}`,
        minWidth: 120,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { fontWeight: 700, color: "#f8fafc" },
      },
      {
        field: "__baseTotal",
        headerName: `Base ${summaryLabel}`,
        minWidth: 120,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit),
        cellStyle: { color: "#94a3b8" },
      },
      {
        field: "__deltaTotal",
        headerName: "Delta",
        minWidth: 112,
        type: "rightAligned",
        valueFormatter: (p) => formatMetric(Number(p.value ?? 0), unit, true),
        cellStyle: (p) => {
          const v = Number(p.value ?? 0);
          return {
            color: Math.abs(v) < 1e-6 ? "#64748b" : v > 0 ? "#f87171" : "#34d399",
            fontWeight: 600,
          };
        },
      },
      {
        field: "__deltaPct",
        headerName: "Delta %",
        minWidth: 92,
        type: "rightAligned",
        valueFormatter: (p) => {
          const v = Number(p.value ?? 0);
          return `${v > 0 ? "+" : ""}${(v * 100).toFixed(2)}%`;
        },
        cellStyle: (p) => {
          const v = Number(p.value ?? 0);
          return {
            color: Math.abs(v) < 1e-6 ? "#64748b" : v > 0 ? "#f87171" : "#34d399",
          };
        },
      },
    ];

    return [dimDef, ...qDefs, ...summaryDefs];
  }, [groupByDim, quarters, unit, displayMode, isAvg]);

  const handleCellClicked = (ev: CellClickedEvent<PivotRow>) => {
    const dimVal = ev.data?.__dimValue;
    if (!dimVal) return;
    const colId = ev.column.getColId();
    const match = colId.match(/^q(\d+)$/);
    onCellQuickTweak(String(dimVal), match ? Number(match[1]) : null);
  };

  return (
    <div className="panel grid-panel">
      <div className="panel-header">
        <div>
          <span className="panel-title">{metricMeta?.label ?? "Forecast"} Matrix</span>
          <span className="panel-subtitle">
            Powered by Arrow IPC + DuckDB · Click any cell to pre-fill an adjustment rule
          </span>
        </div>
        <span className="chip">{rowData.length} cohorts shown</span>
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
    </div>
  );
}
