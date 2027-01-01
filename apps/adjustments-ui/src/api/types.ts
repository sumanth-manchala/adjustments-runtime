export type PersonaType = "risk" | "finance";

export interface SnapshotInfo {
  snapshot_id: string;
  timestamp_ms: number;
  operation: string;
  row_count: number;
}

export interface ModelInfo {
  model_id: string;
  display_name: string;
  description: string;
  iceberg_table: string;
  primary_metric: string;
  version: string;
  default_persona: PersonaType;
  snapshots: SnapshotInfo[];
}

export interface ColumnMeta {
  name: string;
  dtype: string;
  role: "scenario_axis" | "dimension" | "time_axis" | "input_metric" | "output_metric" | "internal";
  label: string;
  editable: boolean;
  unit: "usd" | "pct" | "bps" | "count" | "ratio" | null;
  agg: "sum" | "weighted_avg" | null;
  weight_col: string | null;
  hierarchy: string | null;
  primary?: boolean;
  polarity?: "higher_is_worse" | "higher_is_better";
  min_val?: number | null;
  max_val?: number | null;
  statement_group?: string | null;
  statement_order?: number | null;
  overlay_input?: string | null;
  editable_by?: PersonaType[];
  visible_to?: PersonaType[];
}

export function isEditableByPersona(col: ColumnMeta | undefined, persona: PersonaType): boolean {
  if (!col || !col.editable) return false;
  if (!col.editable_by) return true;
  return col.editable_by.includes(persona);
}

export function isVisibleToPersona(col: ColumnMeta | undefined, persona: PersonaType): boolean {
  if (!col) return false;
  if (!col.visible_to) return true;
  return col.visible_to.includes(persona);
}

export interface SchemaManifest {
  scenario_axis: ColumnMeta | null;
  dimensions: ColumnMeta[];
  time_axis: ColumnMeta | null;
  time_axes: ColumnMeta[];
  input_metrics: ColumnMeta[];
  output_metrics: ColumnMeta[];
  columns: Record<string, ColumnMeta>;
}

export interface SessionResponse {
  session_id: string;
  model_id: string;
  snapshot_id: string;
  persona: PersonaType;
  status: "STARTING" | "LOADING_DATA" | "READY" | "FAILED";
  status_detail: string;
  row_count: number;
  error?: string | null;
}

export interface SchemaResponse {
  session_id: string;
  model_id: string;
  snapshot_id: string;
  primary_metric: string;
  manifest: SchemaManifest;
  dimension_values: Record<string, (string | number)[]>;
}

export type OperationType = "multiply" | "add" | "override";
export type AllocationType = "direct" | "pro_rata" | "equal" | "weight_col";

export interface AdjustmentRule {
  id: string;
  name: string;
  enabled: boolean;
  filters: Record<string, (string | number)[]>;
  locked_scopes?: Record<string, (string | number)[]>[];
  target_metric: string;
  operation: OperationType;
  value: number;
  allocation: AllocationType;
  weight_col?: string | null;
  rationale: string;
}

export interface CompareSeries {
  id: string;
  kind: "draft" | "commit";
  label: string;
  color: string;
  periods: (string | number)[];
  values: number[];
  total: number;
}

export interface EvaluateResponse {
  session_id: string;
  stack_hash: string;
  elapsed_ms: number;
  cache_hit: boolean;
  row_count: number;
}

export interface AttributionStep {
  label: string;
  rule_id: string | null;
  type: "base" | "delta" | "total";
  value: number;
  delta: number;
}

export interface AttributionResponse {
  session_id: string;
  target_metric: string;
  steps: AttributionStep[];
}

export interface DraftResponse {
  id: string;
  session_id: string;
  model_id: string;
  snapshot_id: string;
  persona: PersonaType;
  name: string;
  notes: string;
  updated_by: string;
  stack_hash: string;
  rules: AdjustmentRule[];
  summary: {
    target_metric: string;
    base_value: number;
    final_value: number;
    total_delta: number;
    rule_count: number;
  };
  governance_metadata?: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface CommitResponse {
  id: string;
  session_id: string;
  model_id: string;
  snapshot_id: string;
  persona: PersonaType;
  name: string;
  rationale: string;
  created_by: string;
  stack_hash: string;
  rules: AdjustmentRule[];
  summary: {
    target_metric: string;
    base_value: number;
    final_value: number;
    total_delta: number;
    rule_count: number;
  };
  governance_metadata?: Record<string, string>;
  created_at: string;
}
