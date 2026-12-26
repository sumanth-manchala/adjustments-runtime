# adjustments-runtime

A **generic, schema-driven forecast adjustments runtime** built for regulatory risk modeling platforms (CCAR / DFAST / CECL / IFRS 9).

In large banking risk pipelines, loan-level **PySpark** forecasts take tens of minutes to hours across millions of accounts. Once those forecasts are materialized into **Apache Iceberg** at cohort/aggregate granularity, modelers need an interactive way to reshape assumptions directly on a graph (or via keyboard-accessible precision forms), re-execute a downstream model entrypoint, inspect updated projections in real time, save mutable WIP drafts, and publish an immutable **SR 11-7** audit trail—all without hardcoding dimensions or forcing model teams off Python.

See [docs/architecture.md](docs/architecture.md) for the full PyArrow roles contract, Cohort Cube & roll-up mechanics, Curve Studio design, and Phase 2 OpenShift blueprint, and [docs/landscape-comparison.md](docs/landscape-comparison.md) for a detailed comparison against commercial CCAR/cube suites (SAS, Atoti, Moody's, QRM, OneSumX, OFSAA, Anaplan/Pigment), open-source alternatives, and our improvement roadmap.

---

## Interactive Curve Studio Walkthrough

![Curve Studio — Animated Stageshow Walkthrough](docs/images/curve-studio-demo.gif)

*Rehearsed and filmed with [`stageshow`](.agents/skills/stageshow/) (`REHEARSAL.md` passing light, dark, wide, compact phone, and state gates): applies a `×1.25 Mid` PD shock across Q1–Q4 (`\$268.12M → \$292.06M`), layers a `+$25M Q4` pro-rata NCO overlay (`\$317.06M`), publishes an immutable **SR 11-7** commit pinned to Iceberg, and resets cleanly back to baseline. Also available as a retina 2× video ([curve-studio-demo.mp4](docs/images/curve-studio-demo.mp4)), inside the app via **Watch walkthrough**, or standalone at `http://localhost:5173/?demo=stageshow` (`/?demo=stageshow&theme=dark` for dark mode).*

---

## Screenshots

### Adjustment Workbench & Locked Session Creation
![Adjustment Workbench](docs/images/adjustment-workbench.png)
*Users land on the **Adjustment Workbench** listing all WIP drafts and published commits across models with **Risk / Finance** persona badges, live delta summaries, and automatic **expired-snapshot detection (`Rebase →`)** when Iceberg snapshots are rotated or re-seeded.*

![Start New Adjustment Session Modal](docs/images/new-session-modal.png)
*Clicking **+ New adjustment** pins the **Model**, **Base Iceberg Snapshot**, and **Modeller Persona** (`Risk Modeller` vs. `Finance Modeller`, auto-defaulting from the model's `default_persona`) upfront—locking them for the session for auditability.*

### Risk Modeller — Curve Studio (`retail_credit_9q`, Light `FinanceLook`)
![Curve Studio — Retail Credit Loss with Live Overlays](docs/images/curve-studio-retail.png)
*Zero top filter bar: **Scenario** (scales to Fed + internal scenarios), **Adjust input**, **Track output**, and collapsible multi-select **Slices** live in the left sidebar with **`● Edited`** hover-tooltip indicators and 1-click collapsible **Focus Mode** for 14-inch laptops. Direct curve shaping (`Credit Card · PD ×1.25` with `Q1–Q2` locked via Hold chips) combines with a `+$25M` pro-rata `NCO Overlay`, live ECharts trajectory + SR 11-7 waterfall, and AG Grid **Rows / Sub Rows** (`FICO Band`) drill-down.*

### Finance Modeller — P&L Statement & Inline Breakback (`ppnr_9q`, Dark `ConsoleLook`)
![Finance Modeller — P&L Statement & Inline Breakback](docs/images/finance-pnl-statement.png)
*Shown in the optional **Dark (`ConsoleLook`)** theme: **Finance** persona sessions open a schema-driven stacked **P&L & Balance Statement** (`REVENUE`, `EXPENSE`, bold `SUMMARY` `PPNR ($M)`, `BALANCE SHEET`) from a single multi-metric Arrow query. Double-clicking (or pressing `Enter` on) overlay-backed rows (`Non-Interest Expense ($M)` → `opex_overlay`) opens the inline **Breakback** bar (`-$25M` Q4 `Pro-rata`), with expandable `Business Line` **Sub Rows**, per-period & per-sub-row Hold/Lock toggles, and a collapsible **Driver curve** drawer for rate drivers (`Deposit Beta`, `Loan Yield`, `Fee Multiplier`).*

### Dynamic Multi-Model Schema — CRE Stress (`macro_scenario` Axis)
![Dynamic Multi-Model Schema — CRE Stress](docs/images/cre-dynamic-schema.png)
*Opening `cre_stress_9q` automatically renders `Macro Scenario` (from `role="scenario_axis"`), `Property Type` / `Metro Tier` / `LTV Bucket` collapsible slice accordions, `NOI Haircut` curve shaping, and `Expected Loss ($M)` attribution—with zero hardcoded column names.*

### Persona-Aware Review & Publish Flow (SR 11-7 & FP&A / ALCO Governance)
![Persona-Aware Review & Publish Flow](docs/images/review-publish-modal.png)
*The Review & Publish modal adapts governance fields by persona (**Risk**: SR 11-7 model limitation, materiality tier, sunset cycle; **Finance**: GL / FR Y-14A line, variance category, ALCO/CFO approver), persisting structured `governance_metadata` into WIP drafts (`adj_drafts`), immutable commits (`adj_sets`), and downloadable **SR 11-7 Auditor Packs (`.zip`)**.*

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  React UI — Curve Studio (apps/adjustments-ui)                             │
│  Interactive SVG Curve · Apache ECharts · AG Grid · apache-arrow           │
│  Captured Diffs & Precision Form (full keyboard parity) · Undo/Redo        │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Standard HTTP (JSON + HTTP Polling)
                                     │ Binary Arrow IPC (application/vnd.apache.arrow.stream)
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  Generic Adjustments Runtime (services/adjustments-runtime)                │
│  FastAPI Control Plane · Session, Drafts & SR 11-7 Audit DB (PostgreSQL)   │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ WorkerBackend Protocol (Phase 2 OCP seam)
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  InMemorySidecarEngine  (Phase 2 -> OCP Platform Sidecar + Model Pod)      │
│  • PyIceberg SqlCatalog (PostgreSQL) pinned to immutable snapshot_id       │
│  • Base pa.Table + bounded LRU cache keyed by canonical rules stack_hash   │
│  • DuckDB zero-copy dynamic pivot / rollup / weighted-average engine       │
│  • Calls team model entrypoint implementing adjust-sdk.AdjustmentModel     │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  PostgreSQL (shared: metadata, drafts, audit + PyIceberg SqlCatalog)       │
│  + RustFS S3 (or local filesystem warehouse in dev/CI)                     │
└────────────────────────────────────────────────────────────────────────────┘
```

### Key Design Choices
- **Adjustment Workbench → Locked Sessions:** Users launch sessions from a unified Workbench (`+ New adjustment`, resume WIP drafts, or rebase expired Iceberg snapshots onto the latest live snapshot). Model, Iceberg `snapshot_id`, and `persona` are locked to the session once opened.
- **Persona-Driven Workspaces (`risk` vs. `finance`):** Models declare `default_persona` (`"risk"` or `"finance"`, overridable at session creation) and optional Arrow metadata (`statement_group`, `statement_order`, `overlay_input`). **Risk** sessions open Curve Studio first; **Finance** sessions open a stacked P&L Statement grid (`FinanceStatementGrid`) with inline top-down Breakback (`pro_rata` / `equal` / `weight_col`), per-period/sub-row Hold locks, and a collapsible Driver Curve drawer—on the exact same shared runtime and Arrow API.
- **Corporate-network safe:** Uses standard HTTP polling (`GET /api/sessions/{id}/status`) and binary HTTP Arrow IPC streams—no WebSockets or SSE required.
- **No model-side WASM:** Model teams keep their existing Python libraries and validated Docker images; the UI handles dynamic rendering strictly from Arrow field metadata.
- **Six explicit PyArrow roles + economic guardrails:** `scenario_axis`, `dimension`, `time_axis` (supports multiple time axes per model!), `input_metric` (with `min_val`/`max_val` bounds), `output_metric` (with `polarity`, `statement_group`, `statement_order`, `overlay_input`), and `internal`.
- **WCAG 2.1 AA accessible & 14-inch laptop ready:** Verified with `axe-core` (**0 violations** across Light & Dark themes, Risk & Finance sessions, and all modals), collapsible Left/Right sidebars (Focus Mode) tested at `1280×720` / `1366×768` / `1440×820` / `1512×860`, and engineering standards codified in [AGENTS.md](AGENTS.md).
- **Three distinct sample models prove zero hardcoding:**
  - `retail_credit_9q` (`default_persona="risk"`, `scenario` as `scenario_axis`, **`quarter` + `projection_year`** as multiple `time_axes`, `product`, `fico_band`, `vintage`, `region`) — 9-quarter recursive PD/LGD/Prepay → balance runoff → NCO → 4Q forward ACL → Provision.
  - `cre_stress_9q` (`default_persona="risk"`, `macro_scenario` as `scenario_axis`, `quarter` as single `time_axis`, `property_type`, `metro_tier`, `ltv_bucket`) — CRE stress model with NOI haircut → effective LGD → Expected Loss & RWA impact.
  - `ppnr_9q` (`default_persona="finance"`, `scenario` as `scenario_axis`, `quarter` + `projection_year` as multiple `time_axes`, `business_line`, `legal_entity`, `product_line`) — PPNR earnings model (`NII + Fees − OpEx`) with P&L statement groups, `opex_overlay` breakback mapping, and polarity-aware delta coloring (`higher_is_better` vs. `higher_is_worse`).
- **Shared PostgreSQL:** Hosts both runtime tables (`adj_sessions`, `adj_drafts`, `adj_sets`, `adj_audit_events` with idempotent column auto-migration) and the PyIceberg `SqlCatalog` (`iceberg_tables`, `iceberg_namespace_properties`).

---

## Repository Layout

| Path | Purpose |
| :--- | :--- |
| `pixi.toml`, `pixi.lock`, `ty.toml` | Reproducible Pixi environment (Python 3.11, PostgreSQL, Node.js, `ffmpeg`, `ty`, FastAPI, DuckDB, PyArrow, PyIceberg, SQLAlchemy, editable `adjust-sdk`), `ty` config, and task runner. |
| `docker-compose.yml`, `.env.example` | PostgreSQL 16 + RustFS S3 (`s3://ccar-warehouse/`) + bucket init container. |
| `scripts/dev.py`, `scripts/pg_local.py` | Pure-Python CLI launcher (`pixi run setup`, `dev`, `seed`, `api`, `ui`, `check`) and local PostgreSQL helper using only Pixi-installed binaries (no `bash`, `apt`, or Homebrew required). |
| `scripts/pg_local.sh` | Legacy bash wrapper around local PostgreSQL (superseded by `scripts/pg_local.py`, retained for convenience). |
| `.github/workflows/ci.yml` | Clean `ubuntu-latest` CI workflow verifying `pixi run setup` and `pixi run check --pg` with zero `apt-get` / OS package installs. |
| `scripts/film_demo.mjs` | Reproducible Playwright + `ffmpeg` filming script (`pixi run film-demo`) capturing the standalone Stageshow walkthrough into `docs/images/curve-studio-demo.{gif,mp4}`. |
| `packages/adjust-sdk/` | Thin Python SDK (`tag_field`, `SchemaManifest`, `AdjustmentRule`, `apply_rules_to_dataframe`, `AdjustmentModel`) implemented by model teams. |
| `examples/` | `retail_credit_model.py`, `cre_loss_model.py`, `ppnr_model.py`, and `seed_iceberg.py` (seeds 2 Iceberg snapshots per model). |
| `services/adjustments-runtime/` | FastAPI runtime, SQLAlchemy metadata/drafts/audit DB, PyIceberg `SqlCatalog` wrapper, `WorkerBackend` seam, `InMemorySidecarEngine` (DuckDB + Arrow LRU), and `pytest` integration tests. |
| `apps/adjustments-ui/` | React + TypeScript + Vite UI designed with **`stageshow`** (`FinanceLook` light default + `ConsoleLook` dark toggle, WCAG 2.1 AA compliant, 14-inch laptop optimized): `AdjustmentWorkbench`, `SessionSidebar` (locked context, Scenario picker + `● Edited` tooltip pills, collapsible multi-select `Slices`), `CurveEditor` (SVG handles, Hold locks, Excel vector paste), `FinanceStatementGrid` (stacked P&L Statement + inline top-down Breakback + `Sub Rows`), `ForecastGrid` (`Rows` / `Sub Rows` / CSV export), `ChartsPanel` (Apache ECharts Trajectory + SR 11-7 Waterfall + side-by-side Compare), `RulesSidebar`, and `AccessibleModal`. |
| `AGENTS.md` | Engineering, Pixi zero-OS-dependency, `ty`, WCAG 2.1 AA accessibility, and 14-inch responsive layout guidelines for contributors and coding agents. |
| `.agents/skills/stageshow/`, `skills-lock.json` | Installed [`benjitaylor/skills` (`stageshow`)](https://github.com/benjitaylor/skills) agent skill used to design the UI and animated walkthrough. |
| `docs/architecture.md`, `docs/landscape-comparison.md`, `docs/images/` | Arrow schema roles contract, Cohort Cube deep dive, Curve Studio graph-to-rule semantics, commercial & open-source comparison + roadmap, glossary, animated walkthrough (`curve-studio-demo.{gif,mp4}`), screenshots, and Phase 2 OpenShift blueprint. |

---

## Quickstart (2 Commands via Pixi)

Only `git` and [Pixi](https://pixi.sh/) are needed—Python, PostgreSQL, Node.js, `ffmpeg`, `ty`, and all native libraries are installed prebuilt from `conda-forge` inside `.pixi/`.

```bash
# 0. Install Pixi (skip if already installed)
curl -fsSL https://pixi.sh/install.sh | sh

# 1. Clone and set up
git clone https://github.com/sumanth-manchala/adjustments-runtime.git
cd adjustments-runtime

pixi run setup   # installs UI deps, initializes local PostgreSQL (port 54320), seeds Iceberg
pixi run dev     # starts PostgreSQL + FastAPI (:8000) + Curve Studio UI (:5173)
```

> **Zero OS Dependencies (Cloud Agents & Clean Containers):** No `apt-get`, Homebrew, `gcc`, `libpq-dev`, `bash`, or Docker is required. Every helper script (`scripts/dev.py`, `scripts/pg_local.py`) uses only Python stdlib + Pixi binaries, verified on clean `ubuntu-latest` runners via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
>
> - **Running as `root` in a container?** PostgreSQL refuses to run as UID 0, so `pixi run setup` and `pixi run dev` automatically fall back to `--mode local` (zero-daemon SQLite + local disk Iceberg).
> - **Optional extras only when used:** Docker is only needed for `--mode postgres_rustfs --docker` (RustFS S3); Chromium is only needed if you re-film the demo (`pixi run npx --prefix apps/adjustments-ui playwright-core install chromium`, or set `CHROME_PATH`).

Open `http://localhost:5173` (or `http://localhost:5173/?demo=stageshow` for the walkthrough). Press `Ctrl+C` to stop both servers cleanly.

---

### Customizing Ports, Storage & Running Custom Commands

Every task forwards extra CLI flags straight to [`scripts/dev.py`](scripts/dev.py) (run `pixi run dev --help`, `pixi run setup --help`, or `pixi run check --help` to see all options).

| What you want to do | Command |
| :--- | :--- |
| **Use custom ports** | `pixi run dev --api-port 8010 --ui-port 5174` |
| **Zero-daemon SQLite mode** (no Postgres) | `pixi run setup --mode local` then `pixi run dev --mode local` |
| **Custom local Postgres port** | `pixi run setup --pg-port 54330` then `pixi run dev --pg-port 54330` |
| **Docker Compose (Postgres + RustFS S3)** | `cp .env.example .env && pixi run setup --mode postgres_rustfs --docker && pixi run dev --mode postgres_rustfs` |
| **Run API & UI in separate terminals** | `pixi run api --port 8010` and `pixi run ui --port 5174 --api-port 8010` |
| **Simulate slow OCP pod startup** | `pixi run dev --delay-ms 1500` |
| **Re-seed fresh Iceberg snapshots** | `pixi run seed-reset` (add `--mode local` or `--pg-port 54330` if needed) |
| **Run all checks in one command** | `pixi run check` *(add `--pg` to include PostgreSQL tests)* |

*(In Docker Compose mode, RustFS S3 API runs on `http://localhost:9000` and console on `http://localhost:9001` with `rustfsadmin` / `rustfsadmin`.)*

#### Running ad-hoc / custom commands inside Pixi
You can run **any** custom command inside the isolated environment without global installs or manual activation:

```bash
pixi run pytest services/adjustments-runtime/tests -k ppnr -vv   # run one test
pixi run ty check packages/adjust-sdk                            # typecheck one package
pixi run film-demo --fps 20 --url "http://localhost:5174/?demo=stageshow&capture=1&theme=dark"
pixi run python -c "import pyarrow, duckdb, pyiceberg; print('OK')"

# Or drop into an interactive shell with Python, Node, psql, ffmpeg, and ty on PATH:
pixi shell
```

You can also persist custom defaults (`STORAGE_MODE`, `PGPORT`, `DATABASE_URL`, `ICEBERG_CATALOG_URI`, `S3_*`, `SIMULATED_STARTUP_DELAY_MS`) in a local `.env` file copied from [`.env.example`](.env.example). Explicit CLI flags and environment variables override `.env`.

---

## REST & Binary Arrow IPC API Reference

| Method | Endpoint | Response Format | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | `application/json` | Runtime health, active `storage_mode`, DB dialect, and Iceberg warehouse URI. |
| `GET` | `/api/models` | `application/json` | Registered models with metadata (`default_persona`, version) and available Iceberg `snapshot_id`s (data-bearing snapshots only, serialized as strings). |
| `POST` | `/api/sessions` | `application/json` | Opens or attaches to a warm worker for `(model_id, snapshot_id)` and persists locked `persona` (`"risk"` or `"finance"`). |
| `GET` | `/api/sessions/{id}/status` | `application/json` | Polling endpoint returning `STARTING`, `LOADING_DATA`, `READY`, or `FAILED`, `persona`, and row count. |
| `GET` | `/api/sessions/{id}/schema` | `application/json` | Dynamic `SchemaManifest` (`scenario_axis`, `dimensions`, `time_axes`, `input_metrics`, `output_metrics` including `min_val`/`max_val`, `statement_group`, `statement_order`, `overlay_input`) + distinct `dimension_values` from DuckDB. |
| `POST` | `/api/sessions/{id}/evaluate` | `application/json` | Applies an ordered `rules` list through the model entrypoint, caches output Arrow table by `stack_hash`, and returns latency & cache-hit info. |
| `POST` | `/api/sessions/{id}/query` | `application/vnd.apache.arrow.stream` | Runs a validated DuckDB pivot/aggregation (`group_by`, `filters`, `metrics`—supports single or multi-metric P&L queries) across base and adjusted Arrow tables and streams `<m>_base`, `<m>_adj`, `<m>_delta`, `<m>_delta_pct`. |
| `POST` | `/api/sessions/{id}/attribution` | `application/json` | Computes the ordered SR 11-7 attribution waterfall (`Base Forecast` → layer deltas → `Final Adjusted`). |
| `POST` | `/api/sessions/{id}/drafts` | `application/json` | Creates or updates a mutable WIP draft (`adj_drafts`) with `persona` and `governance_metadata`. |
| `GET` | `/api/drafts` | `application/json` | Lists recent WIP drafts across all models for the Adjustment Workbench. |
| `GET` | `/api/models/{model_id}/drafts` | `application/json` | Lists saved WIP drafts for a specific model. |
| `DELETE` | `/api/drafts/{draft_id}` | `application/json` | Deletes a WIP draft. |
| `POST` | `/api/sessions/{id}/commit` | `application/json` | Publishes an immutable `AdjustmentSetRecord` + `AuditEventRecord` with `persona` and `governance_metadata` pinned to Iceberg `snapshot_id` and `stack_hash`. |
| `GET` | `/api/commits` | `application/json` | Lists recent published commits across all models for the Adjustment Workbench. |
| `POST` | `/api/sessions/{id}/export-pack` | `application/zip` | Downloads an SR 11-7 / ALCO Auditor Pack (`audit_manifest.json` including `persona` & `governance_metadata`, `rules.json`, `attribution_waterfall.csv`, `cohort_matrix.csv`). |
| `GET` | `/api/models/{model_id}/commits` | `application/json` | Lists published commits for a specific model (latest 50). |

---

## Onboarding a New Model (`adjust-sdk`)

Any model team plugs into the platform by implementing `AdjustmentModel` and annotating its output `pyarrow.Schema` with semantic metadata:

```python
import pyarrow as pa
from adjust_sdk import AdjustmentModel, AdjustmentRule, apply_rules_to_dataframe, tag_field


class MyRiskModel(AdjustmentModel):
    model_id = "my_risk_model_9q"
    display_name = "My Risk Model (9Q)"
    description = "Post-aggregation waterfall entrypoint."
    iceberg_table = "ccar.my_risk_base"
    primary_metric = "expected_loss"

    def describe(self) -> pa.Schema:
        return pa.schema([
            tag_field("macro_scenario", pa.string(), role="scenario_axis", label="Macro Scenario"),
            tag_field("segment", pa.string(), role="dimension", label="Segment"),
            tag_field("quarter", pa.int32(), role="time_axis", label="Quarter", primary=True),
            tag_field("projection_year", pa.string(), role="time_axis", label="Projection Year"),
            tag_field(
                "pd", pa.float64(), role="input_metric", label="PD",
                editable=True, unit="pct", agg="weighted_avg", weight_col="exposure",
            ),
            tag_field("exposure", pa.float64(), role="output_metric", label="Exposure ($M)", unit="usd", agg="sum"),
            tag_field("expected_loss", pa.float64(), role="output_metric", label="Expected Loss ($M)", unit="usd", agg="sum"),
        ])

    def evaluate(self, base_table: pa.Table, rules: list[AdjustmentRule], params=None) -> pa.Table:
        df = apply_rules_to_dataframe(base_table.to_pandas(), rules, allowed_metrics={"pd"})
        df["projection_year"] = df["quarter"].astype(int).map(lambda q: f"Y{(q - 1) // 4 + 1}")
        df["expected_loss"] = df["exposure"] * df["pd"]
        return pa.Table.from_pandas(df, schema=self.describe(), preserve_index=False)
```

---

## Testing & Verification

```bash
pixi run check      # Runs ty check + SQLite pytest + UI build
pixi run check --pg # Same, plus PostgreSQL SqlCatalog integration tests
```

Individual tasks remain available when you want to run a single step:

```bash
pixi run typecheck  # Python static type checking with ty across SDK, examples, runtime, and scripts
pixi run test       # Integration tests against SQLite + local Iceberg warehouse
pixi run test-pg    # Integration tests against Pixi local PostgreSQL SqlCatalog (port 54320)
pixi run ui-build   # TypeScript type-check + Vite production build
```

What the test suite verifies:
- `scenario_axis` discovery (`scenario` on Retail, `macro_scenario` on CRE) and multi-`time_axis` (`quarter` + `projection_year`)
- Arrow IPC queries grouped by both integer (`quarter`) and string (`projection_year`: `Y1`, `Y2`, `Y3`) time axes
- Recursive 9-quarter cascade (`PD` shock in Q2 reduces surviving Q3 `start_balance` and increases Q1 `acl`)
- Top-down `pro_rata`, `equal`, and `weight_col` allocations with `locked_scopes` cell holds reconciling to the exact overlay total across unlocked rows
- Arrow metadata economic bounds (`min_val`, `max_val`) exposure and automatic clamping
- SR 11-7 Auditor Pack `.zip` export (`audit_manifest.json`, `rules.json`, `attribution_waterfall.csv`, `cohort_matrix.csv`)
- Attribution waterfall reconciliation (`base + sum(deltas) == final`)
- Mutable Draft lifecycle (`create → update → list → delete`) and immutable SR 11-7 commit persistence
- Workbench global drafts/commits listing (`GET /api/drafts`, `GET /api/commits`) and persona/governance persistence (`persona`, `statement_group`, `statement_order`, `overlay_input`, `governance_metadata`)
- Strict column validation (rejecting unknown columns with HTTP `400`)
- WCAG 2.1 AA automated accessibility audit (`axe-core`, 0 violations across Light & Dark themes, Risk & Finance sessions, and modals) and 14-inch laptop viewport verification (`1280×720`, `1440×820`)

---

## License

MIT
