from __future__ import annotations

import csv
import io
import json
import uuid
import zipfile
from typing import Any

import pyarrow as pa
from fastapi import APIRouter, HTTPException, Request, Response

from adjust_sdk import AdjustmentRule, Persona, SchemaManifest

from app.api.schemas import (
    AttributionRequest,
    AttributionResponse,
    AttributionStep,
    CommitRequest,
    CommitResponse,
    CreateSessionRequest,
    DraftResponse,
    EvaluateRequest,
    EvaluateResponse,
    ExportPackRequest,
    ModelInfo,
    QueryRequest,
    SaveDraftRequest,
    SchemaResponse,
    SessionResponse,
    SnapshotInfo,
)
from app.db.models import AdjustmentSetRecord, AuditEventRecord, DraftRecord, SessionRecord, utc_now

router = APIRouter(prefix="/api", tags=["adjustments"])


def _arrow_ipc_response(table: pa.Table) -> Response:
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    return Response(
        content=sink.getvalue().to_pybytes(),
        media_type="application/vnd.apache.arrow.stream",
        headers={"X-Arrow-Row-Count": str(table.num_rows)},
    )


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
            raise HTTPException(
                status_code=403,
                detail=(
                    f"Metric '{col.name}' is not editable by '{persona.value}' persona "
                    f"(allowed: {allowed})"
                ),
            )


def _parse_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def _get_session_or_404(request: Request, session_id: str) -> SessionRecord:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        rec = db.get(SessionRecord, session_id)
        if rec is None:
            raise HTTPException(status_code=404, detail=f"Session '{session_id}' not found")
        return rec


@router.get("/health")
def health(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    return {
        "status": "ok",
        "storage_mode": settings.storage_mode,
        "iceberg_warehouse": settings.resolved_iceberg_warehouse,
        "db_dialect": request.app.state.engine.dialect.name,
    }


@router.get("/models", response_model=list[ModelInfo])
def list_models(request: Request) -> list[ModelInfo]:
    registry = request.app.state.registry
    iceberg = request.app.state.iceberg
    out: list[ModelInfo] = []
    for m in registry.list_models():
        snaps = [
            SnapshotInfo(
                snapshot_id=str(s["snapshot_id"]),
                timestamp_ms=s["timestamp_ms"],
                operation=s["operation"],
                row_count=s["row_count"],
            )
            for s in iceberg.list_snapshots(m.iceberg_table)
        ]
        out.append(
            ModelInfo(
                model_id=m.model_id,
                display_name=m.display_name,
                description=m.description,
                iceberg_table=m.iceberg_table,
                primary_metric=m.primary_metric,
                version=m.version,
                default_persona=_normalize_persona(getattr(m, "default_persona", "risk")),
                snapshots=snaps,
            )
        )
    return out


@router.post("/sessions", response_model=SessionResponse)
def create_session(request: Request, body: CreateSessionRequest) -> SessionResponse:
    registry = request.app.state.registry
    iceberg = request.app.state.iceberg
    worker = request.app.state.worker
    SessionLocal = request.app.state.session_factory

    model = registry.get(body.model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"Model '{body.model_id}' not found")

    snapshots = iceberg.list_snapshots(model.iceberg_table)
    if not snapshots:
        raise HTTPException(
            status_code=409,
            detail=f"No Iceberg snapshots found for '{model.iceberg_table}'. Run seed_iceberg first.",
        )

    if body.snapshot_id is not None:
        target_snap = int(body.snapshot_id)
        if not any(int(s["snapshot_id"]) == target_snap for s in snapshots):
            raise HTTPException(status_code=404, detail=f"Snapshot '{body.snapshot_id}' not found")
    else:
        target_snap = int(snapshots[0]["snapshot_id"])

    status = worker.ensure_worker(model.model_id, target_snap)
    session_id = uuid.uuid4().hex[:16]
    resolved_persona = _normalize_persona(
        body.persona,
        default=_normalize_persona(getattr(model, "default_persona", "risk")),
    )

    with SessionLocal() as db:
        rec = SessionRecord(
            id=session_id,
            model_id=model.model_id,
            snapshot_id=target_snap,
            persona=resolved_persona,
            status=status.state,
            status_detail=status.detail,
            row_count=status.row_count,
        )
        db.add(rec)
        db.add(
            AuditEventRecord(
                session_id=session_id,
                event_type="SESSION_OPENED",
                actor="modeler",
                payload_json=json.dumps({
                    "model_id": model.model_id,
                    "snapshot_id": str(target_snap),
                    "persona": resolved_persona,
                    "status": status.state,
                }),
            )
        )
        db.commit()

    return SessionResponse(
        session_id=session_id,
        model_id=model.model_id,
        snapshot_id=str(target_snap),
        persona=resolved_persona,
        status=status.state,
        status_detail=status.detail,
        row_count=status.row_count,
        error=status.error,
    )


@router.get("/sessions/{session_id}/status", response_model=SessionResponse)
def get_session_status(request: Request, session_id: str) -> SessionResponse:
    rec = _get_session_or_404(request, session_id)
    worker = request.app.state.worker
    status = worker.get_status(rec.model_id, int(rec.snapshot_id))

    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        row = db.get(SessionRecord, session_id)
        if row is not None:
            row.status = status.state
            row.status_detail = status.detail
            row.row_count = status.row_count
            row.last_active_at = utc_now()
            db.commit()

    return SessionResponse(
        session_id=rec.id,
        model_id=rec.model_id,
        snapshot_id=str(rec.snapshot_id),
        persona=_normalize_persona(rec.persona),
        status=status.state,
        status_detail=status.detail,
        row_count=status.row_count,
        error=status.error,
    )


@router.get("/sessions/{session_id}/schema", response_model=SchemaResponse)
def get_session_schema(request: Request, session_id: str) -> SchemaResponse:
    rec = _get_session_or_404(request, session_id)
    model = request.app.state.registry.get(rec.model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"Model '{rec.model_id}' not found")
    worker = request.app.state.worker
    try:
        manifest, dim_values = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return SchemaResponse(
        session_id=rec.id,
        model_id=rec.model_id,
        snapshot_id=str(rec.snapshot_id),
        primary_metric=model.primary_metric,
        manifest=manifest,
        dimension_values=dim_values,
    )


@router.post("/sessions/{session_id}/evaluate", response_model=EvaluateResponse)
def evaluate_session(request: Request, session_id: str, body: EvaluateRequest) -> EvaluateResponse:
    rec = _get_session_or_404(request, session_id)
    worker = request.app.state.worker
    session_persona = _normalize_persona(rec.persona)
    try:
        manifest, _ = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest, body.rules, session_persona)
        res = worker.evaluate(rec.model_id, int(rec.snapshot_id), body.rules, params=body.params)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return EvaluateResponse(
        session_id=rec.id,
        stack_hash=res.stack_hash,
        elapsed_ms=res.elapsed_ms,
        cache_hit=res.cache_hit,
        row_count=res.row_count,
    )


