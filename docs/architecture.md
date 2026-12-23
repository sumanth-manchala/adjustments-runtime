# Architecture & Phase 2 OpenShift Blueprint

This document covers the internal contracts of `adjustments-runtime` and how Phase 1 evolves into a multi-tenant OpenShift (OCP) deployment without changing the UI, REST/Arrow API, metadata DB schema, or model team SDK.

---

## 1. Arrow Schema Metadata Contract

Every `AdjustmentModel.describe()` returns a `pyarrow.Schema` whose fields carry UTF-8 metadata tags written via `adjust_sdk.tag_field(...)`:

| Metadata Key | Values | Purpose |
| :--- | :--- | :--- |
| `role` | `dimension` · `time_axis` · `input_metric` · `output_metric` · `internal` | Drives UI filter bars, group-by selectors, editable rule dropdowns, and internal helper columns excluded from user pivoting. |
| `label` | Display string | Human-readable label shown in grid headers, charts, and dropdowns. |
| `editable` | `"true"` · `"false"` | Controls whether `AdjustmentRule`s may target the column. |
| `unit` | `usd` · `pct` · `bps` · `count` · `ratio` | Formatting rule in AG Grid cells and Apache ECharts tooltips/axes. |
| `agg` | `sum` · `weighted_avg` | Aggregation formula emitted by DuckDB during dynamic roll-ups. |
| `weight_col` | Column name | Numerator weighting column used when `agg == "weighted_avg"` (`SUM(metric * weight_col) / NULLIF(SUM(weight_col), 0)`) and fallback weight for `pro_rata` allocation. |
| `hierarchy` | Dotted path (e.g. `portfolio.product`) | Optional hierarchy hint for future drill-down navigation. |

`extract_schema_manifest()` decodes PyArrow's `bytes` metadata safely into a typed Pydantic `SchemaManifest`, returned alongside distinct `dimension_values` by `GET /api/sessions/{id}/schema`.

---

## 2. Adjustment Rule Stack & SR 11-7 Attribution

Adjustments are represented as an **immutable, ordered list** of `AdjustmentRule` objects rather than duplicated datasets:

```json
{
  "id": "r2",
  "name": "Mortgage Q4 NCO Overlay +$25M",
  "enabled": true,
  "filters": { "scenario": ["Severely Adverse"], "product": ["Mortgage"], "quarter": [4] },
  "target_metric": "nco_overlay",
  "operation": "add",
  "value": 25.0,
  "allocation": "pro_rata",
  "rationale": "Management overlay for regional collateral softening"
}
```

### Execution Semantics
1. **Ordered layering:** Enabled rules execute strictly in list order (so `+100 bps` then `× 1.10` is deterministic and distinguishable from `× 1.10` then `+100 bps`).
2. **Operations:**
   - `multiply`: multiplies matching cohort cells by `value`.
   - `override`: replaces matching cohort cells with `value`.
   - `add`:
     - `allocation = "direct"`: adds `value` to each matching cohort row.
     - `allocation = "pro_rata"`: allocates total `value` proportionally across matching rows using `abs(target_metric)` when non-zero, falling back to `weight_col` (e.g., base expected loss weight), and finally uniform distribution (`value / count`). This guarantees `SUM(delta) == value`.
3. **Deterministic caching:** `canonical_rules_hash(rules)` hashes only enabled rules in order into a 16-char SHA-256 `stack_hash`. `InMemorySidecarEngine` caches evaluated Arrow tables in a bounded LRU (`OrderedDict`) keyed by `stack_hash` while keeping the baseline output pinned.
4. **Waterfall attribution:** `compute_attribution()` evaluates each enabled rule prefix `rules[:1]`, `rules[:2]`, …, `rules[:n]` (reusing LRU hits) and emits incremental step deltas so `base + sum(deltas) == final`.
5. **Pinning to Iceberg snapshots:** Every session and committed `AdjustmentSetRecord` references an exact Iceberg `snapshot_id` so historical runs stay reproducible even after new forecasts are appended to the same table.

---

## 3. DuckDB Zero-Copy Pivot & Binary Arrow IPC

`POST /api/sessions/{id}/query` separates **exploration** (pivoting/filtering/re-charting) from **re-evaluation** (running the model):

- Every column in `group_by`, `filters`, and `metrics` is validated against `SchemaManifest.columns` before constructing SQL (rejecting unknown identifiers with HTTP `400`).
- Filter values are passed as bound query parameters.
- Base and adjusted Arrow tables are registered directly with DuckDB (`con.register(...)`), aggregated in parallel CTEs, joined on `group_by`, and cast explicitly to `DOUBLE` / `INTEGER` so `apache-arrow` JS yields plain numeric arrays without `BigInt` / `Decimal` conversion issues.
- Results stream back over standard HTTP with `Content-Type: application/vnd.apache.arrow.stream` and `X-Arrow-Row-Count`.

