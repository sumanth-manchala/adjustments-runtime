from __future__ import annotations

import csv
import io
import json
import uuid
import zipfile
from typing import Any

import pyarrow as pa
from django.db import connection
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status as http_status
from rest_framework.decorators import api_view, renderer_classes
from rest_framework.exceptions import APIException, NotFound, PermissionDenied
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.request import Request
from rest_framework.response import Response

from adjust_sdk import AdjustmentRule, Persona, SchemaManifest

from app.api.serializers import (
    AttributionRequestSerializer,
    AttributionResponseSerializer,
    CommitRequestSerializer,
    CommitResponseSerializer,
    CreateSessionSerializer,
    DraftResponseSerializer,
    EvaluateRequestSerializer,
    EvaluateResponseSerializer,
    ExportPackRequestSerializer,
    ModelInfoSerializer,
    QueryRequestSerializer,
    SaveDraftRequestSerializer,
    SchemaResponseSerializer,
    SessionResponseSerializer,
    dicts_to_sdk_rules,
)
from app.models import (
    AdjustmentCommit,
    AdjustmentDraft,
    AdjustmentSession,
    AuditEvent,
)
from app.runtime import get_runtime


class ConflictError(APIException):
    status_code = http_status.HTTP_409_CONFLICT
    default_code = "conflict"


class BadRequestError(APIException):
    status_code = http_status.HTTP_400_BAD_REQUEST
    default_code = "bad_request"


class ArrowIPCRenderer(BaseRenderer):
    media_type = "application/vnd.apache.arrow.stream"
    format = "arrow"
    charset = None
    render_style = "binary"

    def render(
        self,
        data: Any,
        accepted_media_type: str | None = None,
        renderer_context: Any = None,
    ) -> bytes:
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        return json.dumps(data).encode("utf-8")


class ZipArchiveRenderer(BaseRenderer):
    media_type = "application/zip"
    format = "zip"
    charset = None
    render_style = "binary"

    def render(
        self,
        data: Any,
        accepted_media_type: str | None = None,
        renderer_context: Any = None,
    ) -> bytes:
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        return json.dumps(data).encode("utf-8")


def _arrow_ipc_response(table: pa.Table) -> HttpResponse:
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    resp = HttpResponse(
        content=sink.getvalue().to_pybytes(),
        content_type="application/vnd.apache.arrow.stream",
    )
    resp["X-Arrow-Row-Count"] = str(table.num_rows)
    return resp


def _normalize_persona(raw: str | Persona | None, default: Persona = Persona.RISK) -> Persona:
    if raw is None:
        return default
    val = str(raw)
    if val in (Persona.RISK.value, Persona.FINANCE.value):
        return Persona(val)
    return default


def _validate_rules_for_persona(
    manifest: SchemaManifest,
    rules: list[AdjustmentRule],
    persona: Persona,
) -> None:
    """Enforce SR 11-7 separation of duties: reject enabled rules targeting metrics outside editable_by."""
    for rule in rules:
        if not rule.enabled:
            continue
        col = manifest.columns.get(rule.target_metric)
        if col is None:
            continue
        if persona not in col.editable_by:
            allowed = ", ".join(p.value for p in col.editable_by) or "none"
            raise PermissionDenied(
                detail=(
                    f"Metric '{col.name}' is not editable by '{persona.value}' persona "
                    f"(allowed: {allowed})"
                )
            )


def _get_session_or_404(session_id: str) -> AdjustmentSession:
    rec = AdjustmentSession.objects.filter(id=session_id).first()
    if rec is None:
        raise NotFound(detail=f"Session '{session_id}' not found")
    return rec


def _draft_to_payload(r: AdjustmentDraft) -> dict[str, Any]:
    return {
        "id": r.id,
        "session_id": r.session_id,
        "model_id": r.model_id,
        "snapshot_id": str(r.snapshot_id),
        "persona": _normalize_persona(r.persona).value,
        "name": r.name,
        "notes": r.notes,
        "updated_by": r.updated_by,
        "stack_hash": r.stack_hash,
        "rules": r.rules if isinstance(r.rules, list) else [],
        "summary": r.summary if isinstance(r.summary, dict) else {},
        "governance_metadata": r.governance_metadata if isinstance(r.governance_metadata, dict) else {},
        "created_at": r.created_at,
        "updated_at": r.updated_at,
    }