@router.post("/sessions/{session_id}/query")
def query_session_arrow(request: Request, session_id: str, body: QueryRequest) -> Response:
    rec = _get_session_or_404(request, session_id)
    worker = request.app.state.worker
    stack_hash = body.stack_hash
    try:
        if body.rules is not None:
            stack_hash = worker.evaluate(rec.model_id, int(rec.snapshot_id), body.rules).stack_hash
        elif not stack_hash:
            stack_hash = worker.evaluate(rec.model_id, int(rec.snapshot_id), []).stack_hash

        tbl = worker.query_pivot(
            rec.model_id,
            int(rec.snapshot_id),
            stack_hash=stack_hash,
            group_by=body.group_by,
            filters=body.filters,
            metrics=body.metrics,
        )
    except KeyError:
        # Transparently recompute baseline if evicted; client should resend rules if non-empty
        raise HTTPException(status_code=409, detail="Cached adjustment stack expired; please re-evaluate.")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return _arrow_ipc_response(tbl)


@router.post("/sessions/{session_id}/attribution", response_model=AttributionResponse)
def attribution_waterfall(request: Request, session_id: str, body: AttributionRequest) -> AttributionResponse:
    rec = _get_session_or_404(request, session_id)
    worker = request.app.state.worker
    session_persona = _normalize_persona(rec.persona)
    try:
        manifest, _ = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest, body.rules, session_persona)
        steps_raw = worker.compute_attribution(
            rec.model_id,
            int(rec.snapshot_id),
            rules=body.rules,
            target_metric=body.target_metric,
            filters=body.filters,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return AttributionResponse(
        session_id=rec.id,
        target_metric=body.target_metric,
        steps=[AttributionStep(**s) for s in steps_raw],
    )


@router.post("/sessions/{session_id}/commit", response_model=CommitResponse)
def commit_adjustment_set(request: Request, session_id: str, body: CommitRequest) -> CommitResponse:
    rec = _get_session_or_404(request, session_id)
    model = request.app.state.registry.get(rec.model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"Model '{rec.model_id}' not found")
    worker = request.app.state.worker
    SessionLocal = request.app.state.session_factory
    resolved_persona = _normalize_persona(body.persona, default=_normalize_persona(rec.persona))
    manifest_schema, _ = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    _validate_rules_for_persona(manifest_schema, body.rules, resolved_persona)

    eval_res = worker.evaluate(rec.model_id, int(rec.snapshot_id), body.rules)
    metric = body.target_metric or model.primary_metric
    steps = worker.compute_attribution(
        rec.model_id,
        int(rec.snapshot_id),
        rules=body.rules,
        target_metric=metric,
        filters=body.filters,
    )
    summary = {
        "target_metric": metric,
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in body.rules if r.enabled]),
    }

    commit_id = uuid.uuid4().hex[:16]
    rules_payload = [r.model_dump() for r in body.rules]
    governance_payload = body.governance_metadata or {}

    with SessionLocal() as db:
        adj_rec = AdjustmentSetRecord(
            id=commit_id,
            session_id=rec.id,
            model_id=rec.model_id,
            snapshot_id=int(rec.snapshot_id),
            persona=resolved_persona,
            name=body.name,
            rationale=body.rationale,
            created_by=body.created_by,
            rules_json=json.dumps(rules_payload),
            stack_hash=eval_res.stack_hash,
            summary_json=json.dumps(summary),
            governance_json=json.dumps(governance_payload),
        )
        db.add(adj_rec)
        db.add(
            AuditEventRecord(
                session_id=rec.id,
                event_type="ADJUSTMENT_SET_COMMITTED",
                actor=body.created_by,
                payload_json=json.dumps({
                    "commit_id": commit_id,
                    "name": body.name,
                    "persona": resolved_persona,
                    "snapshot_id": str(rec.snapshot_id),
                    "stack_hash": eval_res.stack_hash,
                    "summary": summary,
                    "governance_metadata": governance_payload,
                }),
            )
        )
        db.commit()
        db.refresh(adj_rec)

    return CommitResponse(
        id=adj_rec.id,
        session_id=adj_rec.session_id,
        model_id=adj_rec.model_id,
        snapshot_id=str(adj_rec.snapshot_id),
        persona=_normalize_persona(adj_rec.persona),
        name=adj_rec.name,
        rationale=adj_rec.rationale,
        created_by=adj_rec.created_by,
        stack_hash=adj_rec.stack_hash,
        rules=body.rules,
        summary=summary,
        governance_metadata=governance_payload,
        created_at=adj_rec.created_at,
    )


