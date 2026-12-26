# Commercial & Open-Source Landscape Comparison

This document compares **`adjustments-runtime`** (Curve Studio + generic Arrow/Iceberg/DuckDB adjustment runtime) against leading **commercial CCAR / stress-testing / OLAP planning suites** and **open-source analytics building blocks** across architecture, UI/UX, SR 11-7 governance, and extensibility, followed by a prioritized improvement roadmap.

---

## 1. Executive Summary & Positioning

Enterprise banks evaluating a Post-Model Adjustment (PMA) / overlay and interactive forecast-tweaking layer typically face a binary choice:

1. **Monolithic Commercial Risk Suites** (SAS Risk Stratum / Cirrus, Moody's ImpairmentStudio, Oracle OFSAA, Wolters Kluwer OneSumX, QRM): Deep out-of-the-box regulatory governance (Maker-Checker workflows, FR Y-14 schedule mappings, document attachments, capital roll-ups), but expensive, rigid around proprietary modeling DSLs/schemas, and predominantly form- or batch-grid-driven in the UI.
2. **In-Memory Cube / FP&A Engines** (ActiveViam Atoti, Anaplan, Pigment): Fast interactive slicing, branching simulations, and top-down breakback with cell holds, but they require rewriting model math in proprietary cube/formula languages rather than executing each modeling team's validated Python/PySpark Docker image.
3. **Open-Source Analytics Point Tools** (FINOS Perspective, Cube.dev, Apache Superset, DuckDB-WASM, Open-Source Risk Engine, Hamilton/Dagster): Strong individual primitives (WASM grids, SQL semantic layers, quantitative libraries, DAG runners), yet **no turnkey open-source runtime** unifies arbitrary containerized Python model re-execution, dynamic Arrow-driven UIs, top-down pro-rata allocation, and SR 11-7 attribution waterfalls.

**Where `adjustments-runtime` sits:** It combines the **schema-agnostic flexibility** of an Apache Arrow + Iceberg + DuckDB lakehouse with **native Python container entrypoints** (`adjust-sdk`), a **direct-manipulation Curve Studio UI** (with full keyboard/grid parity), and **built-in SR 11-7 draft/commit attribution**—without locking modeling teams into a vendor runtime or forcing WASM compilation of scientific Python libraries.

---

## 2. Commercial Platforms: Architecture, UI & Trade-Offs

### 2.1 SAS Risk Engine (formerly MIP) + SAS Risk Stratum / SAS Risk Cirrus (Viya)
- **Architecture:** Cloud-native microservices on SAS Viya / CAS backed by PostgreSQL (SAS Risk Data Service). Explicitly decouples heavy distributed loan-level execution from post-execution adjustments via two built-in task types:
  - **Define Adjustment and Allocate** — rule-based filter expressions (`Loan_Type = 'CRE' AND Risk_Rating >= 4`) applying relative `%` or incremental `$` changes.
  - **Summarize and Adjust** — top-down cell overrides on an aggregated hierarchy grid, pushed back down to granular instruments via **Proportional** or **Even** allocation.
- **UI Paradigm:** Structured workflow task forms, hierarchy summary grids, SAS Visual Analytics attribution dashboards, and formal sign-off tasks.
- **vs. `adjustments-runtime`:**
  - *Our strengths:* Visual draggable **Curve Studio** (SAS is grid/form-heavy), zero SAS runtime/DSL lock-in (teams stay on standard Python Docker images), and instant local/OpenShift iteration over open Iceberg tables.
  - *Where SAS leads:* Loan-level write-back allocation (down to individual facilities for FR Y-14Q/A reconciliation), choice of **Even vs. Proportional** allocation, rich compound filter expression builders (`>=`, `BETWEEN`, `AND/OR`), and mature multi-step cycle orchestration.

### 2.2 ActiveViam Atoti (Enterprise Risk Suite)
- **Architecture:** High-performance in-memory multidimensional OLAP cube (Java/C++ core with Python `atoti` SDK) widely deployed at Tier-1 banks directly on top of Spark/Hadoop outputs (FRTB, CVA, market/credit risk, ALCO). Built around lightweight **epoch/branching simulations** (`Data Simulations` + `Parameter Simulations`) that incrementally recalculate only impacted cube nodes without copying the base dataset.
- **UI Paradigm:** React-based **Atoti UI** with free-form drag-and-drop pivot tables, a **What-If Manager** widget, ad-hoc cell calculations, and a first-class **Simulation Scenario dimension**—letting users drop `Branch A` and `Branch B` onto pivot columns to compare multiple what-if branches side by side and drill all the way down to individual trades.
- **vs. `adjustments-runtime`:**
  - *Our strengths:* Executes **arbitrary stateful Python models** (e.g., 9-quarter recursive balance runoff, 4Q forward ACL lookahead, `scipy`/`xgboost`/custom validated code) rather than requiring all logic in Atoti's cube measure language; open Iceberg/DuckDB/Arrow stack with no per-core commercial license; Curve Studio visual shaping.
  - *Where Atoti leads:* **Multi-branch side-by-side comparison** in charts and pivot grids, multi-level interactive hierarchy drill-down/drill-through, and sub-second incremental recalculation on very large cubes (10M–100M+ cells).

### 2.3 Moody's Analytics (ImpairmentStudio / Banking Cloud / RiskIntegrity)
- **Architecture:** End-to-end CECL / IFRS 9 / CCAR credit-loss workbench combining macroeconomic scenario management, **Scenario Probability Weighting** (blending Baseline / Upside / Downside into probability-weighted ECL), structured **Qualitative Factors (Q-factors)**, and embedded governance.
- **UI Paradigm:** Dedicated scenario-weight configuration screens, segment/portfolio Q-factor override cards with **mandatory rationale fields and document attachments** (committee memos, PDFs), double-counting prevention checklists, and a **Maker-Checker (Preparer → Reviewer → Approver)** inbox with Approve/Reject comments.
- **vs. `adjustments-runtime`:**
  - *Our strengths:* 100% model-agnostic across Credit Loss, CRE, PPNR, and custom internal Python models; real-time interactive curve shaping and live attribution waterfall instead of batch cycles.
  - *Where Moody's leads:* **Maker-Checker RBAC approval workflows**, structured qualitative overlay taxonomy + PDF/memo attachments, double-counting controls, and multi-scenario probability weighting for CECL/IFRS 9.

### 2.4 QRM, Wolters Kluwer OneSumX & Oracle OFSAA (OFSSTSA / PMF)
- **QRM (Quantitative Risk Management):** Industry benchmark for **ALM / PPNR / NII** dynamic balance-sheet simulation. Its UI centers on behavioral assumption curves (deposit decay betas, prepayment speeds, new-business volumes/spreads, rate-shock overrides) toggled cleanly between pure-model and management-adjusted strategic runs.
- **Wolters Kluwer OneSumX:** Tightly couples risk projections to **regulatory reporting schedules (FR Y-14A/Q)** with built-in cross-schedule consistency and accounting-identity validation so an overlay cannot break downstream filing integrity.
- **Oracle OFSAA (OFSSTSA + Process Modelling Framework):** Workflow-driven web grids and parameterized driver overrides with multi-level Maker-Checker sign-off feeding directly into **enterprise RWA, CET1, Tier 1, and Stress Capital Buffer (SCB)** impact dashboards.
- **Where they lead:** Enterprise **cross-model capital roll-up** (`PPNR − Provision → Pre-Tax Net Income → CET1 / SCB`), automated regulatory schedule reconciliation, and economic guardrail enforcement.

### 2.5 Enterprise FP&A Cube Benchmarks: Anaplan & Pigment *(UI/UX Reference)*
While built for FP&A rather than Fed CCAR exercises, two UX patterns from Anaplan and Pigment directly solve daily CCAR modeler frustrations:
- **Anaplan Breakback + Hold/Lock:** Editing an aggregate total pro-rates deltas down to leaves while **right-click Hold** freezes selected quarters or segments (visually shaded) so deltas redistribute *only* across unlocked cells.
- **Pigment Compare Scenarios:** A clean top-left multi-checkbox scenario selector aligns any $N$ scenarios/drafts side by side across charts and tables with automatic variance columns—no manual pivot re-wiring required.

---

## 3. Side-by-Side Feature Comparison Matrix

| Capability | `adjustments-runtime` *(Current Phase 1)* | SAS Risk Cirrus / Stratum | ActiveViam Atoti | Moody's ImpairmentStudio | OFSAA / OneSumX / QRM | Anaplan / Pigment |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Arbitrary Python / Docker Model Execution** | **Yes** (`adjust-sdk`, any lib) | Partial (SAS/Viya integration) | No (cube DSL) | Limited (opinionated) | No (vendor engines) | No (formula DSL) |
| **100% Dynamic Schema & Time Axes** | **Yes** (6 Arrow roles) | Moderate (configured) | **Yes** (cube schema) | Fixed / opinionated | Rigid regulatory schema | **Yes** (lists/blocks) |
| **Direct Visual Curve Shaping (Graph UI)** | **Yes** (SVG handles + shapers) | No (forms/grids) | No (pivots/charts) | No (forms/grids) | Partial (QRM curves) | Limited |
| **Keyboard / Grid Parity + Inline Math** | **Yes** (AG Grid + Precision Form) | **Yes** (grids) | **Yes** (pivots) | **Yes** (grids) | **Yes** (grids) | **Yes** (grids) |
| **Stateful Recursive Multi-Quarter Re-run** | **Yes** (full Python re-eval) | **Yes** (batch/CAS) | Limited (aggregations) | Batch | **Yes** (QRM/OFSAA) | Limited |
| **Top-Down Allocation (`pro_rata` / `equal` / `weight_col`) + Hold/Lock** | **Yes** (`pro_rata`, `equal`, `weight_col` + period locks) | **Proportional + Even** | Custom measures | **Yes** | **Yes** | **Breakback + Hold/Lock** |
| **Side-by-Side Multi-Draft / Branch Diff** | **Yes** (up to 2 drafts/commits vs. Base & Active) | **Yes** | **Best-in-class** | **Yes** | **Yes** | **Best-in-class** (Pigment) |
| **Interactive Hierarchy Tree Drill-Down** | **Yes** (collapsible parent/child AG Grid + DuckDB roll-ups) | **Yes** | **Yes** | **Yes** | **Yes** | **Yes** |
| **Economic Bounds & Auditor Pack Export** | **Yes** (Arrow `min_val`/`max_val`, Excel paste, SR 11-7 `.zip`) | **Yes** | Custom | **Yes** | **Yes** | Partial |
| **SR 11-7 Attribution Waterfall** | **Yes** (live cumulative bridge) | **Yes** | Custom widget | **Yes** | **Yes** | Custom chart |
| **Maker-Checker RBAC & Memo Attachments** | Planned (Phase 2) | **Yes** | Via custom app | **Best-in-class** | **Yes** | Basic workflow |
| **Scenario Probability Weighting (CECL/IFRS 9)** | Not yet | **Yes** | Custom measure | **Best-in-class** | **Yes** | Custom formula |
| **Cross-Model Capital / CET1 & FR Y-14 Roll-Up** | Not yet | **Yes** | Custom cube | Credit-focused | **Best-in-class** | No |
| **Open Lakehouse (Iceberg + Arrow + DuckDB)** | **Yes** (zero vendor lock-in) | No (CAS/SAS) | Partial (connectors) | No | No | No |
| **Zero-OS-Deps Reproducible Setup** | **Yes** (Pixi + CI verified) | No (enterprise deploy) | Enterprise JVM | SaaS / Enterprise | Enterprise | SaaS |

---

## 4. Open-Source Landscape Comparison

No single open-source project currently delivers a generic CCAR post-model adjustment runtime, but several strong open-source tools address adjacent layers—and several are **natural complements** to `adjustments-runtime`:

| Open-Source Tool | What It Excels At | What It Lacks for CCAR Adjustments | Relationship to `adjustments-runtime` |
| :--- | :--- | :--- | :--- |
| **[FINOS Perspective](https://perspective.finos.org/)** *(J.P. Morgan / FINOS)* | C++/WebAssembly streaming pivot grid & charts over Apache Arrow in the browser (handles millions of rows smoothly). | Read-only client transforms; no server write-back, no ordered rule stack, no Python model re-execution, no SR 11-7 commit ledger. | **Complementary UI option** — can plug in as a high-volume "Explorer" view for >100k cohort rows alongside AG Grid. |
| **[Cube.dev](https://cube.dev/) / [Apache Superset](https://superset.apache.org/) / DuckDB-WASM** | Headless SQL semantic layers, pre-aggregations, RBAC, and BI dashboards. | Built for read-only analytical SQL; cannot invoke stateful recursive Python models, perform top-down pro-rata breakback, or track ordered overlay stacks. | **Adjacent BI layer** — useful for downstream executive reporting over our published Iceberg tables. |
| **[Open-Source Risk Engine (ORE)](https://www.opensourceriskengine.org/) / OpenRisk / QuantLib** | Quantitative finance pricing, XVA, sensitivity, and risk calculation libraries (C++/Python). | Calculation engines only—no generic adjustment UI, no multi-model schema contract, no draft/commit governance runtime. | **Model plug-in candidate** — an ORE-backed Python model can plug straight into `adjust-sdk.AdjustmentModel`. |
| **[Hamilton](https://hamilton.dagworks.io/) / [Dagster](https://dagster.io/)** | Function/asset-level Python DAGs supporting mid-graph node overrides and selective downstream recomputation. | Pipeline orchestration frameworks without an interactive Curve Studio UI, Arrow pivot sidecar, or SR 11-7 workbench. | **Complementary model internal pattern** — model teams can structure their `evaluate()` entrypoint as a Hamilton DAG for partial recomputation. |
| **[Apache Iceberg Branching](https://iceberg.apache.org/docs/latest/branching/) / [Project Nessie](https://projectnessie.org/) / [lakeFS](https://lakefs.io/)** | Git-like zero-copy branching and tagging over lakehouse tables. | Storage-level versioning only; no UI or model execution runtime. | **Complementary Phase 2 persistence** — publish approved adjusted cubes onto named Iceberg branches (`ccar-2026-final`) for downstream consumers. |

---

## 5. Prioritized Improvement Ideas (Roadmap)

Synthesizing the strongest capabilities from SAS, Atoti, Moody's, QRM/OFSAA/OneSumX, and Anaplan/Pigment gives **12 concrete, high-leverage improvements** for `adjustments-runtime`:

### Phase 1.5 — High-Impact UX & Modeling Quick Wins *(Implemented, excluding Goal-Seek)*
1. **[Shipped] Side-by-Side Draft & Commit Comparison *(inspired by Atoti & Pigment)***
   - Multi-select **Compare** modal in Curve Studio overlays up to 2 saved Drafts or published Commits alongside *Base* and *Active Sandbox* on the Output Trajectory chart with a summary variance strip.
2. **[Shipped] Hold / Lock Cells & Allocation Modes *(inspired by Anaplan Breakback & SAS Summarize and Adjust)***
   - Period lock chips (and right-click/`L` key on SVG handles) freeze selected periods via `locked_scopes` so curve shapers and top-down overlays distribute 100% of deltas only across unlocked cells.
   - `AdjustmentRule.allocation` supports `"direct"`, `"pro_rata"`, `"equal"` (even split), and `"weight_col"` (proportional to any numeric weight column).
3. **[Shipped] Interactive Hierarchy Tree Drill-Down in AG Grid**
   - Collapsible parent/child tree rows (`▸` / `▾`, Expand/Collapse all) backed by parallel DuckDB weighted-average parent and child Arrow queries, plus one-click CSV matrix export.
4. **[Shipped] Excel / CSV Vector Paste & SR 11-7 Auditor Pack Export** *(Goal-Seek intentionally deferred)*
   - **Paste vector:** Paste tab/comma/newline vectors from Excel straight onto Curve Studio with live per-period preview (respecting locked periods and economic bounds).
   - **SR 11-7 Auditor Pack (`POST /api/sessions/{id}/export-pack`):** One-click `.zip` export bundling `audit_manifest.json`, `rules.json`, `attribution_waterfall.csv`, and `cohort_matrix.csv` pinned to Iceberg `snapshot_id` and `stack_hash`.
5. **[Shipped] Economic Guardrails & Bounds in Arrow Metadata *(inspired by OneSumX)***
   - `tag_field(..., min_val=..., max_val=...)` propagates through `SchemaManifest` to clamp `apply_rules_to_dataframe()`, SVG drag handles, keyboard nudges, vector paste, and Precision Form overrides.

### Phase 2 — Enterprise SR 11-7 Governance & Auditability
6. **Maker-Checker Approval Workflow & RBAC *(inspired by Moody's & OFSAA)***
   - Upgrade commit persistence to a governed state machine: `DRAFT → SUBMITTED_FOR_REVIEW → APPROVED / REJECTED → PUBLISHED`, enforcing separation of duties (the Maker who created a draft cannot approve it) and logging reviewer comments in `adj_audit_events`.
7. **Structured Overlay Taxonomy, Attachments & Double-Counting Check *(inspired by Moody's)***
   - Add structured metadata per rule/commit: `category` (`model_limitation`, `emerging_risk`, `policy_change`, `data_gap`, `macro_judgment`), `evidence_urls` / memo attachments, and an explicit `double_counting_verified` attestation required before submission.
8. **Scenario Probability Weighting *(inspired by Moody's CECL / IFRS 9)***
   - Allow configuring scenario weights (e.g., `Baseline 50% / Adverse 30% / Severely Adverse 20%`) across `role="scenario_axis"` to view live probability-weighted ECL alongside single-scenario CCAR stress views.
9. **Expressive Filter Predicates in `AdjustmentRule.scope` *(inspired by SAS Define Adjustment and Allocate)***
   - Support range and comparison expressions (`quarter BETWEEN 2 AND 5`, `fico_band != '720+'`, compound `AND/OR`) alongside exact `IN` lists so complex segment overlays stay concise and readable.

### Phase 2 / 3 — Platform Scale & Cross-Model Integration
10. **Enterprise Cross-Model Capital / CET1 Aggregator *(inspired by OFSAA & QRM)***
    - Add a top-level **Portfolio / Capital Summary** view combining published commits from Credit Loss (`retail_credit_9q`, `cre_stress_9q`) and Earnings (`ppnr_9q`) to compute live **Pre-Tax Net Income (`PPNR − Provision`)**, **RWA**, and **CET1 / Stress Capital Buffer (SCB)** impact.
11. **Iceberg Branch Write-Back & Optional Granular Raking *(inspired by SAS & Iceberg Branching)***
    - On commit approval, materialize the adjusted cohort Arrow table to a versioned **Apache Iceberg branch/tag** (and optionally kick off a lightweight PySpark raking job to allocate approved cohort multipliers back down to loan-level FR Y-14Q/A tables).
12. **Phase 2 OpenShift Sidecar + High-Volume Client Explorer *(inspired by Atoti & FINOS Perspective)***
    - Swap `InMemorySidecarEngine` behind `WorkerBackend` for the OCP Pod + Sidecar + Unix Domain Socket / Arrow Flight architecture (see [architecture.md](architecture.md#6-phase-2-openshift-ocp-blueprint)), and optionally expose a **FINOS Perspective** tab when exploring >100k cohort slices.