def _commit_to_payload(r: AdjustmentCommit) -> dict[str, Any]:
    return {
        "id": r.id,
        "session_id": r.session_id,
        "model_id": r.model_id,
        "snapshot_id": str(r.snapshot_id),
        "persona": _normalize_persona(r.persona).value,
        "name": r.name,
        "rationale": r.rationale,
        "created_by": r.created_by,
        "stack_hash": r.stack_hash,
        "rules": r.rules if isinstance(r.rules, list) else [],
        "summary": r.summary if isinstance(r.summary, dict) else {},
        "governance_metadata": r.governance_metadata if isinstance(r.governance_metadata, dict) else {},
        "created_at": r.created_at,
    }


@api_view(["GET"])
def health(request: Request) -> Response:
    rt = get_runtime()
    return Response({
        "status": "ok",
        "storage_mode": rt.settings.storage_mode,
        "iceberg_warehouse": rt.settings.resolved_iceberg_warehouse,
        "db_dialect": connection.vendor,
    })


@api_view(["GET"])
def list_models(request: Request) -> Response:
    rt = get_runtime()
    out: list[dict[str, Any]] = []
    for m in rt.registry.list_models():
        snaps = [
            {
                "snapshot_id": str(s["snapshot_id"]),
                "timestamp_ms": int(s["timestamp_ms"]),
                "operation": str(s["operation"]),
                "row_count": int(s["row_count"]),
            }
            for s in rt.iceberg.list_snapshots(m.iceberg_table)
        ]
        out.append({
            "model_id": m.model_id,
            "display_name": m.display_name,
            "description": m.description,
            "iceberg_table": m.iceberg_table,
            "primary_metric": m.primary_metric,
            "version": m.version,
            "default_persona": _normalize_persona(getattr(m, "default_persona", "risk")).value,
            "snapshots": snaps,
        })
    ser = ModelInfoSerializer(out, many=True)
    return Response(ser.data)


@api_view(["POST"])
def create_session(request: Request) -> Response:
    req_ser = CreateSessionSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    model = rt.registry.get(body["model_id"])
    if model is None:
        raise NotFound(detail=f"Model '{body['model_id']}' not found")

    snapshots = rt.iceberg.list_snapshots(model.iceberg_table)
    if not snapshots:
        raise ConflictError(
            detail=f"No Iceberg snapshots found for '{model.iceberg_table}'. Run seed_iceberg first."
        )

    raw_snap = body.get("snapshot_id")
    if raw_snap:
        target_snap = int(raw_snap)
        if not any(int(s["snapshot_id"]) == target_snap for s in snapshots):
            raise NotFound(detail=f"Snapshot '{raw_snap}' not found")
    else:
        target_snap = int(snapshots[0]["snapshot_id"])

    worker_status = rt.worker.ensure_worker(model.model_id, target_snap)
    session_id = uuid.uuid4().hex[:16]
    resolved_persona = _normalize_persona(
        body.get("persona"),
        default=_normalize_persona(getattr(model, "default_persona", "risk")),
    )

    AdjustmentSession.objects.create(
        id=session_id,
        model_id=model.model_id,
        snapshot_id=target_snap,
        persona=resolved_persona.value,
        status=worker_status.state,
        status_detail=worker_status.detail,
        row_count=worker_status.row_count,
    )
    AuditEvent.objects.create(
        session_id=session_id,
        event_type="SESSION_OPENED",
        actor="modeler",
        payload={
            "model_id": model.model_id,
            "snapshot_id": str(target_snap),
            "persona": resolved_persona.value,
            "status": worker_status.state,
        },
    )

    resp_ser = SessionResponseSerializer({
        "session_id": session_id,
        "model_id": model.model_id,
        "snapshot_id": str(target_snap),
        "persona": resolved_persona.value,
        "status": worker_status.state,
        "status_detail": worker_status.detail,
        "row_count": worker_status.row_count,
        "error": worker_status.error,
    })
    return Response(resp_ser.data)