@router.post("/sessions/{session_id}/drafts", response_model=DraftResponse)
def save_draft(request: Request, session_id: str, body: SaveDraftRequest) -> DraftResponse:
    rec = _get_session_or_404(request, session_id)
    model = request.app.state.registry.get(rec.model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"Model '{rec.model_id}' not found")
    worker = request.app.state.worker
    SessionLocal = request.app.state.session_factory
    resolved_persona = _normalize_persona(body.persona, default=_normalize_persona(rec.persona))
    manifest_schema, _ = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
    _validate_rules_for_persona(manifest_schema, body.rules, resolved_persona)

    eval_res = worker.evaluate(rec.model_id, int(rec.snapshot_id), body.rules)
    metric = body.target_metric or model.primary_metric
    steps = worker.compute_attribution(
        rec.model_id,
        int(rec.snapshot_id),
        rules=body.rules,
        target_metric=metric,
        filters=body.filters,
    )
    summary = {
        "target_metric": metric,
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in body.rules if r.enabled]),
    }
    rules_payload = [r.model_dump() for r in body.rules]
    governance_payload = body.governance_metadata or {}

    with SessionLocal() as db:
        draft: DraftRecord | None = None
        if body.draft_id:
            draft = db.get(DraftRecord, body.draft_id)
        if draft is None:
            draft = DraftRecord(
                id=uuid.uuid4().hex[:16],
                session_id=rec.id,
                model_id=rec.model_id,
                snapshot_id=int(rec.snapshot_id),
                persona=resolved_persona,
                name=body.name,
                notes=body.notes,
                updated_by=body.updated_by,
                rules_json=json.dumps(rules_payload),
                stack_hash=eval_res.stack_hash,
                summary_json=json.dumps(summary),
                governance_json=json.dumps(governance_payload),
            )
            db.add(draft)
            event_type = "DRAFT_CREATED"
        else:
            draft.session_id = rec.id
            draft.snapshot_id = int(rec.snapshot_id)
            draft.persona = resolved_persona
            draft.name = body.name
            draft.notes = body.notes
            draft.updated_by = body.updated_by
            draft.rules_json = json.dumps(rules_payload)
            draft.stack_hash = eval_res.stack_hash
            draft.summary_json = json.dumps(summary)
            draft.governance_json = json.dumps(governance_payload)
            draft.updated_at = utc_now()
            event_type = "DRAFT_UPDATED"

        db.add(
            AuditEventRecord(
                session_id=rec.id,
                event_type=event_type,
                actor=body.updated_by,
                payload_json=json.dumps({
                    "draft_id": draft.id,
                    "name": draft.name,
                    "persona": resolved_persona,
                    "snapshot_id": str(rec.snapshot_id),
                    "stack_hash": eval_res.stack_hash,
                }),
            )
        )
        db.commit()
        db.refresh(draft)

    return DraftResponse(
        id=draft.id,
        session_id=draft.session_id,
        model_id=draft.model_id,
        snapshot_id=str(draft.snapshot_id),
        persona=_normalize_persona(draft.persona),
        name=draft.name,
        notes=draft.notes,
        updated_by=draft.updated_by,
        stack_hash=draft.stack_hash,
        rules=body.rules,
        summary=summary,
        governance_metadata=governance_payload,
        created_at=draft.created_at,
        updated_at=draft.updated_at,
    )


