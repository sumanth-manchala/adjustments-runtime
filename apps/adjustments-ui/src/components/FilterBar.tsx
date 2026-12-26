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
  const regularDims = manifest.dimensions;
  const editableInputs = manifest.input_metrics.filter((m) => m.editable);
  const outputMetrics = manifest.output_metrics;

  return (
    <section className="filterbar" aria-label="Slice filters and view controls">
      <div className="filterbar-row">
        <div className="filter-controls">
          {regularDims.map((dim) => {
            const vals = dimension_values[dim.name] ?? [];
            const selected = filters[dim.name]?.[0] !== undefined ? String(filters[dim.name][0]) : "__ALL__";
            return (
              <label className="inline-ctrl" key={dim.name}>
                <span className="ctrl-label">{dim.label}</span>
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
              </label>
            );
          })}
        </div>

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
      </div>

      <div className="filterbar-row filterbar-row-view">
        <div className="filter-controls">
          <label className="inline-ctrl">
            <span className="ctrl-label">Input</span>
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
          </label>

          <label className="inline-ctrl">
            <span className="ctrl-label">Output</span>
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
          </label>

          {manifest.time_axes.length > 1 && (
            <label className="inline-ctrl">
              <span className="ctrl-label">X-axis</span>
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
            </label>
          )}

          <label className="inline-ctrl">
            <span className="ctrl-label">Rows</span>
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
          </label>
        </div>
      </div>
    </section>
  );
}