@api_view(["GET"])
def get_session_status(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    rt = get_runtime()
    worker_status = rt.worker.get_status(rec.model_id, int(rec.snapshot_id))

    rec.status = worker_status.state
    rec.status_detail = worker_status.detail
    rec.row_count = worker_status.row_count
    rec.last_active_at = timezone.now()
    rec.save(update_fields=["status", "status_detail", "row_count", "last_active_at"])

    resp_ser = SessionResponseSerializer({
        "session_id": rec.id,
        "model_id": rec.model_id,
        "snapshot_id": str(rec.snapshot_id),
        "persona": _normalize_persona(rec.persona).value,
        "status": worker_status.state,
        "status_detail": worker_status.detail,
        "row_count": worker_status.row_count,
        "error": worker_status.error,
    })
    return Response(resp_ser.data)


@api_view(["GET"])
def get_session_schema(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    rt = get_runtime()
    model = rt.registry.get(rec.model_id)
    if model is None:
        raise NotFound(detail=f"Model '{rec.model_id}' not found")
    try:
        manifest, dim_values = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    except RuntimeError as exc:
        raise ConflictError(detail=str(exc)) from exc

    resp_ser = SchemaResponseSerializer({
        "session_id": rec.id,
        "model_id": rec.model_id,
        "snapshot_id": str(rec.snapshot_id),
        "primary_metric": model.primary_metric,
        "manifest": manifest.model_dump(mode="json"),
        "dimension_values": dim_values,
    })
    return Response(resp_ser.data)


@api_view(["POST"])
def evaluate_session(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    req_ser = EvaluateRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    rules = dicts_to_sdk_rules(body.get("rules") or [])
    session_persona = _normalize_persona(rec.persona)
    try:
        manifest, _ = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest, rules, session_persona)
        res = rt.worker.evaluate(
            rec.model_id,
            int(rec.snapshot_id),
            rules,
            params=body.get("params") or {},
        )
    except ValueError as exc:
        raise BadRequestError(detail=str(exc)) from exc
    except RuntimeError as exc:
        raise ConflictError(detail=str(exc)) from exc

    resp_ser = EvaluateResponseSerializer({
        "session_id": rec.id,
        "stack_hash": res.stack_hash,
        "elapsed_ms": res.elapsed_ms,
        "cache_hit": res.cache_hit,
        "row_count": res.row_count,
    })
    return Response(resp_ser.data)


@api_view(["POST"])
@renderer_classes([ArrowIPCRenderer, JSONRenderer])
def query_session_arrow(request: Request, session_id: str) -> HttpResponse:
    rec = _get_session_or_404(session_id)
    req_ser = QueryRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    stack_hash: str | None = body.get("stack_hash") or None
    raw_rules = body.get("rules")
    try:
        if raw_rules is not None:
            sdk_rules = dicts_to_sdk_rules(raw_rules)
            stack_hash = rt.worker.evaluate(rec.model_id, int(rec.snapshot_id), sdk_rules).stack_hash
        elif not stack_hash:
            stack_hash = rt.worker.evaluate(rec.model_id, int(rec.snapshot_id), []).stack_hash

        tbl = rt.worker.query_pivot(
            rec.model_id,
            int(rec.snapshot_id),
            stack_hash=stack_hash,
            group_by=body.get("group_by") or [],
            filters=body.get("filters") or {},
            metrics=body.get("metrics"),
        )
    except KeyError as exc:
        raise ConflictError(detail="Cached adjustment stack expired; please re-evaluate.") from exc
    except ValueError as exc:
        raise BadRequestError(detail=str(exc)) from exc
    except RuntimeError as exc:
        raise ConflictError(detail=str(exc)) from exc

    return _arrow_ipc_response(tbl)


@api_view(["POST"])
def attribution_waterfall(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    req_ser = AttributionRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    rules = dicts_to_sdk_rules(body.get("rules") or [])
    session_persona = _normalize_persona(rec.persona)
    try:
        manifest, _ = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest, rules, session_persona)
        steps_raw = rt.worker.compute_attribution(
            rec.model_id,
            int(rec.snapshot_id),
            rules=rules,
            target_metric=body["target_metric"],
            filters=body.get("filters") or {},
        )
    except ValueError as exc:
        raise BadRequestError(detail=str(exc)) from exc
    except RuntimeError as exc:
        raise ConflictError(detail=str(exc)) from exc

    resp_ser = AttributionResponseSerializer({
        "session_id": rec.id,
        "target_metric": body["target_metric"],
        "steps": steps_raw,
    })
    return Response(resp_ser.data)


@api_view(["POST"])
def commit_adjustment_set(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    req_ser = CommitRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    model = rt.registry.get(rec.model_id)
    if model is None:
        raise NotFound(detail=f"Model '{rec.model_id}' not found")

    rules = dicts_to_sdk_rules(body.get("rules") or [])
    resolved_persona = _normalize_persona(body.get("persona"), default=_normalize_persona(rec.persona))
    manifest_schema, _ = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    _validate_rules_for_persona(manifest_schema, rules, resolved_persona)

    eval_res = rt.worker.evaluate(rec.model_id, int(rec.snapshot_id), rules)
    metric = body.get("target_metric") or model.primary_metric
    steps = rt.worker.compute_attribution(
        rec.model_id,
        int(rec.snapshot_id),
        rules=rules,
        target_metric=metric,
        filters=body.get("filters") or {},
    )
    summary = {
        "target_metric": metric,
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in rules if r.enabled]),
    }

    commit_id = uuid.uuid4().hex[:16]
    rules_payload = [r.model_dump() for r in rules]
    governance_payload = body.get("governance_metadata") or {}

    adj_rec = AdjustmentCommit.objects.create(
        id=commit_id,
        session_id=rec.id,
        model_id=rec.model_id,
        snapshot_id=int(rec.snapshot_id),
        persona=resolved_persona.value,
        name=body["name"],
        rationale=body.get("rationale", ""),
        created_by=body.get("created_by", "modeler"),
        rules=rules_payload,
        stack_hash=eval_res.stack_hash,
        summary=summary,
        governance_metadata=governance_payload,
    )
    AuditEvent.objects.create(
        session_id=rec.id,
        event_type="ADJUSTMENT_SET_COMMITTED",
        actor=adj_rec.created_by,
        payload={
            "commit_id": commit_id,
            "name": adj_rec.name,
            "persona": resolved_persona.value,
            "snapshot_id": str(rec.snapshot_id),
            "stack_hash": eval_res.stack_hash,
            "summary": summary,
            "governance_metadata": governance_payload,
        },
    )

    resp_ser = CommitResponseSerializer(_commit_to_payload(adj_rec))
    return Response(resp_ser.data)


@api_view(["POST"])
def save_draft(request: Request, session_id: str) -> Response:
    rec = _get_session_or_404(session_id)
    req_ser = SaveDraftRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    model = rt.registry.get(rec.model_id)
    if model is None:
        raise NotFound(detail=f"Model '{rec.model_id}' not found")

    rules = dicts_to_sdk_rules(body.get("rules") or [])
    resolved_persona = _normalize_persona(body.get("persona"), default=_normalize_persona(rec.persona))
    manifest_schema, _ = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    _validate_rules_for_persona(manifest_schema, rules, resolved_persona)

    eval_res = rt.worker.evaluate(rec.model_id, int(rec.snapshot_id), rules)
    metric = body.get("target_metric") or model.primary_metric
    steps = rt.worker.compute_attribution(
        rec.model_id,
        int(rec.snapshot_id),
        rules=rules,
        target_metric=metric,
        filters=body.get("filters") or {},
    )
    summary = {
        "target_metric": metric,
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in rules if r.enabled]),
    }
    rules_payload = [r.model_dump() for r in rules]
    governance_payload = body.get("governance_metadata") or {}

    draft_id = body.get("draft_id")
    draft = AdjustmentDraft.objects.filter(id=draft_id).first() if draft_id else None
    if draft is None:
        draft = AdjustmentDraft.objects.create(
            id=uuid.uuid4().hex[:16],
            session_id=rec.id,
            model_id=rec.model_id,
            snapshot_id=int(rec.snapshot_id),
            persona=resolved_persona.value,
            name=body["name"],
            notes=body.get("notes", ""),
            updated_by=body.get("updated_by", "modeler"),
            rules=rules_payload,
            stack_hash=eval_res.stack_hash,
            summary=summary,
            governance_metadata=governance_payload,
        )
        event_type = "DRAFT_CREATED"
    else:
        draft.session_id = rec.id
        draft.snapshot_id = int(rec.snapshot_id)
        draft.persona = resolved_persona.value
        draft.name = body["name"]
        draft.notes = body.get("notes", "")
        draft.updated_by = body.get("updated_by", "modeler")
        draft.rules = rules_payload
        draft.stack_hash = eval_res.stack_hash
        draft.summary = summary
        draft.governance_metadata = governance_payload
        draft.updated_at = timezone.now()
        draft.save()
        event_type = "DRAFT_UPDATED"

    AuditEvent.objects.create(
        session_id=rec.id,
        event_type=event_type,
        actor=draft.updated_by,
        payload={
            "draft_id": draft.id,
            "name": draft.name,
            "persona": resolved_persona.value,
            "snapshot_id": str(rec.snapshot_id),
            "stack_hash": eval_res.stack_hash,
        },
    )

    resp_ser = DraftResponseSerializer(_draft_to_payload(draft))
    return Response(resp_ser.data)


