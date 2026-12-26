from __future__ import annotations

from typing import Literal, cast

import pyarrow as pa
from pydantic import BaseModel, Field

FieldRole = Literal[
    "scenario_axis",
    "dimension",
    "time_axis",
    "input_metric",
    "output_metric",
    "internal",
]
AggType = Literal["sum", "weighted_avg"]
UnitType = Literal["usd", "pct", "bps", "count", "ratio"]
PolarityType = Literal["higher_is_worse", "higher_is_better"]
PersonaType = Literal["risk", "finance"]

_VALID_ROLES = {
    "scenario_axis",
    "dimension",
    "time_axis",
    "input_metric",
    "output_metric",
    "internal",
}
_VALID_UNITS = {"usd", "pct", "bps", "count", "ratio"}
_VALID_AGGS = {"sum", "weighted_avg"}


class ColumnMeta(BaseModel):
    name: str
    dtype: str
    role: FieldRole
    label: str
    editable: bool = False
    unit: UnitType | None = None
    agg: AggType | None = None
    weight_col: str | None = None
    hierarchy: str | None = None
    primary: bool = False
    polarity: PolarityType = "higher_is_worse"
    min_val: float | None = None
    max_val: float | None = None
    statement_group: str | None = None
    statement_order: int | None = None
    overlay_input: str | None = None


class SchemaManifest(BaseModel):
    scenario_axis: ColumnMeta | None = None
    dimensions: list[ColumnMeta] = Field(default_factory=list)
    time_axis: ColumnMeta | None = None
    time_axes: list[ColumnMeta] = Field(default_factory=list)
    input_metrics: list[ColumnMeta] = Field(default_factory=list)
    output_metrics: list[ColumnMeta] = Field(default_factory=list)
    columns: dict[str, ColumnMeta] = Field(default_factory=dict)

    @property
    def all_metrics(self) -> list[ColumnMeta]:
        return [*self.input_metrics, *self.output_metrics]


def tag_field(
    name: str,
    arrow_type: pa.DataType,
    *,
    role: FieldRole,
    label: str | None = None,
    editable: bool = False,
    unit: UnitType | None = None,
    agg: AggType | None = None,
    weight_col: str | None = None,
    hierarchy: str | None = None,
    primary: bool = False,
    polarity: PolarityType | None = None,
    min_val: float | None = None,
    max_val: float | None = None,
    statement_group: str | None = None,
    statement_order: int | None = None,
    overlay_input: str | None = None,
) -> pa.Field:
    """Create a PyArrow Field annotated with UTF-8 platform semantics metadata."""
    meta: dict[bytes, bytes] = {
        b"role": role.encode("utf-8"),
        b"label": (label or name.replace("_", " ").title()).encode("utf-8"),
        b"editable": (b"true" if editable else b"false"),
        b"primary": (b"true" if primary else b"false"),
    }
    if unit is not None:
        meta[b"unit"] = unit.encode("utf-8")
    if agg is not None:
        meta[b"agg"] = agg.encode("utf-8")
    if weight_col is not None:
        meta[b"weight_col"] = weight_col.encode("utf-8")
    if hierarchy is not None:
        meta[b"hierarchy"] = hierarchy.encode("utf-8")
    if polarity is not None:
        meta[b"polarity"] = polarity.encode("utf-8")
    if min_val is not None:
        meta[b"min_val"] = str(float(min_val)).encode("utf-8")
    if max_val is not None:
        meta[b"max_val"] = str(float(max_val)).encode("utf-8")
    if statement_group is not None:
        meta[b"statement_group"] = statement_group.encode("utf-8")
    if statement_order is not None:
        meta[b"statement_order"] = str(int(statement_order)).encode("utf-8")
    if overlay_input is not None:
        meta[b"overlay_input"] = overlay_input.encode("utf-8")
    return pa.field(name, arrow_type, nullable=True, metadata=meta)


def _decode_meta(raw: dict[bytes, bytes] | None) -> dict[str, str]:
    if not raw:
        return {}
    decoded: dict[str, str] = {}
    for k, v in raw.items():
        key = k.decode("utf-8") if isinstance(k, bytes) else str(k)
        val = v.decode("utf-8") if isinstance(v, bytes) else str(v)
        decoded[key] = val
    return decoded


def _parse_float(raw: str | None) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def _parse_int(raw: str | None) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def extract_schema_manifest(schema: pa.Schema) -> SchemaManifest:
    """Decode Arrow field metadata into a typed SchemaManifest for runtime & UI."""
    manifest = SchemaManifest()
    for field in schema:
        meta = _decode_meta(field.metadata)
        role_raw = meta.get("role", "internal")
        role: FieldRole = (
            cast(FieldRole, role_raw) if role_raw in _VALID_ROLES else "internal"
        )
        unit_raw = meta.get("unit")
        unit: UnitType | None = (
            cast(UnitType, unit_raw) if unit_raw in _VALID_UNITS else None
        )
        agg_raw = meta.get("agg")
        agg: AggType | None = (
            cast(AggType, agg_raw) if agg_raw in _VALID_AGGS else None
        )
        col = ColumnMeta(
            name=field.name,
            dtype=str(field.type),
            role=role,
            label=meta.get("label", field.name.replace("_", " ").title()),
            editable=meta.get("editable", "false").lower() == "true",
            unit=unit,
            agg=agg,
            weight_col=meta.get("weight_col") or None,
            hierarchy=meta.get("hierarchy") or None,
            primary=meta.get("primary", "false").lower() == "true",
            polarity=(
                "higher_is_better"
                if meta.get("polarity") == "higher_is_better"
                else "higher_is_worse"
            ),
            min_val=_parse_float(meta.get("min_val")),
            max_val=_parse_float(meta.get("max_val")),
            statement_group=meta.get("statement_group") or None,
            statement_order=_parse_int(meta.get("statement_order")),
            overlay_input=meta.get("overlay_input") or None,
        )
        manifest.columns[col.name] = col
        if role == "scenario_axis":
            manifest.scenario_axis = col
        elif role == "dimension":
            manifest.dimensions.append(col)
        elif role == "time_axis":
            manifest.time_axes.append(col)
            if col.primary or manifest.time_axis is None:
                manifest.time_axis = col
        elif role == "input_metric":
            manifest.input_metrics.append(col)
        elif role == "output_metric":
            manifest.output_metrics.append(col)
    return manifest
