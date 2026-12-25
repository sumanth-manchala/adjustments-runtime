import { useEffect, useRef } from "react";
import type { Table } from "apache-arrow";
import * as echarts from "echarts";
import { formatMetric, formatPeriodLabel, isDeltaFavorable } from "../api/client";
import type { AttributionStep, ColumnMeta } from "../api/types";

interface ChartsPanelProps {
  timeSeriesTable: Table | null;
  timeAxisName: string;
  metricMeta: ColumnMeta | undefined;
  attributionSteps: AttributionStep[];
}

export function ChartsPanel({
  timeSeriesTable,
  timeAxisName,
  metricMeta,
  attributionSteps,
}: ChartsPanelProps) {
  const comboRef = useRef<HTMLDivElement | null>(null);
  const waterfallRef = useRef<HTMLDivElement | null>(null);
  const comboChart = useRef<echarts.ECharts | null>(null);
  const wfChart = useRef<echarts.ECharts | null>(null);
  const stepsRef = useRef<AttributionStep[]>(attributionSteps);
  stepsRef.current = attributionSteps;

  useEffect(() => {
    if (!comboRef.current || !waterfallRef.current) return;
    comboChart.current = echarts.init(comboRef.current);
    wfChart.current = echarts.init(waterfallRef.current);

    // Show full rich tooltip when hovering directly on a truncated X-axis tick label
    const wf = wfChart.current;
    wf.on("mouseover", (params: { componentType?: string; value?: unknown }) => {
      if (params.componentType !== "xAxis" || typeof params.value !== "string") return;
      const idx = stepsRef.current.findIndex((s) => s.label === params.value);
      if (idx >= 0) {
        wf.dispatchAction({ type: "showTip", seriesIndex: 1, dataIndex: idx });
      }
    });
    wf.on("mouseout", (params: { componentType?: string }) => {
      if (params.componentType === "xAxis") {
        wf.dispatchAction({ type: "hideTip" });
      }
    });

    const onResize = () => {
      comboChart.current?.resize();
      wfChart.current?.resize();
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      comboChart.current?.dispose();
      wfChart.current?.dispose();
    };
  }, []);

  useEffect(() => {
    const chart = comboChart.current;
    if (!chart || !timeSeriesTable || !metricMeta) return;

    const tVec = timeSeriesTable.getChild(timeAxisName);
    const baseVec = timeSeriesTable.getChild(`${metricMeta.name}_base`);
    const adjVec = timeSeriesTable.getChild(`${metricMeta.name}_adj`);
    const deltaVec = timeSeriesTable.getChild(`${metricMeta.name}_delta`);
    if (!tVec || !baseVec || !adjVec || !deltaVec) return;

    const labels: string[] = [];
    const baseArr: number[] = [];
    const adjArr: number[] = [];
    const deltaArr: number[] = [];
    const mult = metricMeta.unit === "pct" ? 100 : 1;

    for (let i = 0; i < timeSeriesTable.numRows; i++) {
      const p = tVec.get(i);
      labels.push(formatPeriodLabel(typeof p === "number" ? p : String(p), timeAxisName));
      baseArr.push(Number(baseVec.get(i) ?? 0) * mult);
      adjArr.push(Number(adjVec.get(i) ?? 0) * mult);
      deltaArr.push(Number(deltaVec.get(i) ?? 0) * mult);
    }

    const unitSuffix = metricMeta.unit === "pct" ? "%" : metricMeta.unit === "usd" ? "M" : "";

    chart.setOption(
      {
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          confine: true,
          backgroundColor: "#0f172a",
          borderColor: "#334155",
          textStyle: { color: "#e2e8f0", fontSize: 12 },
        },
        legend: {
          data: ["Base", "Adjusted", "Delta"],
          textStyle: { color: "#94a3b8", fontSize: 11 },
          top: 0,
          left: "center",
        },
        grid: { left: 52, right: 48, top: 42, bottom: 24 },
        xAxis: {
          type: "category",
          data: labels,
          axisLabel: { color: "#94a3b8", fontSize: 11 },
          axisLine: { lineStyle: { color: "#334155" } },
        },
        yAxis: [
          {
            type: "value",
            name: unitSuffix ? `${metricMeta.unit === "usd" ? "$ " : ""}${unitSuffix}` : "",
            nameTextStyle: { color: "#64748b", fontSize: 10 },
            axisLabel: { color: "#94a3b8", fontSize: 10 },
            splitLine: { lineStyle: { color: "#1e293b" } },
          },
          {
            type: "value",
            name: "Delta",
            nameTextStyle: { color: "#f59e0b", fontSize: 10 },
            axisLabel: { color: "#f59e0b", fontSize: 10 },
            splitLine: { show: false },
          },
        ],
        series: [
          {
            name: "Base",
            type: "bar",
            data: baseArr,
            itemStyle: { color: "#475569", borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 20,
          },
          {
            name: "Adjusted",
            type: "bar",
            data: adjArr,
            itemStyle: { color: "#3b82f6", borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 20,
          },
          {
            name: "Delta",
            type: "line",
            yAxisIndex: 1,
            data: deltaArr,
            smooth: true,
            symbolSize: 5,
            lineStyle: { color: "#f59e0b", width: 2 },
            itemStyle: { color: "#f59e0b" },
          },
        ],
      },
      true,
    );
  }, [timeSeriesTable, timeAxisName, metricMeta]);

  useEffect(() => {
    const chart = wfChart.current;
    if (!chart || !metricMeta) return;

    const unit = metricMeta.unit;
    const baseTotal = attributionSteps[0]?.value ?? 0;
    const fullLabels: string[] = [];
    const helper: number[] = [];
    const barVals: { value: number; itemStyle: { color: string } }[] = [];

    let running = 0;
    for (const s of attributionSteps) {
      fullLabels.push(s.label);
      if (s.type === "base") {
        helper.push(0);
        barVals.push({ value: s.value, itemStyle: { color: "#64748b" } });
        running = s.value;
      } else if (s.type === "total") {
        helper.push(0);
        barVals.push({ value: s.value, itemStyle: { color: "#3b82f6" } });
      } else {
        const good = isDeltaFavorable(s.delta, metricMeta.polarity);
        const barColor = good ? "#10b981" : "#ef4444";
        if (s.delta >= 0) {
          helper.push(running);
          barVals.push({ value: s.delta, itemStyle: { color: barColor } });
        } else {
          helper.push(running + s.delta);
          barVals.push({ value: Math.abs(s.delta), itemStyle: { color: barColor } });
        }
        running = s.value;
      }
    }

    chart.setOption(
      {
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "shadow" },
          confine: true,
          backgroundColor: "#0f172a",
          borderColor: "#475569",
          borderWidth: 1,
          textStyle: { color: "#e2e8f0", fontSize: 12 },
          extraCssText: "max-width: 320px; white-space: normal; line-height: 1.45;",
          formatter: (params: unknown) => {
            const arr = params as { dataIndex: number }[];
            const idx = arr?.[1]?.dataIndex ?? arr?.[0]?.dataIndex ?? 0;
            const step = attributionSteps[idx];
            if (!step) return "";
            const pct = Math.abs(baseTotal) > 1e-12 ? (step.delta / Math.abs(baseTotal)) * 100 : 0;
            if (step.type === "delta") {
              const color = isDeltaFavorable(step.delta, metricMeta.polarity) ? "#34d399" : "#f87171";
              return [
                `<div style="font-weight:700;color:#f8fafc;margin-bottom:4px;">Layer #${idx}: ${step.label}</div>`,
                `<div>Cumulative Delta: <strong style="color:${color};">${formatMetric(step.delta, unit, true)}</strong> (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs base)</div>`,
                `<div>Running Total: <strong style="color:#f8fafc;">${formatMetric(step.value, unit)}</strong></div>`,
              ].join("");
            }
            if (step.type === "total") {
              return [
                `<div style="font-weight:700;color:#f8fafc;margin-bottom:4px;">${step.label}</div>`,
                `<div>Final Value: <strong style="color:#60a5fa;">${formatMetric(step.value, unit)}</strong></div>`,
                `<div>Total Net Delta: <strong>${formatMetric(step.delta, unit, true)}</strong> (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs base)</div>`,
              ].join("");
            }
            return [
              `<div style="font-weight:700;color:#f8fafc;margin-bottom:4px;">${step.label}</div>`,
              `<div>Unadjusted Value: <strong>${formatMetric(step.value, unit)}</strong></div>`,
            ].join("");
          },
        },
        grid: { left: 56, right: 16, top: 24, bottom: 34 },
        xAxis: {
          type: "category",
          data: fullLabels,
          triggerEvent: true,
          axisLabel: {
            color: "#94a3b8",
            fontSize: 10,
            interval: 0,
            width: 92,
            overflow: "truncate",
            ellipsis: "…",
            margin: 10,
          },
          axisLine: { lineStyle: { color: "#334155" } },
        },
        yAxis: {
          type: "value",
          axisLabel: {
            color: "#94a3b8",
            fontSize: 10,
            formatter: (v: number) => (unit === "pct" ? `${(v * 100).toFixed(1)}%` : unit === "usd" ? `$${v.toFixed(0)}M` : `${v}`),
          },
          splitLine: { lineStyle: { color: "#1e293b" } },
        },
        series: [
          {
            name: "BasePlaceholder",
            type: "bar",
            stack: "wf",
            silent: true,
            itemStyle: { color: "transparent" },
            data: helper,
          },
          {
            name: "Step",
            type: "bar",
            stack: "wf",
            barMaxWidth: 36,
            data: barVals,
            label: {
              show: true,
              position: "top",
              color: "#cbd5e1",
              fontSize: 10,
              formatter: (p: { dataIndex: number }) => {
                const s = attributionSteps[p.dataIndex];
                if (!s) return "";
                return s.type === "delta" ? formatMetric(s.delta, unit, true) : formatMetric(s.value, unit);
              },
            },
          },
        ],
      },
      true,
    );
  }, [attributionSteps, metricMeta]);

  const baseVal = attributionSteps[0]?.value ?? 0;
  const finalVal = attributionSteps[attributionSteps.length - 1]?.value ?? 0;
  const totalDelta = finalVal - baseVal;

  return (
    <div className="panel output-impact-panel">
      <div className="panel-header">
        <div>
          <span className="panel-title">Output Impact · {metricMeta?.label ?? "Output"}</span>
          <span className="panel-subtitle">Both charts update live from active input tweaks</span>
        </div>
        <span className={`chip mono ${Math.abs(totalDelta) < 1e-6 ? "" : isDeltaFavorable(totalDelta, metricMeta?.polarity) ? "chip-pos" : "chip-neg"}`}>
          {formatMetric(baseVal, metricMeta?.unit)} → {formatMetric(finalVal, metricMeta?.unit)} ({formatMetric(totalDelta, metricMeta?.unit, true)})
        </span>
      </div>

      <div className="subchart-section">
        <div className="subchart-header">
          <span>Trajectory by Period</span>
          <span className="subchart-hint">Base vs Adjusted bars · Delta line</span>
        </div>
        <div ref={comboRef} className="chart-canvas-sm" />
      </div>

      <div className="subchart-divider" />

      <div className="subchart-section">
        <div className="subchart-header">
          <span>SR 11-7 Attribution Waterfall</span>
          <span className="subchart-hint">Cumulative delta · Hover any bar or label for full details</span>
        </div>
        <div ref={waterfallRef} className="chart-canvas-sm" />
      </div>
    </div>
  );
}
