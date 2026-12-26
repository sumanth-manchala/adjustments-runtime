import { useEffect, useRef } from "react";
import type { Table } from "apache-arrow";
import * as echarts from "echarts";
import { formatMetric, formatPeriodLabel, isDeltaFavorable } from "../api/client";
import type { AttributionStep, ColumnMeta, CompareSeries } from "../api/types";

interface ChartsPanelProps {
  timeSeriesTable: Table | null;
  timeAxisName: string;
  metricMeta: ColumnMeta | undefined;
  attributionSteps: AttributionStep[];
  theme: "light" | "dark";
  compareSeries?: CompareSeries[];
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

const EMPTY_COMPARE: CompareSeries[] = [];

export function ChartsPanel({
  timeSeriesTable,
  timeAxisName,
  metricMeta,
  attributionSteps,
  theme,
  compareSeries = EMPTY_COMPARE,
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
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => onResize());
      ro.observe(comboRef.current);
      ro.observe(waterfallRef.current);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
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

    const periodKeys: string[] = [];
    const labels: string[] = [];
    const baseArr: number[] = [];
    const adjArr: number[] = [];
    const deltaArr: number[] = [];
    const mult = metricMeta.unit === "pct" ? 100 : 1;

    for (let i = 0; i < timeSeriesTable.numRows; i++) {
      const p = tVec.get(i);
      const rawP = typeof p === "number" ? p : String(p);
      periodKeys.push(String(rawP));
      labels.push(formatPeriodLabel(rawP, timeAxisName));
      baseArr.push(Number(baseVec.get(i) ?? 0) * mult);
      adjArr.push(Number(adjVec.get(i) ?? 0) * mult);
      deltaArr.push(Number(deltaVec.get(i) ?? 0) * mult);
    }

    const usedNames = new Set<string>(["Base", "Adjusted", "Delta"]);
    const compareLegendNames: string[] = [];
    const compareEchartsSeries = compareSeries.map((item, idx) => {
      let seriesName = item.label;
      if (usedNames.has(seriesName)) {
        const withKind = `${item.label} (${item.kind})`;
        seriesName = usedNames.has(withKind) ? `${item.label} #${idx + 1}` : withKind;
      }
      usedNames.add(seriesName);
      compareLegendNames.push(seriesName);

      const valByKey = new Map<string, number>();
      for (let j = 0; j < item.periods.length; j++) {
        const pk = String(item.periods[j]);
        const v = item.values[j];
        if (v !== undefined && Number.isFinite(Number(v))) {
          valByKey.set(pk, Number(v) * mult);
        }
      }

      const alignedData = periodKeys.map((pk, pIdx) => {
        if (valByKey.has(pk)) return valByKey.get(pk)!;
        const lbl = labels[pIdx];
        if (valByKey.has(lbl)) return valByKey.get(lbl)!;
        return null;
      });

      return {
        name: seriesName,
        type: "line" as const,
        yAxisIndex: 0,
        data: alignedData,
        smooth: true,
        lineStyle: { color: item.color, width: 2, type: "dashed" as const },
        itemStyle: { color: item.color },
        symbol: "circle",
        symbolSize: 5,
      };
    });

    const unitSuffix = metricMeta.unit === "pct" ? "%" : metricMeta.unit === "usd" ? "M" : "";
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    chart.setOption(
      {
        aria: { enabled: true },
        animation: !reducedMotion,
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          confine: true,
          backgroundColor: pal.tipBg,
          borderColor: pal.tipBorder,
          textStyle: { color: pal.tipText, fontSize: 12 },
        },
        legend: {
          type: compareSeries.length > 0 ? "scroll" : "plain",
          data: ["Base", "Adjusted", "Delta", ...compareLegendNames],
          textStyle: { color: pal.label, fontSize: 10.5 },
          pageTextStyle: { color: pal.label, fontSize: 10 },
          pageIconColor: pal.label,
          pageIconInactiveColor: pal.axis,
          itemWidth: 14,
          itemHeight: 8,
          itemGap: 10,
          top: 0,
          left: "center",
        },
        grid: { left: 46, right: 40, top: 38, bottom: 22 },
        xAxis: {
          type: "category",
          data: labels,
          axisLabel: { color: pal.label, fontSize: 10.5 },
          axisLine: { lineStyle: { color: pal.axis } },
        },
        yAxis: [
          {
            type: "value",
            name: unitSuffix ? `${metricMeta.unit === "usd" ? "$" : ""}${unitSuffix}` : "",
            nameGap: 8,
            nameTextStyle: { color: pal.label, fontSize: 10, align: "right" },
            axisLabel: { color: pal.label, fontSize: 10 },
            splitLine: { lineStyle: { color: pal.grid } },
          },
          {
            type: "value",
            name: "Δ",
            nameGap: 8,
            nameTextStyle: { color: pal.delta, fontSize: 10, align: "left" },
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
          ...compareEchartsSeries,
        ],
      },
      true,
    );
  }, [timeSeriesTable, timeAxisName, metricMeta, theme, compareSeries]);

  useEffect(() => {
    comboChart.current?.resize();
    wfChart.current?.resize();
  }, [compareSeries.length]);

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

    const denseWf = attributionSteps.length > 5;
    const veryDenseWf = attributionSteps.length > 6;
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    chart.setOption(
      {
        aria: { enabled: true },
        animation: !reducedMotion,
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
            width: denseWf ? 46 : 88,
            overflow: "truncate",
            ellipsis: "…",
            margin: 10,
            formatter: (val: string, idx: number) => {
              if (!denseWf) return val;
              const step = attributionSteps[idx];
              if (!step) return val;
              if (step.type === "base") return "Base";
              if (step.type === "total") return "Final";
              return `#${idx}`;
            },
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
                if (veryDenseWf && s.type === "delta") return "";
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

      {compareSeries.length > 0 && (
        <div className="compare-strip" aria-label="Compared scenarios summary">
          {compareSeries.map((item) => {
            const variance = item.total - finalVal;
            const varClass =
              Math.abs(variance) < 1e-6
                ? ""
                : isDeltaFavorable(variance, metricMeta?.polarity)
                  ? "pos"
                  : "neg";
            return (
              <div
                key={item.id}
                className="compare-strip-item"
                title={`${item.kind === "commit" ? "Commit" : "Draft"} · ${item.label}`}
              >
                <span className="compare-dot" style={{ backgroundColor: item.color }} />
                <span className="compare-label">{item.label}</span>
                <span className="compare-total num">{formatMetric(item.total, metricMeta?.unit)}</span>
                <span className={`compare-var num ${varClass}`}>
                  {formatMetric(variance, metricMeta?.unit, true)} vs active
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="subchart-section">
        <div className="subchart-header">
          <span>Trajectory by period</span>
          <span className="subchart-hint">
            {compareSeries.length > 0
              ? `Base vs adjusted · ${compareSeries.length} compared`
              : "Base vs adjusted · Delta line"}
          </span>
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
