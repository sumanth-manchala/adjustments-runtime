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


class CreLossModel(AdjustmentModel):
    """9-quarter Commercial Real Estate stress loss & RWA impact model.

    Uses completely different dimensions and metrics from RetailCreditModel
    to verify the runtime and UI are 100% schema-driven and generic.
    """

    model_id = "cre_stress_9q"
    display_name = "Commercial Real Estate Stress (9Q)"
    description = (
        "CRE portfolio stress model across Property Type, Metro Tier, and LTV Bucket. "
        "Supports PD, LGD, NOI haircut sensitivity (flows into effective LGD), and loss overlays."
    )
    iceberg_table = "ccar.cre_stress_base"
    primary_metric = "expected_loss"
    version = "2026.Q4"
    default_persona = Persona.RISK

    def describe(self) -> pa.Schema:
        return pa.schema([
            tag_field("macro_scenario", pa.string(), role=FieldRole.SCENARIO_AXIS, label="Macro Scenario", hierarchy="scenario"),
            tag_field("property_type", pa.string(), role=FieldRole.DIMENSION, label="Property Type", hierarchy="cre.property_type"),
            tag_field("metro_tier", pa.string(), role=FieldRole.DIMENSION, label="Metro Tier", hierarchy="cre.metro_tier"),
            tag_field("ltv_bucket", pa.string(), role=FieldRole.DIMENSION, label="LTV Bucket", hierarchy="credit.ltv_bucket"),
            tag_field("quarter", pa.int32(), role=FieldRole.TIME_AXIS, label="Quarter", primary=True),
            # Editable input metrics (statistical inputs restricted to Risk; loss overlay shared)
            tag_field(
                "pd", pa.float64(), role=FieldRole.INPUT_METRIC, label="PD (Quarterly)",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="ead",
                min_val=0.0, max_val=0.95,
            ),
            tag_field(
                "lgd", pa.float64(), role=FieldRole.INPUT_METRIC, label="Base LGD",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="default_ead",
                min_val=0.0, max_val=0.95,
            ),
            tag_field(
                "noi_haircut", pa.float64(), role=FieldRole.INPUT_METRIC, label="NOI Haircut",
                editable=True, editable_by=[Persona.RISK],
                unit=UnitType.PCT, agg=AggType.WEIGHTED_AVG, weight_col="ead",
                min_val=0.0, max_val=0.90,
            ),
            tag_field(
                "loss_overlay", pa.float64(), role=FieldRole.INPUT_METRIC, label="Loss Overlay ($M)",
                editable=True, editable_by=[Persona.RISK, Persona.FINANCE],
                unit=UnitType.USD, agg=AggType.SUM, weight_col="el_weight",
                min_val=-200.0, max_val=200.0,
            ),
            # Computed output metrics
            tag_field(
                "ead", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Exposure at Default ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Exposure", statement_order=1,
            ),
            tag_field(
                "default_ead", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Defaulted EAD ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Exposure", statement_order=2,
                visible_to=[Persona.RISK],
            ),
            tag_field(
                "expected_loss", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="Expected Loss ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Credit Losses", statement_order=3,
                overlay_input="loss_overlay",
            ),
            tag_field(
                "rwa_impact", pa.float64(), role=FieldRole.OUTPUT_METRIC, label="RWA Impact ($M)",
                unit=UnitType.USD, agg=AggType.SUM, statement_group="Summary", statement_order=4,
            ),
            tag_field("el_weight", pa.float64(), role=FieldRole.INTERNAL, label="Base EL Weight"),
        ])

    def evaluate(
        self,
        base_table: pa.Table,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> pa.Table:
        df = base_table.to_pandas()
        df["quarter"] = df["quarter"].astype(np.int32)

        if "el_weight" not in df.columns:
            lgd_eff_base = (df["lgd"].astype(np.float64) + 0.35 * df["noi_haircut"].astype(np.float64)).clip(0.0, 0.95)
            df["el_weight"] = (df["ead"].astype(np.float64) * df["pd"].astype(np.float64) * lgd_eff_base).clip(lower=0.0)

        allowed = {"pd", "lgd", "noi_haircut", "loss_overlay"}
        weight_cols = {
            "pd": "ead",
            "lgd": "ead",
            "noi_haircut": "ead",
            "loss_overlay": "el_weight",
        }
        adj = apply_rules_to_dataframe(
            df,
            rules,
            allowed_metrics=allowed,
            weight_cols=weight_cols,
            bounds=self.metric_bounds(),
        )

        pd_col = adj["pd"].clip(0.0, 0.95).to_numpy(dtype=np.float64)
        lgd_base = adj["lgd"].clip(0.0, 0.95).to_numpy(dtype=np.float64)
        noi_hc = adj["noi_haircut"].clip(0.0, 0.90).to_numpy(dtype=np.float64)
        ead = adj["ead"].to_numpy(dtype=np.float64)
        overlay = adj["loss_overlay"].to_numpy(dtype=np.float64)

        lgd_eff = np.clip(lgd_base + 0.35 * noi_hc, 0.0, 0.95)
        default_ead = ead * pd_col
        expected_loss = default_ead * lgd_eff + overlay
        rwa_impact = expected_loss * 12.5 * 0.45

        out_df = pd.DataFrame({
            "macro_scenario": adj["macro_scenario"].astype(str),
            "property_type": adj["property_type"].astype(str),
            "metro_tier": adj["metro_tier"].astype(str),
            "ltv_bucket": adj["ltv_bucket"].astype(str),
            "quarter": adj["quarter"].astype(np.int32),
            "pd": pd_col,
            "lgd": lgd_base,
            "noi_haircut": noi_hc,
            "loss_overlay": overlay,
            "ead": ead,
            "default_ead": default_ead,
            "expected_loss": expected_loss,
            "rwa_impact": rwa_impact,
            "el_weight": adj["el_weight"].to_numpy(dtype=np.float64),
        })
        return pa.Table.from_pandas(out_df, schema=self.describe(), preserve_index=False)


def generate_cre_base(seed: int = 99, scale: float = 1.0, noi_shift: float = 1.0) -> pa.Table:
    """Generate synthetic CRE cohort data."""
    rng = np.random.default_rng(seed)
    scenarios = {"Baseline": 1.0, "Adverse": 1.9, "Severely Adverse": 3.4}
    props = {
        "Office": {"ead": 320.0, "pd": 0.016, "lgd": 0.38, "noi": 0.14},
        "Multifamily": {"ead": 410.0, "pd": 0.008, "lgd": 0.25, "noi": 0.08},
        "Retail": {"ead": 210.0, "pd": 0.013, "lgd": 0.33, "noi": 0.11},
        "Industrial": {"ead": 280.0, "pd": 0.006, "lgd": 0.22, "noi": 0.06},
    }
    metros = {"Gateway": 1.15, "Secondary": 0.90}
    ltvs = {"<60%": 0.45, "60-75%": 1.0, ">75%": 1.85}
    q_shape = [0.78, 0.96, 1.20, 1.35, 1.40, 1.24, 1.08, 0.92, 0.80]

    rows: list[dict[str, Any]] = []
    for scen, sm in scenarios.items():
        for prop, cfg in props.items():
            for metro, mm in metros.items():
                for ltv, lm in ltvs.items():
                    base_ead = cfg["ead"] * scale * mm * float(rng.uniform(0.85, 1.15))
                    for q in range(1, 10):
                        qm = q_shape[q - 1]
                        ead_q = base_ead * (1.0 - 0.015 * (q - 1))
                        pd_q = min(0.30, cfg["pd"] * sm * lm * qm)
                        lgd_q = min(0.85, cfg["lgd"] * (1.0 + 0.09 * (sm - 1.0)))
                        noi_q = min(0.55, cfg["noi"] * sm * qm * noi_shift * 0.55)
                        rows.append({
                            "macro_scenario": scen,
                            "property_type": prop,
                            "metro_tier": metro,
                            "ltv_bucket": ltv,
                            "quarter": q,
                            "ead": round(ead_q, 2),
                            "pd": round(pd_q, 6),
                            "lgd": round(lgd_q, 6),
                            "noi_haircut": round(noi_q, 6),
                            "loss_overlay": 0.0,
                        })

    df = pd.DataFrame(rows)
    base_schema = pa.schema([
        pa.field("macro_scenario", pa.string()),
        pa.field("property_type", pa.string()),
        pa.field("metro_tier", pa.string()),
        pa.field("ltv_bucket", pa.string()),
        pa.field("quarter", pa.int32()),
        pa.field("ead", pa.float64()),
        pa.field("pd", pa.float64()),
        pa.field("lgd", pa.float64()),
        pa.field("noi_haircut", pa.float64()),
        pa.field("loss_overlay", pa.float64()),
    ])
    return pa.Table.from_pandas(df, schema=base_schema, preserve_index=False)
