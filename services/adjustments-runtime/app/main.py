from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router as api_router
from app.config import Settings, get_settings
from app.db.session import build_engine, init_db
from app.iceberg.catalog import IcebergCatalogClient
from app.registry import create_default_registry
from app.worker.in_process import InProcessWorkerBackend


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = build_engine(cfg)
        session_factory = init_db(engine)
        registry = create_default_registry()
        iceberg = IcebergCatalogClient(cfg)
        worker = InProcessWorkerBackend(
            registry=registry,
            iceberg=iceberg,
            lru_maxsize=cfg.worker_lru_maxsize,
            simulated_startup_delay_ms=cfg.simulated_startup_delay_ms,
        )

        app.state.settings = cfg
        app.state.engine = engine
        app.state.session_factory = session_factory
        app.state.registry = registry
        app.state.iceberg = iceberg
        app.state.worker = worker

        yield
        engine.dispose()

    app = FastAPI(
        title="CCAR Generic Adjustments Runtime",
        version="0.1.0",
        description="Platform-owned control plane and simulated OCP sidecar serving Apache Arrow IPC.",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Arrow-Row-Count", "Content-Disposition"],
    )
    app.include_router(api_router)
    return app


app = create_app()
