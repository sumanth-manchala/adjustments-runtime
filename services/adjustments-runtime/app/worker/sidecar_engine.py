from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any

import duckdb
import pyarrow as pa

from adjust_sdk import (
    AdjustmentModel,
    AdjustmentRule,
    ColumnMeta,
    SchemaManifest,
    canonical_rules_hash,
)
from app.worker.protocol import EvalResult


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


class InMemorySidecarEngine:
    """In-memory simulation of the Phase 2 OCP Platform Sidecar container.

    Holds:
      - Immutable base Arrow table loaded once from an Iceberg snapshot
      - Evaluated baseline output Arrow table
      - Bounded LRU cache of adjusted output Arrow tables keyed by stack_hash
      - Zero-copy DuckDB pivot / rollup / weighted-average query engine
      - Layer-by-layer SR 11-7 attribution waterfall computer
    """

    def __init__(self, model: AdjustmentModel, base_table: pa.Table, lru_maxsize: int = 32) -> None:
        self.model = model
        self.base_table = base_table
        self.manifest: SchemaManifest = model.manifest()
        self.lru_maxsize = max(2, lru_maxsize)
        self._lock = threading.Lock()
        self._cache: OrderedDict[str, pa.Table] = OrderedDict()

        self.base_hash = canonical_rules_hash([])
        self.base_output: pa.Table = self.model.evaluate(self.base_table, [])
        self._cache[self.base_hash] = self.base_output
        self._dimension_values: dict[str, list[Any]] = self._extract_dimension_values()

    def _extract_dimension_values(self) -> dict[str, list[Any]]:
        con = duckdb.connect()
        try:
            con.register("base_tbl", self.base_output)
            out: dict[str, list[Any]] = {}
            cols: list[ColumnMeta] = []
            if self.manifest.scenario_axis is not None:
                cols.append(self.manifest.scenario_axis)
            cols.extend(self.manifest.dimensions)
            cols.extend(self.manifest.time_axes)
            seen: set[str] = set()
            for col in cols:
                if col.name in seen:
                    continue
                seen.add(col.name)
                ident = _quote_ident(col.name)
                rows = con.execute(
                    f"SELECT DISTINCT {ident} FROM base_tbl WHERE {ident} IS NOT NULL ORDER BY {ident}"
                ).fetchall()
                is_int = col.dtype.startswith(("int", "uint"))
                vals = [int(r[0]) if is_int else r[0] for r in rows]
                out[col.name] = vals
            return out
        finally:
            con.close()

    @property
    def dimension_values(self) -> dict[str, list[Any]]:
        return self._dimension_values

    @property
    def row_count(self) -> int:
        return self.base_output.num_rows

    def evaluate(
        self,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> EvalResult:
        stack_hash = canonical_rules_hash(rules)
        with self._lock:
            if stack_hash in self._cache:
                tbl = self._cache.pop(stack_hash)
                self._cache[stack_hash] = tbl
                return EvalResult(stack_hash=stack_hash, elapsed_ms=0.1, cache_hit=True, row_count=tbl.num_rows)

        start = time.perf_counter()
        result_tbl = self.model.evaluate(self.base_table, rules, params=params)
        elapsed_ms = (time.perf_counter() - start) * 1000.0

        with self._lock:
            self._cache[stack_hash] = result_tbl
            self._cache.move_to_end(stack_hash)
            while len(self._cache) > self.lru_maxsize:
                # Keep base_hash pinned if possible
                evict_key = next((k for k in self._cache.keys() if k != self.base_hash), None)
                if evict_key is None:
                    break
                del self._cache[evict_key]

        return EvalResult(
            stack_hash=stack_hash,
            elapsed_ms=round(elapsed_ms, 2),
            cache_hit=False,
            row_count=result_tbl.num_rows,
        )

    def _get_cached(self, stack_hash: str) -> pa.Table:
        with self._lock:
            if stack_hash not in self._cache:
                raise KeyError(f"stack_hash '{stack_hash}' not in worker cache; call /evaluate first")
            tbl = self._cache.pop(stack_hash)
            self._cache[stack_hash] = tbl
            return tbl

    def _validate_col(self, col: str) -> ColumnMeta:
        meta = self.manifest.columns.get(col)
        if meta is None:
            raise ValueError(f"Unknown column '{col}' for model '{self.model.model_id}'")
        return meta

    def _agg_expr(self, meta: ColumnMeta) -> str:
        ident = _quote_ident(meta.name)
        if meta.agg == "weighted_avg" and meta.weight_col and meta.weight_col in self.manifest.columns:
            w_ident = _quote_ident(meta.weight_col)
            return f"CAST(SUM({ident} * {w_ident}) / NULLIF(SUM({w_ident}), 0.0) AS DOUBLE)"
        return f"CAST(SUM({ident}) AS DOUBLE)"

    def _build_where(self, filters: dict[str, list[Any]]) -> tuple[str, list[Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        for col, vals in filters.items():
            if not vals:
                continue
            meta = self._validate_col(col)
            ident = _quote_ident(col)
            placeholders = ", ".join(["?"] * len(vals))
            clauses.append(f"{ident} IN ({placeholders})")
            if meta.dtype.startswith(("int", "uint")):
                params.extend([int(v) for v in vals])
            elif meta.dtype.startswith("float"):
                params.extend([float(v) for v in vals])
            else:
                params.extend([str(v) for v in vals])
        if not clauses:
            return "", []
        return "WHERE " + " AND ".join(clauses), params

    def query_pivot(
        self,
        stack_hash: str,
        group_by: list[str],
        filters: dict[str, list[Any]],
        metrics: list[str] | None = None,
    ) -> pa.Table:
        adj_tbl = self._get_cached(stack_hash)

        for col in group_by:
            self._validate_col(col)

        metric_cols: list[ColumnMeta] = []
        if metrics:
            for m in metrics:
                meta = self._validate_col(m)
                if meta.role not in ("input_metric", "output_metric"):
                    raise ValueError(f"Column '{m}' is not a metric")
                metric_cols.append(meta)
        else:
            metric_cols = self.manifest.all_metrics

        where_sql, where_params = self._build_where(filters)
        agg_selects = [f"{self._agg_expr(m)} AS {_quote_ident(m.name)}" for m in metric_cols]

        if group_by:
            gb_exprs = []
            for col in group_by:
                meta = self._validate_col(col)
                if meta.role == "time_axis" and meta.dtype.startswith(("int", "uint")):
                    gb_exprs.append(f"CAST({_quote_ident(col)} AS INTEGER) AS {_quote_ident(col)}")
                else:
                    gb_exprs.append(_quote_ident(col))
            gb_raw = ", ".join(_quote_ident(c) for c in group_by)
            gb_select_sql = ", ".join(gb_exprs) + ", "
            group_clause = f"GROUP BY {gb_raw}"
            join_on = " AND ".join(f"b.{_quote_ident(c)} = a.{_quote_ident(c)}" for c in group_by)
            outer_keys = ", ".join(f"COALESCE(b.{_quote_ident(c)}, a.{_quote_ident(c)}) AS {_quote_ident(c)}" for c in group_by) + ", "
            order_clause = f"ORDER BY {gb_raw}"
            join_sql = f"FULL OUTER JOIN adj_agg a ON {join_on}"
        else:
            gb_select_sql = ""
            group_clause = ""
            outer_keys = ""
            order_clause = ""
            join_sql = "CROSS JOIN adj_agg a"

        metric_projections: list[str] = []
        for m in metric_cols:
            id_m = _quote_ident(m.name)
            metric_projections.extend([
                f"CAST(COALESCE(b.{id_m}, 0.0) AS DOUBLE) AS {_quote_ident(m.name + '_base')}",
                f"CAST(COALESCE(a.{id_m}, 0.0) AS DOUBLE) AS {_quote_ident(m.name + '_adj')}",
                f"CAST(COALESCE(a.{id_m}, 0.0) - COALESCE(b.{id_m}, 0.0) AS DOUBLE) AS {_quote_ident(m.name + '_delta')}",
                (
                    f"CAST(CASE WHEN ABS(COALESCE(b.{id_m}, 0.0)) > 1e-12 "
                    f"THEN (COALESCE(a.{id_m}, 0.0) - COALESCE(b.{id_m}, 0.0)) / ABS(b.{id_m}) "
                    f"ELSE 0.0 END AS DOUBLE) AS {_quote_ident(m.name + '_delta_pct')}"
                ),
            ])

        sql = f"""
            WITH base_agg AS (
                SELECT {gb_select_sql}{", ".join(agg_selects)}
                FROM base_tbl
                {where_sql}
                {group_clause}
            ),
            adj_agg AS (
                SELECT {gb_select_sql}{", ".join(agg_selects)}
                FROM adj_tbl
                {where_sql}
                {group_clause}
            )
            SELECT {outer_keys}{", ".join(metric_projections)}
            FROM base_agg b
            {join_sql}
            {order_clause}
        """

        con = duckdb.connect()
        try:
            con.register("base_tbl", self.base_output)
            con.register("adj_tbl", adj_tbl)
            return con.execute(sql, [*where_params, *where_params]).to_arrow_table()
        finally:
            con.close()

    def compute_attribution(
        self,
        rules: list[AdjustmentRule],
        target_metric: str,
        filters: dict[str, list[Any]],
    ) -> list[dict[str, Any]]:
        meta = self._validate_col(target_metric)
        if meta.role not in ("input_metric", "output_metric"):
            raise ValueError(f"Column '{target_metric}' is not a metric")

        def total_for(stack_hash: str) -> float:
            tbl = self.query_pivot(
                stack_hash=stack_hash,
                group_by=[],
                filters=filters,
                metrics=[target_metric],
            )
            col_name = f"{target_metric}_adj"
            if tbl.num_rows == 0:
                return 0.0
            val = tbl.column(col_name)[0].as_py()
            return float(val or 0.0)

        base_val = total_for(self.base_hash)
        steps: list[dict[str, Any]] = [
            {
                "label": "Base Forecast",
                "rule_id": None,
                "type": "base",
                "value": round(base_val, 6),
                "delta": round(base_val, 6),
            }
        ]

        prev_val = base_val
        enabled_rules = [r for r in rules if r.enabled]
        for idx in range(len(enabled_rules)):
            prefix = enabled_rules[: idx + 1]
            eval_res = self.evaluate(prefix)
            cur_val = total_for(eval_res.stack_hash)
            rule = enabled_rules[idx]
            steps.append({
                "label": rule.name,
                "rule_id": rule.id,
                "type": "delta",
                "value": round(cur_val, 6),
                "delta": round(cur_val - prev_val, 6),
            })
            prev_val = cur_val

        steps.append({
            "label": "Final Adjusted",
            "rule_id": None,
            "type": "total",
            "value": round(prev_val, 6),
            "delta": round(prev_val - base_val, 6),
        })
        return steps
