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
    PolarityType,
    UnitType,
    apply_rules_to_dataframe,
    tag_field,
)


class PpnrModel(AdjustmentModel):
    """9-quarter Pre-Provision Net Revenue (PPNR) model.

    Models the earnings side of CCAR / DFAST:
      PPNR = Net Interest Income (NII) + Non-Interest Income (Fees) - Non-Interest Expense (OpEx)

    Demonstrates polarity-aware metrics (`higher_is_better` for NII/Fees/PPNR,
    `higher_is_worse` for Deposit Beta and OpEx).
    """

    model_id = "ppnr_9q"
    display_name = "PPNR — Pre-Provision Net Revenue (9Q)"
    description = (
        "Business-line revenue and expense projection across NII, fee income, and operating expenses. "
        "Supports Deposit Beta, Loan Yield, Fee Multiplier, and top-down OpEx/OpRisk overlays."
    )
    iceberg_table = "ccar.ppnr_base"
    primary_metric = "ppnr"
    version = "2026.Q4"
    default_persona = Persona.FINANCE

    def describe(self) -> pa.Schema:
        return pa.schema([
            tag_field("scenario", pa.string(), role=FieldRole.SCENARIO_AXIS, label="Scenario", hierarchy="scenario"),
            tag_field("business_line", pa.string(), role=FieldRole.DIMENSION, label="Business Line", hierarchy="org.business_line"),
            tag_field("legal_entity", pa.string(), role=FieldRole.DIMENSION, label="Legal Entity", hierarchy="org.legal_entity"),
            tag_field("product_line", pa.string(), role=FieldRole.DIMENSION, label="Product Line", hierarchy="org.product_line"),
            tag_field("quarter", pa.int32(), role=FieldRole.TIME_AXIS, label="Quarter", primary=True),
            tag_field("projection_year", pa.string(), role=FieldRole.TIME_AXIS, label="Projection Year"),
            # Editable input metrics
            tag_field(
                "deposit_beta", pa.float64(), role=FieldRole.INPUT_METRIC, label="Deposit Beta",
                editable=True, editable_by=[Persona.RISK, Persona.FINANCE],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="deposit_balance",
                polarity=PolarityType.HIGHER_IS_WORSE, min_val=0.0, max_val=1.0,
            ),
            tag_field(
                "loan_yield", pa.float64(), role=FieldRole.INPUT_METRIC, label="Loan Yield (Ann.)",
                editable=True, editable_by=[Persona.RISK, Persona.FINANCE],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="earning_assets",
                polarity=PolarityType.HIGHER_IS_BETTER, min_val=0.0, max_val=0.30,
            ),
            tag_field(
                "fee_multiplier", pa.float64(), role=FieldRole.INPUT_METRIC, label="Fee Income Multiplier",
                editable=True, editable_by=[Persona.FINANCE],
                unit=UnitType.RATIO, agg=AggType.WEIGHTED_AVG, weight_col="base_fee_income",
                polarity=PolarityType.HIGHER_IS_BETTER, min_val=0.25, max_val=2.50,
            ),
            tag_field(
                "opex_overlay", pa.float64(), role=FieldRole.INPUT_METRIC, label="OpEx Overlay ($M)",
                editable=True, editable_by=[Persona.RISK, Persona.FINANCE],
                unit=UnitType.USD, agg=AggType.SUM, weight_col="opex_weight",
                polarity=PolarityType.HIGHER_IS_WORSE, min_val=-250.0, max_val=250.0,
            ),
            # Output metrics (earnings side: higher NII/Fees/PPNR = favorable)
            tag_field(
                "nii", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Net Interest Income ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_BETTER,
                statement_group="Revenue", statement_order=1,
            ),
            tag_field(
                "non_interest_income", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Non-Interest Income ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_BETTER,
                statement_group="Revenue", statement_order=2,
            ),
            tag_field(
                "non_interest_expense", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Non-Interest Expense ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_WORSE,
                statement_group="Expense", statement_order=3, overlay_input="opex_overlay",
            ),
            tag_field(
                "ppnr", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="PPNR ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_BETTER,
                statement_group="Summary", statement_order=4,
            ),
            tag_field(
                "earning_assets", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Earning Assets ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_BETTER,
                statement_group="Balance Sheet", statement_order=5,
            ),
            tag_field(
                "deposit_balance", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Deposits ($M)",
                unit=UnitType.USD, agg=AggType.SUM, polarity=PolarityType.HIGHER_IS_BETTER,
                statement_group="Balance Sheet", statement_order=6,
            ),
            # Internal helper columns preserved for exact weighting & pro-rata allocation
            tag_field("base_fee_income", pa.float64(), role=FieldRole.INTERNAL, label="Base Fee Income"),
            tag_field("opex_weight", pa.float64(), role=FieldRole.INTERNAL, label="OpEx Weight"),
        ])

    def evaluate(
        self,
        base_table: pa.Table,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> pa.Table:
        df = base_table.to_pandas()
        df["quarter"] = df["quarter"].astype(np.int32)
        if "opex_weight" not in df.columns:
            df["opex_weight"] = df["base_opex"].astype(np.float64).clip(lower=0.0)

        allowed = {"deposit_beta", "loan_yield", "fee_multiplier", "opex_overlay"}
        weight_cols = {
            "deposit_beta": "deposit_balance",
            "loan_yield": "earning_assets",
            "fee_multiplier": "base_fee_income",
            "opex_overlay": "opex_weight",
        }
        adj = apply_rules_to_dataframe(
            df,
            rules,
            allowed_metrics=allowed,
            weight_cols=weight_cols,
            bounds=self.metric_bounds(),
        )

        deposit_beta = adj["deposit_beta"].clip(0.0, 1.0).to_numpy(dtype=np.float64)
        loan_yield = adj["loan_yield"].clip(0.0, 0.30).to_numpy(dtype=np.float64)
        fee_mult = adj["fee_multiplier"].clip(0.25, 2.50).to_numpy(dtype=np.float64)
        opex_overlay = adj["opex_overlay"].to_numpy(dtype=np.float64)

        earning_assets = adj["earning_assets"].to_numpy(dtype=np.float64)
        deposit_balance = adj["deposit_balance"].to_numpy(dtype=np.float64)
        base_dep_rate = adj["base_deposit_rate"].to_numpy(dtype=np.float64)
        rate_shock = adj["rate_shock"].to_numpy(dtype=np.float64)
        base_fee = adj["base_fee_income"].to_numpy(dtype=np.float64)
        base_opex = adj["base_opex"].to_numpy(dtype=np.float64)

        eff_dep_rate = np.clip(base_dep_rate + deposit_beta * rate_shock, 0.0, 0.20)
        nii = (earning_assets * loan_yield - deposit_balance * eff_dep_rate) / 4.0
        non_interest_income = base_fee * fee_mult
        non_interest_expense = base_opex + opex_overlay
        ppnr = nii + non_interest_income - non_interest_expense

        out_df = pd.DataFrame({
            "scenario": adj["scenario"].astype(str),
            "business_line": adj["business_line"].astype(str),
            "legal_entity": adj["legal_entity"].astype(str),
            "product_line": adj["product_line"].astype(str),
            "quarter": adj["quarter"].astype(np.int32),
            "projection_year": adj["quarter"].astype(int).map(lambda q: f"Y{(q - 1) // 4 + 1}"),
            "deposit_beta": deposit_beta,
            "loan_yield": loan_yield,
            "fee_multiplier": fee_mult,
            "opex_overlay": opex_overlay,
            "earning_assets": earning_assets,
            "deposit_balance": deposit_balance,
            "nii": nii,
            "non_interest_income": non_interest_income,
            "non_interest_expense": non_interest_expense,
            "ppnr": ppnr,
            "base_fee_income": base_fee,
            "opex_weight": adj["opex_weight"].to_numpy(dtype=np.float64),
        })
        return pa.Table.from_pandas(out_df, schema=self.describe(), preserve_index=False)


def generate_ppnr_base(seed: int = 77, scale: float = 1.0, rate_shift: float = 1.0) -> pa.Table:
    """Generate synthetic quarterly PPNR cohorts across 3 scenarios x 4 LOBs x 2 entities x 3 product lines x 9Q."""
    rng = np.random.default_rng(seed)
    scenarios = {
        "Baseline": {"fee": 1.00, "opex": 1.00, "yield_adj": 0.0, "shock": 0.015, "growth": 1.01},
        "Adverse": {"fee": 0.86, "opex": 1.03, "yield_adj": -0.004, "shock": 0.025, "growth": 0.995},
        "Severely Adverse": {"fee": 0.72, "opex": 1.07, "yield_adj": -0.009, "shock": 0.036, "growth": 0.982},
    }
    lobs = {
        "Consumer Banking": {"assets": 1950.0, "deps": 2400.0, "yield": 0.062, "beta": 0.34, "fee": 36.0, "opex": 44.0},
        "Commercial Banking": {"assets": 2250.0, "deps": 1800.0, "yield": 0.066, "beta": 0.46, "fee": 28.0, "opex": 33.0},
        "Wealth & Asset Mgmt": {"assets": 680.0, "deps": 920.0, "yield": 0.054, "beta": 0.52, "fee": 52.0, "opex": 38.0},
        "Investment Banking": {"assets": 540.0, "deps": 420.0, "yield": 0.058, "beta": 0.58, "fee": 68.0, "opex": 49.0},
    }
    entities = {"US Bank NA": 1.18, "HoldCo Markets": 0.78}
    products = {
        "Deposits & Lending": {"a": 1.25, "f": 0.65, "o": 0.95},
        "Cards & Payments": {"a": 0.85, "f": 1.15, "o": 1.00},
        "Advisory & Trading": {"a": 0.55, "f": 1.45, "o": 1.10},
    }
    q_rate_curve = [0.75, 0.92, 1.12, 1.24, 1.18, 1.04, 0.94, 0.88, 0.84]

    rows: list[dict[str, Any]] = []
    for scen, sc in scenarios.items():
        for lob, cfg in lobs.items():
            for ent, em in entities.items():
                for prod, pm in products.items():
                    vol_jitter = float(rng.uniform(0.90, 1.12))
                    for q in range(1, 10):
                        qm = q_rate_curve[q - 1]
                        growth = sc["growth"] ** (q - 1)
                        assets = cfg["assets"] * scale * em * pm["a"] * vol_jitter * growth
                        deps = cfg["deps"] * scale * em * pm["a"] * vol_jitter * (growth * 0.995)
                        loan_yield = max(0.025, cfg["yield"] + sc["yield_adj"] * qm)
                        beta = min(0.92, cfg["beta"] * (0.94 + 0.14 * qm) * rate_shift)
                        shock = sc["shock"] * qm * rate_shift
                        fee = cfg["fee"] * scale * em * pm["f"] * sc["fee"] * (1.0 - 0.06 * (qm - 0.9))
                        opex = cfg["opex"] * scale * em * pm["o"] * sc["opex"] * (1.0 + 0.008 * (q - 1))
                        rows.append({
                            "scenario": scen,
                            "business_line": lob,
                            "legal_entity": ent,
                            "product_line": prod,
                            "quarter": q,
                            "earning_assets": round(assets, 2),
                            "deposit_balance": round(deps, 2),
                            "loan_yield": round(loan_yield, 6),
                            "deposit_beta": round(beta, 6),
                            "base_deposit_rate": 0.008,
                            "rate_shock": round(shock, 6),
                            "fee_multiplier": 1.0,
                            "base_fee_income": round(fee, 3),
                            "base_opex": round(opex, 3),
                            "opex_overlay": 0.0,
                        })

    df = pd.DataFrame(rows)
    base_schema = pa.schema([
        pa.field("scenario", pa.string()),
        pa.field("business_line", pa.string()),
        pa.field("legal_entity", pa.string()),
        pa.field("product_line", pa.string()),
        pa.field("quarter", pa.int32()),
        pa.field("earning_assets", pa.float64()),
        pa.field("deposit_balance", pa.float64()),
        pa.field("loan_yield", pa.float64()),
        pa.field("deposit_beta", pa.float64()),
        pa.field("base_deposit_rate", pa.float64()),
        pa.field("rate_shock", pa.float64()),
        pa.field("fee_multiplier", pa.float64()),
        pa.field("base_fee_income", pa.float64()),
        pa.field("base_opex", pa.float64()),
        pa.field("opex_overlay", pa.float64()),
    ])
    return pa.Table.from_pandas(df, schema=base_schema, preserve_index=False)