For cubes below ~15–20 MB, the UI can optionally pivot locally in DuckDB-WASM; for larger cubes, DuckDB inside the worker sidecar always streams only the aggregated slice.

---

## 4. Phase 2 OpenShift (OCP) Blueprint

Phase 1 isolates worker lifecycle behind the `WorkerBackend` protocol (`services/adjustments-runtime/app/worker/protocol.py`):

- `ensure_worker(model_id, snapshot_id)`
- `get_status(model_id, snapshot_id)`
- `get_schema_info(model_id, snapshot_id)`
- `evaluate(model_id, snapshot_id, rules, params)`
- `query_pivot(model_id, snapshot_id, stack_hash, group_by, filters, metrics)`
- `compute_attribution(model_id, snapshot_id, rules, target_metric, filters)`

In Phase 2, swap `InProcessWorkerBackend` with `OcpPodWorkerBackend`:

```text
                       ┌─────────────────────────────────────────┐
                       │           Browser UI (React)            │
                       │  (Never talks to Worker Pods directly)  │
                       └────────────────────┬────────────────────┘
                                            │ HTTPS / Polling / Arrow IPC
                                            ▼
┌────────────────────────────────────────────────────────────────────────────┐
│            Generic Adjustments Runtime (2-3 Stateless Replicas)            │
│  • AuthN / RBAC / Session & SR 11-7 Audit DB (PostgreSQL)                  │
│  • Single-flight pod lifecycle manager (Postgres advisory lock + K8s API)  │
│  • Routes directly to Worker Pod IPs via Informer cache (no Service churn) │
└─────────────────────┬─────────────────────────────────┬────────────────────┘
                      │ mTLS / NetworkPolicy            │
        ┌─────────────▼──────────────────┐  ┌───────────▼────────────────────┐
        │ Worker Pod (model_a, snap_1)   │  │ Worker Pod (model_b, snap_9)   │
        │ ┌────────────┐  ┌────────────┐ │  │ ┌────────────┐  ┌────────────┐ │
        │ │  Sidecar   │◄►│   Model    │ │  │ │  Sidecar   │◄►│   Model    │ │
        │ │ (DuckDB +  │UDS│ Container │ │  │ │ (DuckDB +  │UDS│ Container │ │
        │ │  Arrow LRU)│  │ (Team Img) │ │  │ │  Arrow LRU)│  │ (Team Img) │ │
        │ └─────┬──────┘  └─────┬──────┘ │  │ └─────┬──────┘  └─────┬──────┘ │
        │       └── /mnt/shm ───┘        │  │       └── /mnt/shm ───┘        │
        └────────────────────────────────┘  └────────────────────────────────┘
```

### Key OCP Production Considerations
1. **Shared warm pods per `(model_id, image_digest, snapshot_id)`:** Keep the model entrypoint stateless so 10–20 concurrent modelers share one warm pod while keeping their own rule stacks in the control plane.
2. **Sidecar ↔ Model IPC over Unix Domain Socket (UDS) + Arrow IPC:** Pass memory-mapped Arrow IPC buffers through a shared `emptyDir: { medium: Memory }` volume (`/mnt/shm`) rather than gRPC/Arrow Flight inside team images to avoid `grpcio`/`protobuf` version conflicts with pinned PySpark/ML dependencies.
3. **Crash & network isolation:** Apply an OCP `NetworkPolicy` allowing ingress to Worker Pods *only* from `app=adjustments-runtime` and denying outbound egress from the Model Container; if a model OOMs on an extreme input, the Sidecar stays up and preserves the pre-loaded base cube.
4. **`restricted-v2` SCC compliance:** Both Sidecar and Model SDK must run under arbitrary non-root UIDs (GID `0`) and write sockets/buffers solely inside the mounted `emptyDir` with group-writable permissions (`0770`).
5. **Cold-start mitigation:** Run an image pre-pull `DaemonSet` on the interactive adjustment node pool for active CCAR cycle images, and reap idle worker pods after a configurable TTL (transparently respawning and replaying saved `rules_json` if a user returns later).
6. **Long-running evaluations (> 30s):** Extend `POST /evaluate` to optionally return `202 Accepted` with a `job_id` polled using the same corporate-proxy-safe pattern as session startup.
