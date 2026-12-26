from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from adjust_sdk import AdjustmentRule, PersonaType, SchemaManifest


class SnapshotInfo(BaseModel):
    snapshot_id: str  # Serialized as string to prevent JS 53-bit integer precision loss
    timestamp_ms: int
    operation: str
    row_count: int


class ModelInfo(BaseModel):
    model_id: str
    display_name: str
    description: str
    iceberg_table: str
    primary_metric: str
    version: str
    default_persona: PersonaType = "risk"
    snapshots: list[SnapshotInfo] = Field(default_factory=list)


class CreateSessionRequest(BaseModel):
    model_id: str
    snapshot_id: str | None = None
    persona: PersonaType | None = None


class SessionResponse(BaseModel):
    session_id: str
    model_id: str
    snapshot_id: str
    persona: PersonaType = "risk"
    status: str
    status_detail: str
    row_count: int = 0
    error: str | None = None


class SchemaResponse(BaseModel):
    session_id: str
    model_id: str
    snapshot_id: str
    primary_metric: str
    manifest: SchemaManifest
    dimension_values: dict[str, list[Any]]


class EvaluateRequest(BaseModel):
    rules: list[AdjustmentRule] = Field(default_factory=list)
    params: dict[str, Any] = Field(default_factory=dict)


class EvaluateResponse(BaseModel):
    session_id: str
    stack_hash: str
    elapsed_ms: float
    cache_hit: bool
    row_count: int


class QueryRequest(BaseModel):
    stack_hash: str | None = None
    rules: list[AdjustmentRule] | None = None
    group_by: list[str] = Field(default_factory=list)
    filters: dict[str, list[Any]] = Field(default_factory=dict)
    metrics: list[str] | None = None


class AttributionRequest(BaseModel):
    rules: list[AdjustmentRule] = Field(default_factory=list)
    target_metric: str
    filters: dict[str, list[Any]] = Field(default_factory=dict)


class AttributionStep(BaseModel):
    label: str
    rule_id: str | None = None
    type: str
    value: float
    delta: float


class AttributionResponse(BaseModel):
    session_id: str
    target_metric: str
    steps: list[AttributionStep]


class CommitRequest(BaseModel):
    name: str
    rationale: str = ""
    created_by: str = "modeler"
    persona: PersonaType | None = None
    governance_metadata: dict[str, Any] = Field(default_factory=dict)
    rules: list[AdjustmentRule] = Field(default_factory=list)
    target_metric: str | None = None
    filters: dict[str, list[Any]] = Field(default_factory=dict)


class SaveDraftRequest(BaseModel):
    draft_id: str | None = None
    name: str
    notes: str = ""
    updated_by: str = "modeler"
    persona: PersonaType | None = None
    governance_metadata: dict[str, Any] = Field(default_factory=dict)
    rules: list[AdjustmentRule] = Field(default_factory=list)
    target_metric: str | None = None
    filters: dict[str, list[Any]] = Field(default_factory=dict)


class DraftResponse(BaseModel):
    id: str
    session_id: str
    model_id: str
    snapshot_id: str
    persona: PersonaType = "risk"
    name: str
    notes: str
    updated_by: str
    stack_hash: str
    rules: list[AdjustmentRule]
    summary: dict[str, Any]
    governance_metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class CommitResponse(BaseModel):
    id: str
    session_id: str
    model_id: str
    snapshot_id: str
    persona: PersonaType = "risk"
    name: str
    rationale: str
    created_by: str
    stack_hash: str
    rules: list[AdjustmentRule]
    summary: dict[str, Any]
    governance_metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class ExportPackRequest(BaseModel):
    name: str = "Sandbox Audit Pack"
    rationale: str = ""
    created_by: str = "modeler"
    persona: PersonaType | None = None
    governance_metadata: dict[str, Any] = Field(default_factory=dict)
    rules: list[AdjustmentRule] = Field(default_factory=list)
    target_metric: str | None = None
    group_by: list[str] = Field(default_factory=list)
    time_axis: str | None = None
    filters: dict[str, list[Any]] = Field(default_factory=dict)
