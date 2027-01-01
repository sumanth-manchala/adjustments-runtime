from __future__ import annotations

import threading
from dataclasses import dataclass

from app.config import Settings, get_settings
from app.iceberg.catalog import IcebergCatalogClient
from app.registry import ModelRegistry, create_default_registry
from app.worker.in_process import InProcessWorkerBackend
from app.worker.ocp_pod import OcpPodWorkerBackend
from app.worker.protocol import WorkerBackend


@dataclass
class RuntimeServices:
    settings: Settings
    registry: ModelRegistry
    iceberg: IcebergCatalogClient
    worker: WorkerBackend


_lock = threading.Lock()
_runtime: RuntimeServices | None = None


def get_runtime() -> RuntimeServices:
    global _runtime
    if _runtime is not None:
        return _runtime
    with _lock:
        if _runtime is None:
            cfg = get_settings()
            registry = create_default_registry()
            iceberg = IcebergCatalogClient(cfg)
            worker: WorkerBackend
            if cfg.worker_backend == "ocp":
                worker = OcpPodWorkerBackend(cfg)
            else:
                worker = InProcessWorkerBackend(
                    registry=registry,
                    iceberg=iceberg,
                    lru_maxsize=cfg.worker_lru_maxsize,
                    simulated_startup_delay_ms=cfg.simulated_startup_delay_ms,
                )
            _runtime = RuntimeServices(
                settings=cfg,
                registry=registry,
                iceberg=iceberg,
                worker=worker,
            )
    return _runtime


def reset_runtime() -> None:
    global _runtime
    with _lock:
        _runtime = None
        get_settings.cache_clear()
