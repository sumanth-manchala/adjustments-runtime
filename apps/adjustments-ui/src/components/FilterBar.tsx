import type { ColumnMeta, SchemaResponse } from "../api/types";

interface FilterBarProps {
  schema: SchemaResponse;
  filters: Record<string, (string | number)[]>;
  onFilterChange: (dim: string, value: string) => void;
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
  groupByDim,
  onGroupByChange,
  activeMetric,
  onMetricChange,
  displayMode,
  onDisplayModeChange,
}: FilterBarProps) {
  const { manifest, dimension_values } = schema;
  const allMetrics: ColumnMeta[] = [...manifest.output_metrics, ...manifest.input_metrics];
  const scenarioDim = manifest.dimensions.find((d) => d.name === "scenario");
  const otherDims = manifest.dimensions.filter((d) => d.name !== "scenario");

  return (
    <section className="filterbar">
      {scenarioDim && (
        <div className="scenario-pills">
          {(dimension_values[scenarioDim.name] ?? []).map((val) => {
            const active = (filters[scenarioDim.name] ?? []).includes(val);
            return (
              <button
                key={String(val)}
                className={`pill-btn ${active ? "active" : ""}`}
                onClick={() => onFilterChange(scenarioDim.name, String(val))}
              >
                {String(val)}
              </button>
            );
          })}
        </div>
      )}

      <div className="filter-controls">
        {otherDims.map((dim) => {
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

        <div className="control-group">
          <label className="control-label">Group Rows By</label>
          <select
            className="select select-sm"
            value={groupByDim}
            onChange={(e) => onGroupByChange(e.target.value)}
          >
            {manifest.dimensions
              .filter((d) => d.name !== "scenario")
              .map((d) => (
                <option key={d.name} value={d.name}>
                  {d.label}
                </option>
              ))}
          </select>
        </div>

        <div className="control-group">
          <label className="control-label">Active Metric</label>
          <select
            className="select select-sm"
            value={activeMetric}
            onChange={(e) => onMetricChange(e.target.value)}
          >
            {allMetrics.map((m) => (
              <option key={m.name} value={m.name}>
                {m.label} {m.editable ? "(input)" : ""}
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
