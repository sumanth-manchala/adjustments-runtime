import { useEffect, useRef } from "react";
import type { Table } from "apache-arrow";
import * as echarts from "echarts";
import { formatMetric, formatPeriodLabel } from "../api/client";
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

  useEffect(() => {
    if (!comboRef.current || !waterfallRef.current) return;
    comboChart.current = echarts.init(comboRef.current);
    wfChart.current = echarts.init(waterfallRef.current);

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

    chart.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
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
      grid: { left: 52, right: 48, top: 44, bottom: 24 },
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
    }, true);
  }, [timeSeriesTable, timeAxisName, metricMeta]);

  useEffect(() => {
    const chart = wfChart.current;
    if (!chart || !metricMeta) return;

    const unit = metricMeta.unit;
    const labels: string[] = [];
    const helper: number[] = [];
    const barVals: { value: number; itemStyle: { color: string } }[] = [];

    let running = 0;
    for (const s of attributionSteps) {
      labels.push(s.label.length > 15 ? s.label.slice(0, 14) + "…" : s.label);
      if (s.type === "base") {
        helper.push(0);
        barVals.push({ value: s.value, itemStyle: { color: "#64748b" } });
        running = s.value;
      } else if (s.type === "total") {
        helper.push(0);
        barVals.push({ value: s.value, itemStyle: { color: "#3b82f6" } });
      } else {
        if (s.delta >= 0) {
          helper.push(running);
          barVals.push({ value: s.delta, itemStyle: { color: "#ef4444" } });
        } else {
          helper.push(running + s.delta);
          barVals.push({ value: Math.abs(s.delta), itemStyle: { color: "#10b981" } });
        }
        running = s.value;
      }
    }

    chart.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: "#0f172a",
        borderColor: "#334155",
        textStyle: { color: "#e2e8f0", fontSize: 12 },
        formatter: (params: unknown) => {
          const arr = params as { dataIndex: number }[];
          const idx = arr?.[1]?.dataIndex ?? arr?.[0]?.dataIndex ?? 0;
          const step = attributionSteps[idx];
          if (!step) return "";
          if (step.type === "delta") {
            return `<b>${step.label}</b><br/>Layer Delta: ${formatMetric(step.delta, unit, true)}<br/>Running Total: ${formatMetric(step.value, unit)}`;
          }
          return `<b>${step.label}</b><br/>Value: ${formatMetric(step.value, unit)}`;
        },
      },
      grid: { left: 56, right: 16, top: 22, bottom: 32 },
      xAxis: {
        type: "category",
        data: labels,
        axisLabel: { color: "#94a3b8", fontSize: 10, interval: 0, rotate: labels.length > 4 ? 14 : 0 },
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
          barMaxWidth: 34,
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
    }, true);
  }, [attributionSteps, metricMeta]);

  return (
    <div className="charts-stack">
      <div className="panel chart-panel-sm">
        <div className="panel-header">
          <div>
            <span className="panel-title">Output Trajectory</span>
            <span className="panel-subtitle">{metricMeta?.label ?? ""}</span>
          </div>
        </div>
        <div ref={comboRef} className="chart-canvas-sm" />
      </div>

      <div className="panel chart-panel-sm">
        <div className="panel-header">
          <div>
            <span className="panel-title">SR 11-7 Attribution Waterfall</span>
            <span className="panel-subtitle">Cumulative delta</span>
          </div>
        </div>
        <div ref={waterfallRef} className="chart-canvas-sm" />
      </div>
    </div>
  );
}
