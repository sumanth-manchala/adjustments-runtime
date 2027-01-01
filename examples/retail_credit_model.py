from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import pyarrow as pa

from adjust_sdk import (
    AdjustmentModel,
    AdjustmentRule,
    AggType,
    FieldRole,
    Persona,
    UnitType,
    apply_rules_to_dataframe,
    tag_field,
)

COHORT_KEYS = ["scenario", "product", "fico_band", "vintage", "region"]


class RetailCreditModel(AdjustmentModel):
    """9-quarter recursive Retail Credit Loss, Balance Runoff, ACL & Provision model."""

    model_id = "retail_credit_9q"
    display_name = "Retail Credit Loss (9Q Recursive)"
    description = (
        "Cohort-level PD/LGD/Prepay roll-forward across Auto, Mortgage, and Credit Card. "
        "PD tweaks cascade recursively into surviving balances, NCO, 4Q forward ACL, and Provision."
    )
    iceberg_table = "ccar.retail_credit_base"
    primary_metric = "nco"
    version = "2026.Q4"
    default_persona = Persona.RISK

    def describe(self) -> pa.Schema:
        return pa.schema([
            tag_field("scenario", pa.string(), role=FieldRole.SCENARIO_AXIS, label="Scenario", hierarchy="scenario"),
            tag_field("product", pa.string(), role=FieldRole.DIMENSION, label="Product", hierarchy="portfolio.product"),
            tag_field("fico_band", pa.string(), role=FieldRole.DIMENSION, label="FICO Band", hierarchy="credit.fico_band"),
            tag_field("vintage", pa.string(), role=FieldRole.DIMENSION, label="Vintage", hierarchy="cohort.vintage"),
            tag_field("region", pa.string(), role=FieldRole.DIMENSION, label="Region", hierarchy="geo.region"),
            tag_field("quarter", pa.int32(), role=FieldRole.TIME_AXIS, label="Quarter", primary=True),
            tag_field("projection_year", pa.string(), role=FieldRole.TIME_AXIS, label="Projection Year"),
            # Editable input assumptions (statistical rates restricted to Risk; NCO overlay shared)
            tag_field(
                "pd", pa.float64(), role=FieldRole.INPUT_METRIC, label="PD (Quarterly)",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="start_balance",
                min_val=0.0, max_val=0.99,
            ),
            tag_field(
                "lgd", pa.float64(), role=FieldRole.INPUT_METRIC, label="LGD",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="default_balance",
                min_val=0.0, max_val=1.0,
            ),
            tag_field(
                "prepay_rate", pa.float64(), role=FieldRole.INPUT_METRIC, label="Prepay Rate",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="start_balance",
                min_val=0.0, max_val=0.99,
            ),
            tag_field(
                "nco_overlay", pa.float64(), role=FieldRole.INPUT_METRIC, label="NCO Overlay ($M)",
                editable=True, editable_by=[Persona.RISK, Persona.FINANCE],
                unit=UnitType.USD, agg=AggType.SUM, weight_col="nco_weight",
                min_val=-200.0, max_val=200.0,
            ),
            # Computed output metrics (low-level runoff diagnostics visible to Risk only)
            tag_field(
                "start_balance", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Start Balance ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Balances", statement_order=1,
            ),
            tag_field(
                "default_balance", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Default Balance ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Balances", statement_order=2,
                visible_to=[Persona.RISK],
            ),
            tag_field(
                "prepay_balance", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Prepay Balance ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Balances", statement_order=3,
                visible_to=[Persona.RISK],
            ),
            tag_field(
                "end_balance", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="End Balance ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Balances", statement_order=4,
            ),
            tag_field(
                "nco", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Net Charge-Offs ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Credit Losses", statement_order=5,
                overlay_input="nco_overlay",
            ),
            tag_field(
                "acl", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Allowance / ACL ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Reserves & Provision", statement_order=6,
            ),
            tag_field(
                "provision", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Provision ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Summary", statement_order=7,
            ),
            # Internal helper columns preserved for downstream weighted allocation
            tag_field("nco_weight", pa.float64(), role=FieldRole.INTERNAL, label="Base NCO Weight"),
        ])

    def evaluate(
        self,
        base_table: pa.Table,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> pa.Table:
        df = base_table.to_pandas()
        df["quarter"] = df["quarter"].astype(np.int32)

        # Ensure baseline nco_weight exists for pro-rata allocation on zero-base overlays
        if "nco_weight" not in df.columns:
            df["nco_weight"] = (
                df["q0_balance"].astype(np.float64)
                * df["pd"].astype(np.float64)
                * df["lgd"].astype(np.float64)
                * df["calib_factor"].astype(np.float64)
            ).clip(lower=0.0)

        allowed = {"pd", "lgd", "prepay_rate", "nco_overlay"}
        weight_cols = {
            "pd": "q0_balance",
            "lgd": "q0_balance",
            "prepay_rate": "q0_balance",
            "nco_overlay": "nco_weight",
        }
        adj = apply_rules_to_dataframe(
            df,
            rules,
            allowed_metrics=allowed,
            weight_cols=weight_cols,
            bounds=self.metric_bounds(),
        )

        # Clip rates to valid economic bounds
        adj["pd"] = adj["pd"].clip(0.0, 0.99)
        adj["lgd"] = adj["lgd"].clip(0.0, 1.0)
        adj["prepay_rate"] = adj["prepay_rate"].clip(0.0, 0.99)

        # Deterministic sort so vectorized cohort roll-forward aligns cleanly across quarters 1..9
        adj = adj.sort_values([*COHORT_KEYS, "quarter"]).reset_index(drop=True)
        quarters = sorted(adj["quarter"].unique().tolist())
        n_q = len(quarters)
        n_cohorts = len(adj) // n_q

        # Reshape to (n_cohorts, n_q) for ultra-fast vectorized recursive waterfall
        q0_bal = adj["q0_balance"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)[:, 0]
        pd_mat = adj["pd"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)
        lgd_mat = adj["lgd"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)
        prepay_mat = adj["prepay_rate"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)
        orig_mat = adj["originations"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)
        calib_mat = adj["calib_factor"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)
        overlay_mat = adj["nco_overlay"].to_numpy(dtype=np.float64).reshape(n_cohorts, n_q)

        start_bal = np.zeros((n_cohorts, n_q), dtype=np.float64)
        def_bal = np.zeros((n_cohorts, n_q), dtype=np.float64)
        prep_bal = np.zeros((n_cohorts, n_q), dtype=np.float64)
        end_bal = np.zeros((n_cohorts, n_q), dtype=np.float64)
        nco_mat = np.zeros((n_cohorts, n_q), dtype=np.float64)

        perf = q0_bal.copy()
        for q_idx in range(n_q):
            start_bal[:, q_idx] = perf
            def_bal[:, q_idx] = perf * pd_mat[:, q_idx]
            prep_bal[:, q_idx] = (perf - def_bal[:, q_idx]) * prepay_mat[:, q_idx]
            nco_mat[:, q_idx] = def_bal[:, q_idx] * lgd_mat[:, q_idx] * calib_mat[:, q_idx] + overlay_mat[:, q_idx]
            perf = np.maximum(0.0, perf - def_bal[:, q_idx] - prep_bal[:, q_idx] + orig_mat[:, q_idx])
            end_bal[:, q_idx] = perf

        # 4-quarter forward loss reserve (ACL) and quarterly Provision
        acl_mat = np.zeros((n_cohorts, n_q), dtype=np.float64)
        prov_mat = np.zeros((n_cohorts, n_q), dtype=np.float64)

        # Initial Q0 ACL approximated as Q1..Q4 expected loss
        acl_prev = np.sum(nco_mat[:, : min(4, n_q)], axis=1)
        for q_idx in range(n_q):
            window = nco_mat[:, q_idx + 1 : min(q_idx + 5, n_q)]
            if window.shape[1] == 0:
                acl_q = nco_mat[:, -1] * 4.0
            elif window.shape[1] < 4:
                pad_val = nco_mat[:, -1]
                acl_q = np.sum(window, axis=1) + pad_val * (4 - window.shape[1])
            else:
                acl_q = np.sum(window, axis=1)
            acl_mat[:, q_idx] = acl_q
            prov_mat[:, q_idx] = nco_mat[:, q_idx] + (acl_q - acl_prev)
            acl_prev = acl_q

        out_df = pd.DataFrame({
            "scenario": adj["scenario"].astype(str),
            "product": adj["product"].astype(str),
            "fico_band": adj["fico_band"].astype(str),
            "vintage": adj["vintage"].astype(str),
            "region": adj["region"].astype(str),
            "quarter": adj["quarter"].astype(np.int32),
            "projection_year": adj["quarter"].astype(int).map(lambda q: f"Y{(q - 1) // 4 + 1}"),
            "pd": pd_mat.reshape(-1),
            "lgd": lgd_mat.reshape(-1),
            "prepay_rate": prepay_mat.reshape(-1),
            "nco_overlay": overlay_mat.reshape(-1),
            "start_balance": start_bal.reshape(-1),
            "default_balance": def_bal.reshape(-1),
            "prepay_balance": prep_bal.reshape(-1),
            "end_balance": end_bal.reshape(-1),
            "nco": nco_mat.reshape(-1),
            "acl": acl_mat.reshape(-1),
            "provision": prov_mat.reshape(-1),
            "nco_weight": adj["nco_weight"].to_numpy(dtype=np.float64),
        })

        schema = self.describe()
        return pa.Table.from_pandas(out_df, schema=schema, preserve_index=False)


def generate_retail_credit_base(seed: int = 42, scale: float = 1.0, pd_shift: float = 1.0) -> pa.Table:
    """Generate synthetic cohort-level PySpark output for 3 scenarios x 3 products x 3 FICO x 3 vintages x 4 regions x 9 quarters."""
    rng = np.random.default_rng(seed)
    scenarios = {"Baseline": 1.0, "Adverse": 1.85, "Severely Adverse": 3.10}
    products = {
        "Auto": {"bal": 45.0, "pd": 0.011, "lgd": 0.44, "prepay": 0.048, "orig": 0.055},
        "Mortgage": {"bal": 120.0, "pd": 0.0045, "lgd": 0.24, "prepay": 0.032, "orig": 0.028},
        "Credit Card": {"bal": 32.0, "pd": 0.021, "lgd": 0.78, "prepay": 0.095, "orig": 0.070},
    }
    ficos = {"<660": 1.9, "660-719": 1.0, "720+": 0.42}
    vintages = {"2023": 0.85, "2024": 1.05, "2025": 1.18}
    regions = ["West", "Midwest", "South", "Northeast"]
    q_shape = [0.82, 1.00, 1.22, 1.38, 1.34, 1.18, 1.04, 0.94, 0.86]

    rows: list[dict[str, Any]] = []
    for scen, scen_mult in scenarios.items():
        for prod, cfg in products.items():
            for fico, fico_mult in ficos.items():
                for vint, vint_mult in vintages.items():
                    for reg in regions:
                        reg_mult = float(rng.uniform(0.85, 1.20))
                        q0_bal = round(cfg["bal"] * scale * reg_mult * (0.7 if fico == "<660" else 1.1), 2)
                        calib = round(float(rng.uniform(0.98, 1.03)), 4)
                        for q in range(1, 10):
                            qm = q_shape[q - 1]
                            pd_val = min(0.28, cfg["pd"] * scen_mult * fico_mult * vint_mult * qm * pd_shift)
                            lgd_val = min(0.92, cfg["lgd"] * (1.0 + 0.08 * (scen_mult - 1.0) * (qm - 0.5)))
                            prepay_val = max(0.008, cfg["prepay"] * (1.0 - 0.14 * (scen_mult - 1.0)))
                            orig_val = q0_bal * cfg["orig"] * max(0.35, 1.0 - 0.12 * (scen_mult - 1.0))
                            rows.append({
                                "scenario": scen,
                                "product": prod,
                                "fico_band": fico,
                                "vintage": vint,
                                "region": reg,
                                "quarter": q,
                                "q0_balance": q0_bal,
                                "pd": round(pd_val, 6),
                                "lgd": round(lgd_val, 6),
                                "prepay_rate": round(prepay_val, 6),
                                "nco_overlay": 0.0,
                                "originations": round(orig_val, 4),
                                "calib_factor": calib,
                            })

    df = pd.DataFrame(rows)
    base_schema = pa.schema([
        pa.field("scenario", pa.string()),
        pa.field("product", pa.string()),
        pa.field("fico_band", pa.string()),
        pa.field("vintage", pa.string()),
        pa.field("region", pa.string()),
        pa.field("quarter", pa.int32()),
        pa.field("q0_balance", pa.float64()),
        pa.field("pd", pa.float64()),
        pa.field("lgd", pa.float64()),
        pa.field("prepay_rate", pa.float64()),
        pa.field("nco_overlay", pa.float64()),
        pa.field("originations", pa.float64()),
        pa.field("calib_factor", pa.float64()),
    ])
    return pa.Table.from_pandas(df, schema=base_schema, preserve_index=False)