@router.get("/drafts", response_model=list[DraftResponse])
def list_all_drafts(request: Request) -> list[DraftResponse]:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        rows = (
            db.query(DraftRecord)
            .order_by(DraftRecord.updated_at.desc())
            .limit(100)
            .all()
        )
        return [
            DraftResponse(
                id=r.id,
                session_id=r.session_id,
                model_id=r.model_id,
                snapshot_id=str(r.snapshot_id),
                persona=_normalize_persona(r.persona),
                name=r.name,
                notes=r.notes,
                updated_by=r.updated_by,
                stack_hash=r.stack_hash,
                rules=json.loads(r.rules_json),
                summary=json.loads(r.summary_json),
                governance_metadata=_parse_json_dict(r.governance_json),
                created_at=r.created_at,
                updated_at=r.updated_at,
            )
            for r in rows
        ]


@router.get("/models/{model_id}/drafts", response_model=list[DraftResponse])
def list_model_drafts(request: Request, model_id: str) -> list[DraftResponse]:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        rows = (
            db.query(DraftRecord)
            .filter(DraftRecord.model_id == model_id)
            .order_by(DraftRecord.updated_at.desc())
            .limit(50)
            .all()
        )
        return [
            DraftResponse(
                id=r.id,
                session_id=r.session_id,
                model_id=r.model_id,
                snapshot_id=str(r.snapshot_id),
                persona=_normalize_persona(r.persona),
                name=r.name,
                notes=r.notes,
                updated_by=r.updated_by,
                stack_hash=r.stack_hash,
                rules=json.loads(r.rules_json),
                summary=json.loads(r.summary_json),
                governance_metadata=_parse_json_dict(r.governance_json),
                created_at=r.created_at,
                updated_at=r.updated_at,
            )
            for r in rows
        ]


@router.delete("/drafts/{draft_id}")
def delete_draft(request: Request, draft_id: str) -> dict[str, Any]:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        draft = db.get(DraftRecord, draft_id)
        if draft is None:
            raise HTTPException(status_code=404, detail=f"Draft '{draft_id}' not found")
        db.delete(draft)
        db.commit()
    return {"deleted": True, "id": draft_id}


@router.get("/commits", response_model=list[CommitResponse])
def list_all_commits(request: Request) -> list[CommitResponse]:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        rows = (
            db.query(AdjustmentSetRecord)
            .order_by(AdjustmentSetRecord.created_at.desc())
            .limit(100)
            .all()
        )
        return [
            CommitResponse(
                id=r.id,
                session_id=r.session_id,
                model_id=r.model_id,
                snapshot_id=str(r.snapshot_id),
                persona=_normalize_persona(r.persona),
                name=r.name,
                rationale=r.rationale,
                created_by=r.created_by,
                stack_hash=r.stack_hash,
                rules=json.loads(r.rules_json),
                summary=json.loads(r.summary_json),
                governance_metadata=_parse_json_dict(r.governance_json),
                created_at=r.created_at,
            )
            for r in rows
        ]


