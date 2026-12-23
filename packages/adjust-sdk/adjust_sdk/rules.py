from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

OperationType = Literal["multiply", "add", "override"]
AllocationType = Literal["direct", "pro_rata"]


class AdjustmentRule(BaseModel):
    id: str
    name: str
    enabled: bool = True
    filters: dict[str, list[Any]] = Field(default_factory=dict)
    target_metric: str
    operation: OperationType
    value: float
    allocation: AllocationType = "direct"
    rationale: str = ""


def canonical_rules_hash(rules: list[AdjustmentRule]) -> str:
    """Deterministic SHA-256 prefix over enabled rules in execution order."""
    enabled_payload = [
        {
            "filters": {k: sorted(v, key=lambda x: str(x)) for k, v in sorted(r.filters.items())},
            "target_metric": r.target_metric,
            "operation": r.operation,
            "value": float(r.value),
            "allocation": r.allocation,
        }
        for r in rules
        if r.enabled
    ]
    blob = json.dumps(enabled_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()[:16]


def _coerce_filter_values(series: pd.Series, values: list[Any]) -> list[Any]:
    if pd.api.types.is_integer_dtype(series.dtype):
        out = []
        for v in values:
            try:
                out.append(int(v))
            except (TypeError, ValueError):
                out.append(v)
        return out
    if pd.api.types.is_float_dtype(series.dtype):
        out = []
        for v in values:
            try:
                out.append(float(v))
            except (TypeError, ValueError):
                out.append(v)
        return out
    return [str(v) for v in values]


def _build_mask(df: pd.DataFrame, filters: dict[str, list[Any]]) -> pd.Series:
    mask = pd.Series(True, index=df.index)
    for col, values in filters.items():
        if not values:
            continue
        if col not in df.columns:
            raise ValueError(f"Unknown filter column '{col}'")
        coerced = _coerce_filter_values(df[col], values)
        if pd.api.types.is_string_dtype(df[col].dtype) or df[col].dtype == object:
            mask &= df[col].astype(str).isin(coerced)
        else:
            mask &= df[col].isin(coerced)
    return mask


def apply_rules_to_dataframe(
    df: pd.DataFrame,
    rules: list[AdjustmentRule],
    allowed_metrics: set[str],
    weight_cols: dict[str, str] | None = None,
) -> pd.DataFrame:
    """Apply ordered adjustment rules onto a copy of df."""
    result = df.copy()
    weight_cols = weight_cols or {}

    for rule in rules:
        if not rule.enabled:
            continue
        if rule.target_metric not in allowed_metrics:
            raise ValueError(
                f"Metric '{rule.target_metric}' is not editable. Allowed: {sorted(allowed_metrics)}"
            )
        if rule.target_metric not in result.columns:
            raise ValueError(f"Target metric column '{rule.target_metric}' not found in dataset")

        mask = _build_mask(result, rule.filters)
        if not mask.any():
            continue

        col = rule.target_metric
        result[col] = result[col].astype(np.float64)

        if rule.operation == "multiply":
            result.loc[mask, col] = result.loc[mask, col] * float(rule.value)
        elif rule.operation == "override":
            result.loc[mask, col] = float(rule.value)
        elif rule.operation == "add":
            if rule.allocation == "direct":
                result.loc[mask, col] = result.loc[mask, col] + float(rule.value)
            elif rule.allocation == "pro_rata":
                current_abs = result.loc[mask, col].abs()
                if current_abs.sum() > 0:
                    weights = current_abs / current_abs.sum()
                else:
                    w_col = weight_cols.get(col)
                    if w_col and w_col in result.columns:
                        w_series = result.loc[mask, w_col].astype(np.float64).clip(lower=0.0)
                        if w_series.sum() > 0:
                            weights = w_series / w_series.sum()
                        else:
                            weights = pd.Series(1.0 / mask.sum(), index=result.index[mask])
                    else:
                        weights = pd.Series(1.0 / mask.sum(), index=result.index[mask])
                result.loc[mask, col] = result.loc[mask, col] + (weights * float(rule.value))
            else:
                raise ValueError(f"Unsupported allocation mode '{rule.allocation}'")
        else:
            raise ValueError(f"Unsupported operation '{rule.operation}'")

    return result
