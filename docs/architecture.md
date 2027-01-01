# Architecture & Phase 2 OpenShift Blueprint

This document covers the internal contracts of `adjustments-runtime`—including the **PyArrow schema roles**, **Cohort Cube & roll-up mechanics**, **Curve Studio UX design**, **SR 11-7 attribution**, and how Phase 1 evolves into a multi-tenant **OpenShift (OCP)** deployment without changing the UI, REST/Arrow API, metadata DB schema, or model team SDK.

For a side-by-side comparison against commercial platforms (SAS Risk Cirrus/Stratum, ActiveViam Atoti, Moody's ImpairmentStudio, QRM, OneSumX, OFSAA, Anaplan/Pigment), open-source alternatives, and our prioritized improvement roadmap, see [landscape-comparison.md](landscape-comparison.md).

---

## 1. Arrow Schema Metadata Contract & PyArrow Field Roles

Every `AdjustmentModel.describe()` returns a `pyarrow.Schema` whose fields carry UTF-8 metadata tags written via `adjust_sdk.tag_field(...)`:

| Metadata Key | Values | Purpose |
| :--- | :--- | :--- |
| `role` | `scenario_axis` · `dimension` · `time_axis` · `input_metric` · `output_metric` · `internal` | Drives scenario pills, filter bars, group-by selectors, X-axis switchers, editable curves/inputs, output charts, and internal helper columns excluded from user pivoting. |
| `primary` | `"true"` · `"false"` | Marks the default `time_axis` when a model defines multiple time axes (e.g., `quarter` over `projection_year`). |
| `polarity` | `"higher_is_worse"` · `"higher_is_better"` | Controls delta coloring across KPIs, unified Output Impact chip, waterfall bars, and AG Grid (`+NCO` is red; `+PPNR`/`+NII` is green). Defaults to `"higher_is_worse"`. |
| `label` | Display string | Human-readable label shown in grid headers, charts, and dropdowns. |
| `editable` | `"true"` · `"false"` | Controls whether `AdjustmentRule`s (and Curve Studio handles) may target the column. |
| `unit` | `usd` · `pct` · `bps` · `count` · `ratio` | Formatting rule in AG Grid cells and Apache ECharts tooltips/axes. |
| `agg` | `sum` · `weighted_avg` | Aggregation formula emitted by DuckDB during dynamic roll-ups. |
| `weight_col` | Column name | Weighting column used when `agg == "weighted_avg"` (`SUM(metric * weight_col) / NULLIF(SUM(weight_col), 0)`) and fallback weight for `pro_rata` / `weight_col` allocation. |
| `min_val` / `max_val` | Float | Economic guardrails enforced automatically in `apply_rules_to_dataframe()`, Curve Studio drag/paste clamping, and Precision Form warnings. |
| `statement_group` | String (e.g. `"Revenue"`, `"Expense"`, `"Summary"`) | Groups output metrics into stacked P&L / financial statement sections in `FinanceStatementGrid` (rows in `"Summary"` render bold with highlight tint). |
| `statement_order` | Integer | Explicit row ordering for output metrics inside the Finance P&L Statement view. |
| `overlay_input` | Editable `input_metric` name | Links a computed P&L output line (e.g. `non_interest_expense`) to its additive dollar overlay input (`opex_overlay`), enabling inline top-down Breakback edits directly in the statement grid. |
| `editable_by` | `list[Persona]` (`[Persona.RISK, Persona.FINANCE]`) | Controls which persona(s) can adjust an `input_metric` (and its linked Breakback row). Filtered in the UI and enforced with HTTP `403` on the backend (`evaluate`, `attribution`, `drafts`, `commit`, `export-pack`). Defaults to both personas. |
| `visible_to` | `list[Persona]` (`[Persona.RISK, Persona.FINANCE]`) | Controls which persona(s) see an `output_metric` in output pickers and statements (e.g., hiding low-level credit runoff diagnostics from Finance). Defaults to both personas. |
| `hierarchy` | Dotted path (e.g. `portfolio.product`) | Optional hierarchy hint for drill-down / `Sub Rows` navigation. |

All role, persona, unit, aggregation, and polarity values are defined as Python 3.11 **`StrEnum` types** (`FieldRole`, `Persona`, `UnitType`, `AggType`, `PolarityType`) in `adjust_sdk` for IDE autocomplete and static type checking while serializing cleanly to plain strings in PyArrow metadata and JSON. Each `AdjustmentModel` subclass may also set `default_persona: Persona = Persona.RISK` (`Persona.FINANCE` on `ppnr_9q`, `Persona.RISK` on `retail_credit_9q` and `cre_stress_9q`) to auto-select the default modeller persona in the Adjustment Workbench.

`extract_schema_manifest()` (`packages/adjust-sdk/adjust_sdk/schema.py`) decodes PyArrow's `bytes` metadata safely into a typed Pydantic `SchemaManifest`, returned alongside distinct `dimension_values` by `GET /api/sessions/{id}/schema`.

### PyArrow Table Roles Explained

Every column in a model's Arrow output table carries **exactly one `role`**:

| Role | Typical Arrow Type | Purpose & Runtime Behavior | UI Rendering | Examples (`retail_credit_9q` / `cre_stress_9q`) |
| :--- | :--- | :--- | :--- | :--- |
| `scenario_axis` | `pa.string()` | Mutually exclusive scenario axis (values must never be summed together). Distinct values extracted dynamically via DuckDB `SELECT DISTINCT`. | Renders as a schema-driven **Scenario** picker in `SessionSidebar` (scales to unlimited Fed supervisory + internal/BHC scenarios, with an **`● Edited`** hover-tooltip indicator when layers target that scenario). | `scenario` / `macro_scenario` |
| `dimension` | `pa.string()` | Categorical slicing & grouping axis. Distinct values are extracted dynamically via DuckDB `SELECT DISTINCT` from the pinned Iceberg snapshot. | Populates collapsible multi-select **Slices** accordions in `SessionSidebar`, **Rows** / **Sub Rows** selectors in AG Grid, and Precision Form slice selectors. | `product`, `fico_band`, `vintage`, `region` / `property_type`, `metro_tier`, `ltv_bucket` |
| `time_axis` | `pa.int32()` or `pa.string()` | Ordered forecast period axis. **Multiple `time_axis` columns are supported per model** (`manifest.time_axes`); set `primary=True` on the default. | Drives the **bottom (X) axis** on Curve Studio, Output Trajectory, matrix columns (`Q1`–`Q9` or `Y1`–`Y3`), and shows an `X-Axis (Time)` switcher when >1 exist. | `quarter` (primary) + `projection_year` (`Y1`–`Y3`) / `quarter` |
| `input_metric` | `pa.float64()` | Model assumption or overlay that feeds downstream equations. When `editable=True`, `apply_rules_to_dataframe()` allows rules to target it. | Populates **Input Curve** selector in Curve Studio and Editable Metric dropdown in Precision Form. Rolled up using `agg` (`weighted_avg` for rates, `sum` for `$` overlays). | `pd`, `lgd`, `prepay_rate`, `nco_overlay` / `pd`, `lgd`, `noi_haircut`, `loss_overlay` |
| `output_metric` | `pa.float64()` | Computed forecast metric produced by `evaluate()`. Never directly mutated by rules—only changes when upstream `input_metric` values change. | Populates KPI cards, Output Trajectory chart, SR 11-7 attribution waterfall, and read-only matrix rows. Defaults to `model.primary_metric`. | `start_balance`, `default_balance`, `prepay_balance`, `end_balance`, `nco`, `acl`, `provision` / `ead`, `default_ead`, `expected_loss`, `rwa_impact` |
| `internal` | `pa.float64()` | Helper columns required inside the engine (e.g., calibration factors or base pro-rata allocation weights) that should not clutter user menus. | Hidden from filter bars, `Group Rows By`, and metric pickers; still present in the Arrow table for `weight_col` lookups and allocation. | `nco_weight` / `el_weight` |

> **Implemented (`scenario_axis` + Multiple `time_axes`):**  
> `cre_stress_9q` uses `macro_scenario` (not `scenario`) tagged with `role="scenario_axis"`, and `retail_credit_9q` exposes both `quarter` (`primary=True`) and `projection_year` (`"Y1"`, `"Y2"`, `"Y3"`) as `role="time_axis"`. Both the DuckDB query engine and React UI adapt automatically with zero hardcoded column names.

---

## 2. Cohort Cube Architecture & Roll-Up Mechanics

### Why Not Always 9 Quarters?
For official Federal Reserve CCAR / DFAST reporting (`FR Y-14A`), the supervisory planning horizon is **9 quarters (`Q1`–`Q9`)**. However, a generic platform never hardcodes `9`:
- **ACL / Reserve look-ahead:** Calculating `Q9` reserves often requires forecasting `Q10`–`Q13` (or full loan lifetime) internally.
- **Monthly delinquency models:** Retail models often forecast `M1`–`M27` monthly roll-rates before aggregating to quarters.
- **Other exercises:** CECL / IFRS 9 runs up to 120 quarters (30-year mortgages), strategic capital planning runs 12–20 quarters, and liquidity stress tests mix daily/weekly/monthly buckets.

### Physical Storage: Sparse Columnar Table (Not a Dense Tensor)
A "6-dimensional hypercube" (`Scenario × Quarter × Product × FICO × Vintage × Region`) is stored physically as a **flat, sparse columnar table** (Parquet in Apache Iceberg → Apache Arrow in RAM):
- **Dimension columns** act as the cell coordinates.
- **Measure columns** hold the rolled-up cohort payload (`start_balance`, `pd`, `lgd`, `prepay_rate`, `originations`, `calib_factor`).
- One row = one populated cohort cell (empty intersections are omitted).

At typical CCAR scale:
- **Loan-level PySpark output:** ~10M loans × 9Q × 3 scenarios = **270M rows** (~50 GB; 30–60 min per run).
- **Cohort Cube:** **50k–500k populated cells** (~10–80 MB in RAM as dictionary-compressed Arrow buffers; ~10–50 ms per vectorized evaluation).
- **Sample `retail_credit_9q` cube:** `3 scenarios × 9 quarters × 3 products × 3 FICO × 3 vintages × 4 regions` = **2,916 cells**.

### Exactness Without Loan-Level Re-Runs (`calib_factor`)
Because $\sum (PD_i \cdot LGD_i \cdot Bal_i) \neq \overline{PD} \cdot \overline{LGD} \cdot \sum Bal_i$ inside a heterogeneous bucket, PySpark computes a cell-level calibration factor once when building the cube:

```text
calib_factor = sum_loans(bal_i * pd_i * lgd_i) / (sum_loans(bal_i) * weighted_pd * weighted_lgd)
```

With zero adjustments applied, the cohort cube reproduces the exact PySpark loan-level total.

### Cube Grain Design Rules
1. **Include only dimensions needed** for risk homogeneity, regulatory schedules (`FR Y-14A`), or interactive slicing/tweaking.
2. **Always bucket continuous variables** (`fico_band`, `ltv_bucket`, `dti_tier`)—never put raw `zip_code` or unbucketed credit scores on cube axes (avoids the curse of dimensionality).
3. **Target 10k–500k populated cells** per snapshot for sub-100ms recalculation and DuckDB pivoting.

### What "Roll-Up" Means & How the UI Triggers It
**Roll-up** collapses unused finer dimensions into higher-level summary rows using metadata-driven aggregation:
- **Additive dollars (`agg="sum"`):** `SUM(col)` (e.g., `Balance`, `NCO`, `Provision`).
- **Rates (`agg="weighted_avg"`):** `SUM(col * weight_col) / NULLIF(SUM(weight_col), 0)` (e.g., a `$160M` prime pool at `1.0% PD` and `$40M` subprime pool at `5.0% PD` roll up to **`1.8%`**, *not* `3.0%`).

On every state change, the UI runs three parallel DuckDB roll-ups over the cached Arrow tables:
1. **Matrix view:** `group_by: [groupByDim, time_axis]` (e.g., `3 products × 9 quarters = 27 rows`).
2. **Trajectory chart:** `group_by: [time_axis]` (collapses all portfolio dims → `9 rows`).
3. **KPI & Attribution totals:** `group_by: []` (collapses all dims and periods → 1 scalar per layer).

---

## 3. Adjustment Workbench, Persona-Driven Sessions & Curve Studio UX

![Adjustment Workbench](images/adjustment-workbench.png)

### Two-Stage Session Lifecycle (Workbench → Locked Session)
1. **Adjustment Workbench (`AdjustmentWorkbench.tsx`):** Lists all WIP drafts (`GET /api/drafts`) and published commits (`GET /api/commits`) across registered models, with `Risk` / `Finance` persona badges, search/model filters, and automatic **expired-snapshot detection** (`Rebase →` transparently rebases saved adjustment layers onto the model's latest live Iceberg snapshot if an older snapshot was expired or re-seeded).
2. **Locked Session Context (`SessionSidebar.tsx`):** Model, Iceberg `snapshot_id`, and `persona` are chosen once in **`+ New adjustment`** and remain read-only inside the session (`Locked · Risk` / `Locked · Finance`). All model-driven controls (**Scenario** picker, **Adjust input** picker, **Track output** picker, collapsible multi-select **Slices** accordions, and **Axes & matrix**) live inside the collapsible left sidebar—eliminating the top filter bar for 14-inch laptop (`1280×720`) ergonomics.

### Risk Modeller vs. Finance Modeller Personas
Both personas execute on the **exact same FastAPI runtime, DuckDB pivot engine, `adjust_sdk`, and Apache Arrow IPC stream**—differing purely in workspace layout and governance fields driven by `persona` and Arrow metadata:

| Aspect | Risk Modeller (`persona="risk"`) | Finance Modeller (`persona="finance"`) |
| :--- | :--- | :--- |
| **Default models** | `retail_credit_9q`, `cre_stress_9q` | `ppnr_9q` (any model can be opened in either persona) |
| **Primary surface** | **Curve Studio** (SVG handle shaping, Hold locks, Excel vector paste) + Output Impact + AG Grid Cohort Matrix (`Rows` / `Sub Rows`) | **P&L & Balance Statement** (`FinanceStatementGrid`: multi-metric stacked grid grouped by `statement_group` / `statement_order` with expandable `Sub Rows`, per-period & per-sub-row Hold locks, and inline top-down **Breakback** on `overlay_input` rows) |
| **Rate / assumption curves** | Always primary top-left pane | Collapsible **Driver curve** drawer below the statement (`Deposit Beta`, `Loan Yield`, `Fee Multiplier`) |
| **Publish governance (`governance_metadata`)** | SR 11-7 limitation, materiality tier, sunset review cycle | GL / FR Y-14A line, variance category, ALCO / CFO approver |

![Curve Studio — Animated Stageshow Walkthrough](images/curve-studio-demo.gif)

*Animated Stageshow walkthrough ([MP4](images/curve-studio-demo.mp4)) — also runnable interactively via **Watch walkthrough** or standalone at `/?demo=stageshow` (`&theme=dark` for dark mode, `&capture=1` for bare stage capture). Re-film anytime with `pixi run film-demo` (`scripts/film_demo.mjs`); see [`apps/adjustments-ui/src/components/REHEARSAL.md`](../apps/adjustments-ui/src/components/REHEARSAL.md) for gate results.*

![Curve Studio Architecture in Action](images/curve-studio-retail.png)

Curve Studio (`apps/adjustments-ui`) provides an interactive, graph-first workspace backed directly by the Arrow schema roles:

### What Curves & Charts Render Where
| Panel | Driven By Role | What It Shows | Interaction |
| :--- | :--- | :--- | :--- |
| **Interactive Input Curve** *(left)* | `role="input_metric"` with `editable=True` | One active editable assumption at a time (e.g., `PD`, `LGD`, `Prepay Rate`, `NCO Overlay`, `NOI Haircut`): dashed `Base` curve vs. solid `Adjusted` curve with draggable handles. | Drag handles vertically, use keyboard `Tab` + `↑`/`↓` (`Shift` for 5×), or use quick range shapers (`×1.10`, `×1.25`, `+50 bps`, `Smooth Ramp`, parallel shift). |
| **Output Trajectory** *(top right)* | `role="output_metric"` (defaults to `primary_metric`) | Downstream impact of all tweaks (e.g., `Net Charge-Offs`, `Provision`, `ACL`, `End Balance`, `Expected Loss`, `RWA Impact`): `Base` vs. `Adjusted` bars + `Delta` line. | Read-only live preview; switch output metric freely without losing input edits. |
| **SR 11-7 Attribution Waterfall** *(bottom right)* | Active `output_metric` | Cumulative bridge: `Base` → each captured adjustment rule → `Final Adjusted`. | Mute/unmute layers to inspect isolated impact before publishing. |
| **Inline Editable Matrix** *(bottom)* | Active `input_metric` + key `output_metric` | Tabular `Q1`–`Q9` view of Base, Editable Adjusted (supports direct numbers and expressions like `*1.2` / `+0.5`), and recalculated Output/Delta rows. | Keyboard-first parity synced live with the graph handles. |

### Credit Loss vs. PPNR (`ppnr_9q` — Finance Persona Statement View)

In CCAR, Credit Loss (`retail_credit_9q`, `cre_stress_9q`) and PPNR (`ppnr_9q`) form the two halves of Pre-Tax Net Income (`PPNR − Provision`). PPNR natively lives at business-line/GL cohort granularity (`business_line × legal_entity × product_line × quarter`), tags revenue metrics (`nii`, `non_interest_income`, `ppnr`) with `polarity="higher_is_better"`, declares P&L `statement_group` / `statement_order` metadata, and links `non_interest_expense` to `overlay_input="opex_overlay"` for inline top-down Breakback:

![Finance Modeller — P&L Statement & Inline Breakback](images/finance-pnl-statement.png)

### Bottom (X) Axis
The horizontal axis on Curve Studio, the Output Trajectory chart, and the inline matrix is **always** driven dynamically by the column tagged `role="time_axis"` (e.g., `quarter` → `Q1`–`Q9`, or `month` → `M1`–`M36` if a monthly model is loaded).

### Translating an Aggregated Curve Drag Into Cohort Rules
When a modeler views an aggregated slice (e.g., `Auto · PD`, rolling up `FICO × Vintage × Region`) and drags `Q3` from `3.90%` to `4.68%`:
1. **Rate / `weighted_avg` inputs (`pd`, `lgd`, `prepay_rate`, `noi_haircut`):** Convert the drag into a **multiplicative ratio** (`target / current = 1.20×`) applied across every matching leaf cohort in that slice. This preserves the real risk spread between `<660` and `720+` FICO instead of flattening everyone to the same rate.
2. **Additive dollar overlays (`nco_overlay`, `loss_overlay`):** Convert the drag delta (e.g., `+$25M`) into an **`add` rule with `allocation="pro_rata"`**, splitting the total proportionally across all matching sub-cohorts so totals reconcile exactly.
3. **Auto-captured diff ledger + accessibility parity:** Consecutive drags on the same slice & contiguous quarters coalesce into clean `AdjustmentRule` items (e.g., `Auto · PD · Q2–Q5: ×1.25`). Non-mouse users have exact parity through keyboard-focusable handle sliders, inline matrix cells, and the **Precision Form** tab.
4. **Draft vs. Publish lifecycle:** Experimental edits live in a sandbox (with Undo/Redo), can be saved as mutable WIP drafts (`adj_drafts` via `POST /api/sessions/{id}/drafts`) to resume later, or published via **Review & Publish** as immutable SR 11-7 commits (`adj_sets` via `POST /api/sessions/{id}/commit`) pinned to the exact Iceberg `snapshot_id`.

![SR 11-7 Review & Publish Modal](images/review-publish-modal.png)

---

## 4. Adjustment Rule Stack & SR 11-7 Attribution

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

## 5. DuckDB Zero-Copy Pivot & Binary Arrow IPC

`POST /api/sessions/{id}/query` separates **exploration** (pivoting/filtering/re-charting) from **re-evaluation** (running the model):

- Every column in `group_by`, `filters`, and `metrics` is validated against `SchemaManifest.columns` before constructing SQL (rejecting unknown identifiers with HTTP `400`).
- Filter values are passed as bound query parameters.
- Base and adjusted Arrow tables are registered directly with DuckDB (`con.register(...)`), aggregated in parallel CTEs, joined on `group_by`, and cast explicitly to `DOUBLE` / `INTEGER` so `apache-arrow` JS yields plain numeric arrays without `BigInt` / `Decimal` conversion issues.
- Results stream back over standard HTTP with `Content-Type: application/vnd.apache.arrow.stream` and `X-Arrow-Row-Count`.

For cubes below ~15–20 MB, the UI can optionally pivot locally in DuckDB-WASM; for larger cubes, DuckDB inside the worker sidecar always streams only the aggregated slice.

---

## 6. Phase 2 OpenShift (OCP) Blueprint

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

---

## Appendix: Risk Modeling & Overlays Glossary

| Term | Plain-English Meaning |
| :--- | :--- |
| **CCAR / DFAST** | Annual Federal Reserve bank stress tests projecting losses, revenue, and capital over a 9-quarter supervisory horizon (`Baseline`, `Adverse`, `Severely Adverse`). |
| **CECL / IFRS 9** | Accounting standards requiring up-front loss reserves covering expected future credit losses over a loan's remaining lifetime. |
| **SR 11-7** | Federal Reserve Model Risk Management (MRM) guidance requiring reproducibility, rationale documentation, independent review, and audit trails for models and overlays. |
| **PMA / Management Overlay** | Governed post-model adjustment compensating for regime shifts (remote work, rapid rate hikes), new portfolios, model limitations, breaking concentrations, or executive conservatism. |
| **Cohort / Vintage** | Group of similar loans sharing key dimensions (e.g., `Auto × <660 FICO × 2024 vintage × West`). `Vintage` is the origination year/quarter. |
| **PD** *(Probability of Default)* | Percentage of performing balance expected to default in a period. |
| **LGD** *(Loss Given Default)* | Percentage of defaulted balance actually lost after collateral sale and recoveries. |
| **EAD** *(Exposure at Default)* | Dollar balance owed at the moment of default (`Expected Loss = EAD × PD × LGD`). |
| **Prepay Rate** | Percentage of performing balance paid off early (refinancing, payoff), shrinking future surviving balance without causing loss. |
| **Balance Runoff** | Recursive roll-forward where `End Balance = Start Balance - Defaults - Prepayments + Originations`. Higher early `PD` shrinks surviving balance in later quarters. |
| **`calib_factor`** | Cohort-level multiplier correcting aggregation bias so zero-adjustment cohort totals match exact loan-level PySpark totals. |
| **NCO** *(Net Charge-Offs)* | Dollar credit losses booked in a quarter (`default_balance × lgd × calib_factor + nco_overlay`). |
| **ACL** *(Allowance for Credit Losses)* | Balance-sheet reserve bucket held for upcoming expected losses (simplified as 4Q forward NCO in `retail_credit_9q`). |
| **Provision** | Quarterly income-statement expense replenishing the reserve: `NCO_t + (ACL_t - ACL_{t-1})`. |
| **NOI Haircut** | In CRE (`cre_stress_9q`), percent drop in a building's Net Operating Income (rent minus expenses), depressing collateral value and raising effective LGD. |
| **RWA** *(Risk-Weighted Assets)* | Regulatory risk-scaled asset denominator used in capital ratios (e.g., CET1). |
| **PPNR** *(Pre-Provision Net Revenue)* | Core earnings before credit losses (`NII + Non-Interest Income − Non-Interest Expense`). |
| **NII** *(Net Interest Income)* | Interest earned on loans/assets minus interest paid on deposits and funding. |
| **Deposit Beta** | Fraction of a market interest-rate increase passed through to depositors (higher beta compresses `NII` and `PPNR`). |
| **Direct vs. Pro-Rata Allocation** | `direct` applies a value to every matching row (rates); `pro_rata` distributes a single top-down dollar total proportionally across matching sub-cohorts. |
| **Attribution Waterfall** | Step-by-step bridge (`Base` → `+Layer 1` → `+Layer 2` → `Final`) isolating each adjustment's dollar impact and preventing double-counting. |