@router.get("/models/{model_id}/commits", response_model=list[CommitResponse])
def list_model_commits(request: Request, model_id: str) -> list[CommitResponse]:
    SessionLocal = request.app.state.session_factory
    with SessionLocal() as db:
        rows = (
            db.query(AdjustmentSetRecord)
            .filter(AdjustmentSetRecord.model_id == model_id)
            .order_by(AdjustmentSetRecord.created_at.desc())
            .limit(50)
            .all()
        )
        return [
            CommitResponse(
                id=r.id,
                session_id=r.session_id,
                model_id=r.model_id,
                snapshot_id=str(r.snapshot_id),
                persona=_normalize_persona(r.persona),
                name=r.name,
                rationale=r.rationale,
                created_by=r.created_by,
                stack_hash=r.stack_hash,
                rules=json.loads(r.rules_json),
                summary=json.loads(r.summary_json),
                governance_metadata=_parse_json_dict(r.governance_json),
                created_at=r.created_at,
            )
            for r in rows
        ]


@router.post("/sessions/{session_id}/export-pack")
def export_audit_pack(request: Request, session_id: str, body: ExportPackRequest) -> Response:
    rec = _get_session_or_404(request, session_id)
    model = request.app.state.registry.get(rec.model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"Model '{rec.model_id}' not found")
    worker = request.app.state.worker
    SessionLocal = request.app.state.session_factory

    metric = body.target_metric or model.primary_metric
    resolved_persona = _normalize_persona(body.persona, default=_normalize_persona(rec.persona))
    try:
        manifest_schema, _ = worker.get_schema_info(rec.model_id, int(rec.snapshot_id))
        _validate_rules_for_persona(manifest_schema, body.rules, resolved_persona)
        eval_res = worker.evaluate(rec.model_id, int(rec.snapshot_id), body.rules)
        steps = worker.compute_attribution(
            rec.model_id,
            int(rec.snapshot_id),
            rules=body.rules,
            target_metric=metric,
            filters=body.filters,
        )

        pivot_cols: list[str] = []
        for col in body.group_by:
            if col not in pivot_cols:
                pivot_cols.append(col)
        time_col = body.time_axis or (manifest_schema.time_axis.name if manifest_schema.time_axis else None)
        if not pivot_cols and manifest_schema.dimensions:
            pivot_cols.append(manifest_schema.dimensions[0].name)
        if time_col and time_col not in pivot_cols:
            pivot_cols.append(time_col)

        pivot_tbl = worker.query_pivot(
            rec.model_id,
            int(rec.snapshot_id),
            stack_hash=eval_res.stack_hash,
            group_by=pivot_cols,
            filters=body.filters,
            metrics=[metric],
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    summary = {
        "base_value": steps[0]["value"] if steps else 0.0,
        "final_value": steps[-1]["value"] if steps else 0.0,
        "total_delta": steps[-1]["delta"] if steps else 0.0,
        "rule_count": len([r for r in body.rules if r.enabled]),
    }

    governance_payload = body.governance_metadata or {}

    audit_manifest = {
        "session_id": rec.id,
        "model_id": rec.model_id,
        "model_version": model.version,
        "snapshot_id": str(rec.snapshot_id),
        "persona": resolved_persona,
        "stack_hash": eval_res.stack_hash,
        "target_metric": metric,
        "exported_at": utc_now().isoformat(),
        "created_by": body.created_by,
        "name": body.name,
        "rationale": body.rationale,
        "filters": body.filters,
        "governance_metadata": governance_payload,
        "summary": summary,
    }

    rules_json = json.dumps([r.model_dump() for r in body.rules], indent=2)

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

    with SessionLocal() as db:
        db.add(
            AuditEventRecord(
                session_id=rec.id,
                event_type="AUDIT_PACK_EXPORTED",
                actor=body.created_by,
                payload_json=json.dumps({
                    "name": body.name,
                    "snapshot_id": str(rec.snapshot_id),
                    "stack_hash": eval_res.stack_hash,
                    "target_metric": metric,
                    "summary": summary,
                }),
            )
        )
        db.commit()

    filename = f"sr11-7-audit-pack-{rec.model_id}-{eval_res.stack_hash}.zip"
    return Response(
        content=zip_buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
