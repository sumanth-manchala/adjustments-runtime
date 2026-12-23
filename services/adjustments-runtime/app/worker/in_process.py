from __future__ import annotations

import threading
import time
from typing import Any

import pyarrow as pa

from adjust_sdk import AdjustmentRule, SchemaManifest
from app.iceberg.catalog import IcebergCatalogClient
from app.registry import ModelRegistry
from app.worker.protocol import EvalResult, WorkerStatus
from app.worker.sidecar_engine import InMemorySidecarEngine


class InProcessWorkerBackend:
    """Phase 1 warm worker pool simulating OCP Pod-per-(model_id, snapshot_id).

    Swap this class with `OcpPodWorkerBackend` in Phase 2 without changing API routes or UI.
    """

    def __init__(
        self,
        registry: ModelRegistry,
        iceberg: IcebergCatalogClient,
        *,
        lru_maxsize: int = 32,
        simulated_startup_delay_ms: int = 0,
    ) -> None:
        self.registry = registry
        self.iceberg = iceberg
        self.lru_maxsize = lru_maxsize
        self.simulated_startup_delay_ms = simulated_startup_delay_ms
        self._lock = threading.Lock()
        self._engines: dict[tuple[str, int], InMemorySidecarEngine] = {}
        self._statuses: dict[tuple[str, int], WorkerStatus] = {}

    def _load_worker(self, model_id: str, snapshot_id: int) -> None:
        key = (model_id, snapshot_id)
        try:
            model = self.registry.get(model_id)
            if model is None:
                raise ValueError(f"Unknown model_id '{model_id}'")

            with self._lock:
                self._statuses[key] = WorkerStatus(
                    state="LOADING_DATA",
                    detail=f"Reading Iceberg snapshot {snapshot_id} from {model.iceberg_table}",
                )

            if self.simulated_startup_delay_ms > 0:
                time.sleep(self.simulated_startup_delay_ms / 1000.0)

            _, arrow_tbl = self.iceberg.load_snapshot_arrow(model.iceberg_table, snapshot_id)
            engine = InMemorySidecarEngine(model, arrow_tbl, lru_maxsize=self.lru_maxsize)

            with self._lock:
                self._engines[key] = engine
                self._statuses[key] = WorkerStatus(
                    state="READY",
                    detail="In-memory sidecar ready",
                    row_count=engine.row_count,
                )
        except Exception as exc:
            with self._lock:
                self._statuses[key] = WorkerStatus(
                    state="FAILED",
                    detail="Worker startup failed",
                    error=str(exc),
                )

    def ensure_worker(self, model_id: str, snapshot_id: int) -> WorkerStatus:
        key = (model_id, snapshot_id)
        with self._lock:
            existing = self._statuses.get(key)
            if existing is not None and existing.state in ("READY", "STARTING", "LOADING_DATA"):
                return existing
            self._statuses[key] = WorkerStatus(
                state="STARTING",
                detail="Allocating in-memory worker slot",
            )

        if self.simulated_startup_delay_ms > 0:
            thread = threading.Thread(target=self._load_worker, args=(model_id, snapshot_id), daemon=True)
            thread.start()
            return self.get_status(model_id, snapshot_id)

        self._load_worker(model_id, snapshot_id)
        return self.get_status(model_id, snapshot_id)

    def get_status(self, model_id: str, snapshot_id: int) -> WorkerStatus:
        with self._lock:
            status = self._statuses.get((model_id, snapshot_id))
            if status is None:
                return WorkerStatus(state="STARTING", detail="Worker not yet initialized")
            return status

    def _require_engine(self, model_id: str, snapshot_id: int) -> InMemorySidecarEngine:
        with self._lock:
            engine = self._engines.get((model_id, snapshot_id))
        if engine is None:
            status = self.ensure_worker(model_id, snapshot_id)
            if status.state == "FAILED":
                raise RuntimeError(status.error or "Worker failed to start")
            with self._lock:
                engine = self._engines.get((model_id, snapshot_id))
        if engine is None:
            raise RuntimeError("Worker is still starting up")
        return engine

    def get_schema_info(self, model_id: str, snapshot_id: int) -> tuple[SchemaManifest, dict[str, list[Any]]]:
        engine = self._require_engine(model_id, snapshot_id)
        return engine.manifest, engine.dimension_values

    def evaluate(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> EvalResult:
        engine = self._require_engine(model_id, snapshot_id)
        return engine.evaluate(rules, params=params)

    def query_pivot(
        self,
        model_id: str,
        snapshot_id: int,
        stack_hash: str,
        group_by: list[str],
        filters: dict[str, list[Any]],
        metrics: list[str] | None = None,
    ) -> pa.Table:
        engine = self._require_engine(model_id, snapshot_id)
        return engine.query_pivot(stack_hash, group_by, filters, metrics)

    def compute_attribution(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        target_metric: str,
        filters: dict[str, list[Any]],
    ) -> list[dict[str, Any]]:
        engine = self._require_engine(model_id, snapshot_id)
        return engine.compute_attribution(rules, target_metric, filters)