@api_view(["GET"])
def list_all_drafts(request: Request) -> Response:
    rows = AdjustmentDraft.objects.order_by("-updated_at")[:100]
    ser = DraftResponseSerializer([_draft_to_payload(r) for r in rows], many=True)
    return Response(ser.data)


@api_view(["GET"])
def list_model_drafts(request: Request, model_id: str) -> Response:
    rows = AdjustmentDraft.objects.filter(model_id=model_id).order_by("-updated_at")[:50]
    ser = DraftResponseSerializer([_draft_to_payload(r) for r in rows], many=True)
    return Response(ser.data)


@api_view(["DELETE"])
def delete_draft(request: Request, draft_id: str) -> Response:
    draft = AdjustmentDraft.objects.filter(id=draft_id).first()
    if draft is None:
        raise NotFound(detail=f"Draft '{draft_id}' not found")
    draft.delete()
    return Response({"deleted": True, "id": draft_id})


@api_view(["GET"])
def list_all_commits(request: Request) -> Response:
    rows = AdjustmentCommit.objects.order_by("-created_at")[:100]
    ser = CommitResponseSerializer([_commit_to_payload(r) for r in rows], many=True)
    return Response(ser.data)


@api_view(["GET"])
def list_model_commits(request: Request, model_id: str) -> Response:
    rows = AdjustmentCommit.objects.filter(model_id=model_id).order_by("-created_at")[:50]
    ser = CommitResponseSerializer([_commit_to_payload(r) for r in rows], many=True)
    return Response(ser.data)


