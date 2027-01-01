from __future__ import annotations

from collections.abc import Sequence
from enum import StrEnum
from typing import Literal

import pyarrow as pa
from pydantic import BaseModel, Field


class FieldRole(StrEnum):
    SCENARIO_AXIS = "scenario_axis"
    DIMENSION = "dimension"
    TIME_AXIS = "time_axis"
    INPUT_METRIC = "input_metric"
    OUTPUT_METRIC = "output_metric"
    INTERNAL = "internal"


class AggType(StrEnum):
    SUM = "sum"
    WEIGHTED_AVG = "weighted_avg"


class UnitType(StrEnum):
    USD = "usd"
    PCT = "pct"
    BPS = "bps"
    COUNT = "count"
    RATIO = "ratio"


class PolarityType(StrEnum):
    HIGHER_IS_WORSE = "higher_is_worse"
    HIGHER_IS_BETTER = "higher_is_better"


class Persona(StrEnum):
    RISK = "risk"
    FINANCE = "finance"


FieldRoleInput = (
    FieldRole
    | Literal[
        "scenario_axis",
        "dimension",
        "time_axis",
        "input_metric",
        "output_metric",
        "internal",
    ]
)
AggInput = AggType | Literal["sum", "weighted_avg"]
UnitInput = UnitType | Literal["usd", "pct", "bps", "count", "ratio"]
PolarityInput = PolarityType | Literal["higher_is_worse", "higher_is_better"]
PersonaType = Persona | Literal["risk", "finance"]

_ALL_PERSONAS: tuple[Persona, ...] = (Persona.RISK, Persona.FINANCE)
_VALID_ROLES = {r.value for r in FieldRole}
_VALID_UNITS = {u.value for u in UnitType}
_VALID_AGGS = {a.value for a in AggType}
_VALID_PERSONAS = {p.value for p in Persona}


def _default_personas() -> list[Persona]:
    return [Persona.RISK, Persona.FINANCE]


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
    polarity: PolarityType = PolarityType.HIGHER_IS_WORSE
    min_val: float | None = None
    max_val: float | None = None
    statement_group: str | None = None
    statement_order: int | None = None
    overlay_input: str | None = None
    editable_by: list[Persona] = Field(default_factory=_default_personas)
    visible_to: list[Persona] = Field(default_factory=_default_personas)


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


def _normalize_persona_list(raw: Sequence[PersonaType] | None) -> list[Persona]:
    if raw is None:
        return list(_ALL_PERSONAS)
    out: list[Persona] = []
    for item in raw:
        val = str(item)
        if val in _VALID_PERSONAS:
            p = Persona(val)
            if p not in out:
                out.append(p)
    return out


def tag_field(
    name: str,
    arrow_type: pa.DataType,
    *,
    role: FieldRoleInput,
    label: str | None = None,
    editable: bool = False,
    unit: UnitInput | None = None,
    agg: AggInput | None = None,
    weight_col: str | None = None,
    hierarchy: str | None = None,
    primary: bool = False,
    polarity: PolarityInput | None = None,
    min_val: float | None = None,
    max_val: float | None = None,
    statement_group: str | None = None,
    statement_order: int | None = None,
    overlay_input: str | None = None,
    editable_by: Sequence[PersonaType] | None = None,
    visible_to: Sequence[PersonaType] | None = None,
) -> pa.Field:
    """Create a PyArrow Field annotated with UTF-8 platform semantics metadata."""
    meta: dict[bytes, bytes] = {
        b"role": str(role).encode("utf-8"),
        b"label": (label or name.replace("_", " ").title()).encode("utf-8"),
        b"editable": (b"true" if editable else b"false"),
        b"primary": (b"true" if primary else b"false"),
    }
    if unit is not None:
        meta[b"unit"] = str(unit).encode("utf-8")
    if agg is not None:
        meta[b"agg"] = str(agg).encode("utf-8")
    if weight_col is not None:
        meta[b"weight_col"] = weight_col.encode("utf-8")
    if hierarchy is not None:
        meta[b"hierarchy"] = hierarchy.encode("utf-8")
    if polarity is not None:
        meta[b"polarity"] = str(polarity).encode("utf-8")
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
    if editable_by is not None:
        meta[b"editable_by"] = ",".join(p.value for p in _normalize_persona_list(editable_by)).encode("utf-8")
    if visible_to is not None:
        meta[b"visible_to"] = ",".join(p.value for p in _normalize_persona_list(visible_to)).encode("utf-8")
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


def _parse_persona_list(raw: str | None) -> list[Persona]:
    if raw is None:
        return list(_ALL_PERSONAS)
    if raw.strip() == "":
        return []
    out: list[Persona] = []
    for part in raw.split(","):
        tok = part.strip()
        if tok in _VALID_PERSONAS:
            p = Persona(tok)
            if p not in out:
                out.append(p)
    return out


def extract_schema_manifest(schema: pa.Schema) -> SchemaManifest:
    """Decode Arrow field metadata into a typed SchemaManifest for runtime & UI."""
    manifest = SchemaManifest()
    for field in schema:
        meta = _decode_meta(field.metadata)
        role_raw = meta.get("role", FieldRole.INTERNAL.value)
        role = FieldRole(role_raw) if role_raw in _VALID_ROLES else FieldRole.INTERNAL
        unit_raw = meta.get("unit")
        unit = UnitType(unit_raw) if unit_raw in _VALID_UNITS else None
        agg_raw = meta.get("agg")
        agg = AggType(agg_raw) if agg_raw in _VALID_AGGS else None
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
                PolarityType.HIGHER_IS_BETTER
                if meta.get("polarity") == PolarityType.HIGHER_IS_BETTER.value
                else PolarityType.HIGHER_IS_WORSE
            ),
            min_val=_parse_float(meta.get("min_val")),
            max_val=_parse_float(meta.get("max_val")),
            statement_group=meta.get("statement_group") or None,
            statement_order=_parse_int(meta.get("statement_order")),
            overlay_input=meta.get("overlay_input") or None,
            editable_by=_parse_persona_list(meta.get("editable_by")),
            visible_to=_parse_persona_list(meta.get("visible_to")),
        )
        manifest.columns[col.name] = col
        if role == FieldRole.SCENARIO_AXIS:
            manifest.scenario_axis = col
        elif role == FieldRole.DIMENSION:
            manifest.dimensions.append(col)
        elif role == FieldRole.TIME_AXIS:
            manifest.time_axes.append(col)
            if col.primary or manifest.time_axis is None:
                manifest.time_axis = col
        elif role == FieldRole.INPUT_METRIC:
            manifest.input_metrics.append(col)
        elif role == FieldRole.OUTPUT_METRIC:
            manifest.output_metrics.append(col)
    return manifest
