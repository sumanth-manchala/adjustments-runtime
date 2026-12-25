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
  theme: "light" | "dark";
}

function readPalette(theme: "light" | "dark") {
  return theme === "dark"
    ? {
        grid: "rgba(255,255,255,0.06)",
        axis: "rgba(255,255,255,0.12)",
        label: "#9aa3b0",
        labelStrong: "#eceef2",
        baseBar: "#323844",
        adjBar: "#4fd1c5",
        delta: "#fbbf24",
        good: "#4ade80",
        bad: "#f87171",
        tipBg: "#1e222a",
        tipBorder: "rgba(255,255,255,0.14)",
        tipText: "#eceef2",
      }
    : {
        grid: "#eceae7",
        axis: "#d8d5d0",
        label: "#62707a",
        labelStrong: "#1c242b",
        baseBar: "#d3d7db",
        adjBar: "#2c7a70",
        delta: "#b45309",
        good: "#15803d",
        bad: "#c53030",
        tipBg: "#1c242b",
        tipBorder: "#33404a",
        tipText: "#f3f5f7",
      };
}

export function ChartsPanel({
  timeSeriesTable,
  timeAxisName,
  metricMeta,
  attributionSteps,
  theme,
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
    const pal = readPalette(theme);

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
          backgroundColor: pal.tipBg,
          borderColor: pal.tipBorder,
          textStyle: { color: pal.tipText, fontSize: 12 },
        },
        legend: {
          data: ["Base", "Adjusted", "Delta"],
          textStyle: { color: pal.label, fontSize: 11 },
          top: 0,
          left: "center",
        },
        grid: { left: 50, right: 44, top: 38, bottom: 24 },
        xAxis: {
          type: "category",
          data: labels,
          axisLabel: { color: pal.label, fontSize: 11 },
          axisLine: { lineStyle: { color: pal.axis } },
        },
        yAxis: [
          {
            type: "value",
            name: unitSuffix ? `${metricMeta.unit === "usd" ? "$ " : ""}${unitSuffix}` : "",
            nameTextStyle: { color: pal.label, fontSize: 10 },
            axisLabel: { color: pal.label, fontSize: 10 },
            splitLine: { lineStyle: { color: pal.grid } },
          },
          {
            type: "value",
            name: "Delta",
            nameTextStyle: { color: pal.delta, fontSize: 10 },
            axisLabel: { color: pal.delta, fontSize: 10 },
            splitLine: { show: false },
          },
        ],
        series: [
          {
            name: "Base",
            type: "bar",
            data: baseArr,
            itemStyle: { color: pal.baseBar, borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 18,
          },
          {
            name: "Adjusted",
            type: "bar",
            data: adjArr,
            itemStyle: { color: pal.adjBar, borderRadius: [3, 3, 0, 0] },
            barMaxWidth: 18,
          },
          {
            name: "Delta",
            type: "line",
            yAxisIndex: 1,
            data: deltaArr,
            smooth: true,
            symbolSize: 5,
            lineStyle: { color: pal.delta, width: 1.8 },
            itemStyle: { color: pal.delta },
          },
        ],
      },
      true,
    );
  }, [timeSeriesTable, timeAxisName, metricMeta, theme]);

  useEffect(() => {
    const chart = wfChart.current;
    if (!chart || !metricMeta) return;
    const pal = readPalette(theme);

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
        barVals.push({ value: s.value, itemStyle: { color: pal.baseBar } });
        running = s.value;
      } else if (s.type === "total") {
        helper.push(0);
        barVals.push({ value: s.value, itemStyle: { color: pal.adjBar } });
      } else {
        const barColor = isDeltaFavorable(s.delta, metricMeta.polarity) ? pal.good : pal.bad;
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
          backgroundColor: pal.tipBg,
          borderColor: pal.tipBorder,
          borderWidth: 1,
          textStyle: { color: pal.tipText, fontSize: 12 },
          extraCssText: "max-width: 320px; white-space: normal; line-height: 1.45;",
          formatter: (params: unknown) => {
            const arr = params as { dataIndex: number }[];
            const idx = arr?.[1]?.dataIndex ?? arr?.[0]?.dataIndex ?? 0;
            const step = attributionSteps[idx];
            if (!step) return "";
            const pct = Math.abs(baseTotal) > 1e-12 ? (step.delta / Math.abs(baseTotal)) * 100 : 0;
            if (step.type === "delta") {
              const color = isDeltaFavorable(step.delta, metricMeta.polarity) ? "#4ade80" : "#f87171";
              return [
                `<div style="font-weight:600;margin-bottom:4px;">Layer #${idx}: ${step.label}</div>`,
                `<div>Cumulative delta: <strong style="color:${color};">${formatMetric(step.delta, unit, true)}</strong> (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs base)</div>`,
                `<div>Running total: <strong>${formatMetric(step.value, unit)}</strong></div>`,
              ].join("");
            }
            if (step.type === "total") {
              return [
                `<div style="font-weight:600;margin-bottom:4px;">${step.label}</div>`,
                `<div>Final value: <strong>${formatMetric(step.value, unit)}</strong></div>`,
                `<div>Total net delta: <strong>${formatMetric(step.delta, unit, true)}</strong> (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs base)</div>`,
              ].join("");
            }
            return [
              `<div style="font-weight:600;margin-bottom:4px;">${step.label}</div>`,
              `<div>Unadjusted value: <strong>${formatMetric(step.value, unit)}</strong></div>`,
            ].join("");
          },
        },
        grid: { left: 56, right: 16, top: 24, bottom: 32 },
        xAxis: {
          type: "category",
          data: fullLabels,
          triggerEvent: true,
          axisLabel: {
            color: pal.label,
            fontSize: 10,
            interval: 0,
            width: 88,
            overflow: "truncate",
            ellipsis: "…",
            margin: 10,
          },
          axisLine: { lineStyle: { color: pal.axis } },
        },
        yAxis: {
          type: "value",
          axisLabel: {
            color: pal.label,
            fontSize: 10,
            formatter: (v: number) => (unit === "pct" ? `${(v * 100).toFixed(1)}%` : unit === "usd" ? `$${v.toFixed(0)}M` : `${v}`),
          },
          splitLine: { lineStyle: { color: pal.grid } },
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
              color: pal.labelStrong,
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
  }, [attributionSteps, metricMeta, theme]);

  const baseVal = attributionSteps[0]?.value ?? 0;
  const finalVal = attributionSteps[attributionSteps.length - 1]?.value ?? 0;
  const totalDelta = finalVal - baseVal;

  return (
    <section className="studio-pane output-impact-panel">
      <div className="section-head">
        <div>
          <div className="section-title">Output impact · {metricMeta?.label ?? "Output"}</div>
          <div className="section-sub">Both charts update live from active input tweaks</div>
        </div>
        <span className={`chip num ${Math.abs(totalDelta) < 1e-6 ? "" : isDeltaFavorable(totalDelta, metricMeta?.polarity) ? "chip-pos" : "chip-neg"}`}>
          {formatMetric(totalDelta, metricMeta?.unit, true)}
        </span>
      </div>

      <div className="subchart-section">
        <div className="subchart-header">
          <span>Trajectory by period</span>
          <span className="subchart-hint">Base vs adjusted · Delta line</span>
        </div>
        <div ref={comboRef} className="chart-canvas-sm" />
      </div>

      <div className="subchart-divider" />

      <div className="subchart-section">
        <div className="subchart-header">
          <span>SR 11-7 attribution waterfall</span>
          <span className="subchart-hint">Cumulative delta · Hover for full label</span>
        </div>
        <div ref={waterfallRef} className="chart-canvas-sm" />
      </div>
    </section>
  );
}
