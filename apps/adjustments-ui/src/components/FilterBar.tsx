import type { SchemaResponse } from "../api/types";

interface FilterBarProps {
  schema: SchemaResponse;
  filters: Record<string, (string | number)[]>;
  onFilterChange: (dim: string, value: string) => void;
  activeTimeAxis: string;
  onTimeAxisChange: (axis: string) => void;
  activeInputMetric: string;
  onInputMetricChange: (metric: string) => void;
  groupByDim: string;
  onGroupByChange: (dim: string) => void;
  activeMetric: string;
  onMetricChange: (metric: string) => void;
  displayMode: "adj" | "base" | "delta";
  onDisplayModeChange: (mode: "adj" | "base" | "delta") => void;
}

export function FilterBar({
  schema,
  filters,
  onFilterChange,
  activeTimeAxis,
  onTimeAxisChange,
  activeInputMetric,
  onInputMetricChange,
  groupByDim,
  onGroupByChange,
  activeMetric,
  onMetricChange,
  displayMode,
  onDisplayModeChange,
}: FilterBarProps) {
  const { manifest, dimension_values } = schema;
  const scenarioAxis = manifest.scenario_axis;
  const regularDims = manifest.dimensions;
  const editableInputs = manifest.input_metrics.filter((m) => m.editable);
  const outputMetrics = manifest.output_metrics;

  return (
    <section className="filterbar">
      {scenarioAxis && (
        <div className="scenario-pills" role="group" aria-label={scenarioAxis.label}>
          {(dimension_values[scenarioAxis.name] ?? []).map((val) => {
            const active = (filters[scenarioAxis.name] ?? []).includes(val);
            return (
              <button
                key={String(val)}
                className={`pill-btn ${active ? "active" : ""}`}
                onClick={() => onFilterChange(scenarioAxis.name, String(val))}
              >
                {String(val)}
              </button>
            );
          })}
        </div>
      )}

      <div className="filter-controls">
        {regularDims.map((dim) => {
          const vals = dimension_values[dim.name] ?? [];
          const selected = filters[dim.name]?.[0] !== undefined ? String(filters[dim.name][0]) : "__ALL__";
          return (
            <div className="control-group" key={dim.name}>
              <label className="control-label">{dim.label}</label>
              <select
                className="select select-sm"
                value={selected}
                onChange={(e) => onFilterChange(dim.name, e.target.value)}
              >
                <option value="__ALL__">All</option>
                {vals.map((v) => (
                  <option key={String(v)} value={String(v)}>
                    {String(v)}
                  </option>
                ))}
              </select>
            </div>
          );
        })}

        <div className="divider-v" />

        {manifest.time_axes.length > 1 && (
          <div className="control-group">
            <label className="control-label">X-Axis (Time)</label>
            <select
              className="select select-sm"
              value={activeTimeAxis}
              onChange={(e) => onTimeAxisChange(e.target.value)}
            >
              {manifest.time_axes.map((ax) => (
                <option key={ax.name} value={ax.name}>
                  {ax.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="control-group">
          <label className="control-label">Input Curve</label>
          <select
            className="select select-sm"
            value={activeInputMetric}
            onChange={(e) => onInputMetricChange(e.target.value)}
          >
            {editableInputs.map((m) => (
              <option key={m.name} value={m.name}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div className="control-group">
          <label className="control-label">Output Metric</label>
          <select
            className="select select-sm"
            value={activeMetric}
            onChange={(e) => onMetricChange(e.target.value)}
          >
            {outputMetrics.map((m) => (
              <option key={m.name} value={m.name}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div className="control-group">
          <label className="control-label">Group Rows By</label>
          <select
            className="select select-sm"
            value={groupByDim}
            onChange={(e) => onGroupByChange(e.target.value)}
          >
            {regularDims.map((d) => (
              <option key={d.name} value={d.name}>
                {d.label}
              </option>
            ))}
          </select>
        </div>

        <div className="segmented">
          {(["adj", "base", "delta"] as const).map((mode) => (
            <button
              key={mode}
              className={`seg-btn ${displayMode === mode ? "active" : ""}`}
              onClick={() => onDisplayModeChange(mode)}
            >
              {mode === "adj" ? "Adjusted" : mode === "base" ? "Base" : "Delta"}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
