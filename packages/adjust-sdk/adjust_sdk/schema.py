from __future__ import annotations

from typing import Literal

import pyarrow as pa
from pydantic import BaseModel, Field

FieldRole = Literal["dimension", "time_axis", "input_metric", "output_metric", "internal"]
AggType = Literal["sum", "weighted_avg"]
UnitType = Literal["usd", "pct", "bps", "count", "ratio"]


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


class SchemaManifest(BaseModel):
    dimensions: list[ColumnMeta] = Field(default_factory=list)
    time_axis: ColumnMeta | None = None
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
) -> pa.Field:
    """Create a PyArrow Field annotated with UTF-8 platform semantics metadata."""
    meta: dict[bytes, bytes] = {
        b"role": role.encode("utf-8"),
        b"label": (label or name.replace("_", " ").title()).encode("utf-8"),
        b"editable": (b"true" if editable else b"false"),
    }
    if unit is not None:
        meta[b"unit"] = unit.encode("utf-8")
    if agg is not None:
        meta[b"agg"] = agg.encode("utf-8")
    if weight_col is not None:
        meta[b"weight_col"] = weight_col.encode("utf-8")
    if hierarchy is not None:
        meta[b"hierarchy"] = hierarchy.encode("utf-8")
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


def extract_schema_manifest(schema: pa.Schema) -> SchemaManifest:
    """Decode Arrow field metadata into a typed SchemaManifest for runtime & UI."""
    manifest = SchemaManifest()
    for field in schema:
        meta = _decode_meta(field.metadata)
        role_raw = meta.get("role", "internal")
        role: FieldRole = (
            role_raw
            if role_raw in ("dimension", "time_axis", "input_metric", "output_metric", "internal")
            else "internal"
        )
        col = ColumnMeta(
            name=field.name,
            dtype=str(field.type),
            role=role,
            label=meta.get("label", field.name.replace("_", " ").title()),
            editable=meta.get("editable", "false").lower() == "true",
            unit=meta.get("unit") or None,  # type: ignore[arg-type]
            agg=meta.get("agg") or None,  # type: ignore[arg-type]
            weight_col=meta.get("weight_col") or None,
            hierarchy=meta.get("hierarchy") or None,
        )
        manifest.columns[col.name] = col
        if role == "dimension":
            manifest.dimensions.append(col)
        elif role == "time_axis":
            manifest.time_axis = col
        elif role == "input_metric":
            manifest.input_metrics.append(col)
        elif role == "output_metric":
            manifest.output_metrics.append(col)
    return manifest