@api_view(["POST"])
@renderer_classes([ZipArchiveRenderer, JSONRenderer])
def export_audit_pack(request: Request, session_id: str) -> HttpResponse:
    rec = _get_session_or_404(session_id)
    req_ser = ExportPackRequestSerializer(data=request.data)
    req_ser.is_valid(raise_exception=True)
    body: dict[str, Any] = dict(req_ser.validated_data)

    rt = get_runtime()
    model = rt.registry.get(rec.model_id)
    if model is None:
        raise NotFound(detail=f"Model '{rec.model_id}' not found")

    rules = dicts_to_sdk_rules(body.get("rules") or [])
    metric = body.get("target_metric") or model.primary_metric
    resolved_persona = _normalize_persona(body.get("persona"), default=_normalize_persona(rec.persona))
    try:
        manifest_schema, _ = rt.worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest_schema, rules, resolved_persona)
        eval_res = rt.worker.evaluate(rec.model_id, int(rec.snapshot_id), rules)
        steps = rt.worker.compute_attribution(
            rec.model_id,
            int(rec.snapshot_id),
            rules=rules,
            target_metric=metric,
            filters=body.get("filters") or {},
        )

        pivot_cols: list[str] = []
        for col in body.get("group_by") or []:
            if col not in pivot_cols:
                pivot_cols.append(col)
        time_col = body.get("time_axis") or (
            manifest_schema.time_axis.name if manifest_schema.time_axis else None
        )
        if not pivot_cols and manifest_schema.dimensions:
            pivot_cols.append(manifest_schema.dimensions[0].name)
        if time_col and time_col not in pivot_cols:
            pivot_cols.append(time_col)

        pivot_tbl = rt.worker.query_pivot(
            rec.model_id,
            int(rec.snapshot_id),
            stack_hash=eval_res.stack_hash,
            group_by=pivot_cols,
            filters=body.get("filters") or {},
            metrics=[metric],
        )
    except ValueError as exc:
        raise BadRequestError(detail=str(exc)) from exc
    except RuntimeError as exc:
        raise ConflictError(detail=str(exc)) from exc

    summary = {
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in rules if r.enabled]),
    }

    governance_payload = body.get("governance_metadata") or {}
    created_by = body.get("created_by", "modeler")
    pack_name = body.get("name", "Sandbox Audit Pack")
    rationale = body.get("rationale", "")

    audit_manifest = {
        "session_id": rec.id,
        "model_id": rec.model_id,
        "model_version": model.version,
        "snapshot_id": str(rec.snapshot_id),
        "persona": resolved_persona.value,
        "stack_hash": eval_res.stack_hash,
        "target_metric": metric,
        "exported_at": timezone.now().isoformat(),
        "created_by": created_by,
        "name": pack_name,
        "rationale": rationale,
        "filters": body.get("filters") or {},
        "governance_metadata": governance_payload,
        "summary": summary,
    }

    rules_json = json.dumps([r.model_dump() for r in rules], indent=2)

    waterfall_buf = io.StringIO()
    wf_writer = csv.writer(waterfall_buf)
    wf_writer.writerow(["step", "type", "label", "rule_id", "value", "delta"])
    for idx, step in enumerate(steps, start=1):
        wf_writer.writerow([
            idx,
            step["type"],
            step["label"],
            step["rule_id"] or "",
            step["value"],
            step["delta"],
        ])

    matrix_buf = io.StringIO()
    mx_writer = csv.writer(matrix_buf)
    col_names = pivot_tbl.column_names
    mx_writer.writerow(col_names)
    for row in pivot_tbl.to_pylist():
        mx_writer.writerow([row.get(c, "") for c in col_names])

    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("audit_manifest.json", json.dumps(audit_manifest, indent=2))
        zf.writestr("rules.json", rules_json)
        zf.writestr("attribution_waterfall.csv", waterfall_buf.getvalue())
        zf.writestr("cohort_matrix.csv", matrix_buf.getvalue())

    AuditEvent.objects.create(
        session_id=rec.id,
        event_type="AUDIT_PACK_EXPORTED",
        actor=created_by,
        payload={
            "name": pack_name,
            "snapshot_id": str(rec.snapshot_id),
            "stack_hash": eval_res.stack_hash,
            "target_metric": metric,
            "summary": summary,
        },
    )

    filename = f"sr11-7-audit-pack-{rec.model_id}-{eval_res.stack_hash}.zip"
    resp = HttpResponse(content=zip_buf.getvalue(), content_type="application/zip")
    resp["Content-Disposition"] = f'attachment; filename="{filename}"'
    return resp
