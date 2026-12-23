from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

import pyarrow as pa

from adjust_sdk import AdjustmentRule, SchemaManifest


@dataclass
class WorkerStatus:
    state: str  # STARTING | LOADING_DATA | READY | FAILED
    detail: str
    row_count: int = 0
    error: str | None = None


@dataclass
class EvalResult:
    stack_hash: str
    elapsed_ms: float
    cache_hit: bool
    row_count: int


class WorkerBackend(Protocol):
    """Exact boundary between the central Adjustments Runtime and a model worker.

    Phase 1: InProcessWorkerBackend runs InMemorySidecarEngine directly.
    Phase 2: OcpPodWorker spawns a Pod (Platform Sidecar + Team Model Image)
             and proxies these exact methods over HTTP/Arrow IPC to the Sidecar.
    """

    def ensure_worker(self, model_id: str, snapshot_id: int) -> WorkerStatus: ...

    def get_status(self, model_id: str, snapshot_id: int) -> WorkerStatus: ...

    def get_schema_info(self, model_id: str, snapshot_id: int) -> tuple[SchemaManifest, dict[str, list[Any]]]: ...

    def evaluate(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> EvalResult: ...

    def query_pivot(
        self,
        model_id: str,
        snapshot_id: int,
        stack_hash: str,
        group_by: list[str],
        filters: dict[str, list[Any]],
        metrics: list[str] | None = None,
    ) -> pa.Table: ...

    def compute_attribution(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        target_metric: str,
        filters: dict[str, list[Any]],
    ) -> list[dict[str, Any]]: ...
