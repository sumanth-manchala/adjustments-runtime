from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

OperationType = Literal["multiply", "add", "override"]
AllocationType = Literal["direct", "pro_rata", "equal", "weight_col"]


class AdjustmentRule(BaseModel):
    id: str
    name: str
    enabled: bool = True
    filters: dict[str, list[Any]] = Field(default_factory=dict)
    locked_scopes: list[dict[str, list[Any]]] = Field(default_factory=list)
    target_metric: str
    operation: OperationType
    value: float
    allocation: AllocationType = "direct"
    weight_col: str | None = None
    rationale: str = ""


def canonical_rules_hash(rules: list[AdjustmentRule]) -> str:
    """Deterministic SHA-256 prefix over enabled rules in execution order."""
    enabled_payload: list[dict[str, Any]] = []
    for r in rules:
        if not r.enabled:
            continue
        item: dict[str, Any] = {
            "filters": {k: sorted(v, key=lambda x: str(x)) for k, v in sorted(r.filters.items())},
            "target_metric": r.target_metric,
            "operation": r.operation,
            "value": float(r.value),
            "allocation": r.allocation,
        }
        if r.locked_scopes:
            norm_locks = [
                {k: sorted(v, key=lambda x: str(x)) for k, v in sorted(scope.items()) if v}
                for scope in r.locked_scopes
            ]
            norm_locks = [s for s in norm_locks if s]
            if norm_locks:
                norm_locks.sort(key=lambda s: json.dumps(s, sort_keys=True, separators=(",", ":")))
                item["locked_scopes"] = norm_locks
        if r.weight_col is not None:
            item["weight_col"] = r.weight_col
        enabled_payload.append(item)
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
    bounds: dict[str, tuple[float | None, float | None]] | None = None,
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
        for lock_scope in rule.locked_scopes:
            if lock_scope and any(v for v in lock_scope.values()):
                lock_mask = _build_mask(result, lock_scope)
                mask = mask & ~lock_mask
        if not mask.any():
            continue

        col = rule.target_metric
        result[col] = result[col].astype(np.float64)

        if rule.operation == "multiply":
            result.loc[mask, col] = result.loc[mask, col] * float(rule.value)
        elif rule.operation == "override":
            result.loc[mask, col] = float(rule.value)
        elif rule.operation == "add":
            n_unlocked = float(mask.sum())
            if rule.allocation == "direct":
                result.loc[mask, col] = result.loc[mask, col] + float(rule.value)
            elif rule.allocation == "equal":
                result.loc[mask, col] = result.loc[mask, col] + (float(rule.value) / n_unlocked)
            elif rule.allocation == "weight_col":
                w_col = rule.weight_col or weight_cols.get(col)
                if w_col and w_col in result.columns:
                    w_series = result.loc[mask, w_col].astype(np.float64).clip(lower=0.0)
                    w_sum = float(w_series.sum())
                    if w_sum > 0.0:
                        weights = w_series / w_sum
                    else:
                        weights = pd.Series(1.0 / n_unlocked, index=result.index[mask])
                else:
                    weights = pd.Series(1.0 / n_unlocked, index=result.index[mask])
                result.loc[mask, col] = result.loc[mask, col] + (weights * float(rule.value))
            elif rule.allocation == "pro_rata":
                current_abs = result.loc[mask, col].abs()
                cur_sum = float(current_abs.sum())
                if cur_sum > 0.0:
                    weights = current_abs / cur_sum
                else:
                    w_col = rule.weight_col or weight_cols.get(col)
                    if w_col and w_col in result.columns:
                        w_series = result.loc[mask, w_col].astype(np.float64).clip(lower=0.0)
                        w_sum = float(w_series.sum())
                        if w_sum > 0.0:
                            weights = w_series / w_sum
                        else:
                            weights = pd.Series(1.0 / n_unlocked, index=result.index[mask])
                    else:
                        weights = pd.Series(1.0 / n_unlocked, index=result.index[mask])
                result.loc[mask, col] = result.loc[mask, col] + (weights * float(rule.value))
            else:
                raise ValueError(f"Unsupported allocation mode '{rule.allocation}'")
        else:
            raise ValueError(f"Unsupported operation '{rule.operation}'")

        if bounds and col in bounds:
            lo, hi = bounds[col]
            if lo is not None or hi is not None:
                result.loc[mask, col] = result.loc[mask, col].clip(lower=lo, upper=hi)

    return result
