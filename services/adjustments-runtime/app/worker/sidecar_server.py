"""Platform Sidecar HTTP + Arrow IPC server for Phase 2 OCP Worker Pods.

Runs as Container 1 inside each `(model_id, snapshot_id)` OCP Worker Pod:
  - In parallel: loads the Iceberg snapshot into Arrow RAM AND waits for Container 2
    (the team's Model Image running `python -m adjust_sdk.serve` on 127.0.0.1:9001).
  - Wraps `InMemorySidecarEngine` with a `RemoteModelProxy` so DuckDB pivoting,
    LRU caching, and SR 11-7 attribution work identically to Phase 1.
  - Exposes `/healthz`, `/status`, `/schema`, `/evaluate`, `/query` (Arrow IPC),
    and `/attribution` on `:9000` for `OcpPodWorkerBackend` to call.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import httpx
import pyarrow as pa

from adjust_sdk.model import AdjustmentModel
from adjust_sdk.rules import AdjustmentRule
from adjust_sdk.schema import Persona
from adjust_sdk.serve import (
    ARROW_IPC_CONTENT_TYPE,
    FRAMED_EVAL_CONTENT_TYPE,
    encode_eval_frame,
    ipc_bytes_to_table,
    table_to_ipc_bytes,
)
from app.config import Settings
from app.iceberg.catalog import IcebergCatalogClient
from app.worker.protocol import WorkerStatus
from app.worker.sidecar_engine import InMemorySidecarEngine


class RemoteModelProxy(AdjustmentModel):
    """Proxies `AdjustmentModel.describe()` and `evaluate()` to Container 2 over localhost Arrow IPC."""

    def __init__(self, model_url: str, *, timeout_seconds: float = 60.0) -> None:
        self.model_url = model_url.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self._client = httpx.Client(base_url=self.model_url, timeout=timeout_seconds)

        meta_resp = self._client.get("/metadata")
        meta_resp.raise_for_status()
        meta = meta_resp.json()
        self.model_id = str(meta["model_id"])
        self.display_name = str(meta["display_name"])
        self.description = str(meta.get("description", ""))
        self.iceberg_table = str(meta["iceberg_table"])
        self.primary_metric = str(meta["primary_metric"])
        self.version = str(meta.get("version", "1.0.0"))
        self.default_persona = Persona(str(meta.get("default_persona", "risk")))

        schema_resp = self._client.get("/schema")
        schema_resp.raise_for_status()
        self._schema: pa.Schema = ipc_bytes_to_table(schema_resp.content).schema

    def describe(self) -> pa.Schema:
        return self._schema

    def evaluate(
        self,
        base_table: pa.Table,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> pa.Table:
        frame = encode_eval_frame(base_table, rules, params=params)
        resp = self._client.post(
            "/evaluate",
            content=frame,
            headers={"Content-Type": FRAMED_EVAL_CONTENT_TYPE},
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Model container evaluate failed ({resp.status_code}): {resp.text}")
        return ipc_bytes_to_table(resp.content)

    def close(self) -> None:
        self._client.close()


def _wait_for_model_container(model_url: str, timeout_seconds: float = 120.0) -> None:
    deadline = time.monotonic() + timeout_seconds
    url = f"{model_url.rstrip('/')}/healthz"
    last_err = ""
    while time.monotonic() < deadline:
        try:
            resp = httpx.get(url, timeout=2.0)
            if resp.status_code == 200:
                return
            last_err = f"HTTP {resp.status_code}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.25)
    raise TimeoutError(f"Model container at {url} did not become healthy within {timeout_seconds}s ({last_err})")


class SidecarState:
    def __init__(
        self,
        *,
        model_url: str,
        iceberg_table: str,
        snapshot_id: int,
        settings: Settings,
        lru_maxsize: int = 32,
        model_wait_timeout: float = 120.0,
    ) -> None:
        self.model_url = model_url
        self.iceberg_table = iceberg_table
        self.snapshot_id = snapshot_id
        self.settings = settings
        self.lru_maxsize = lru_maxsize
        self.model_wait_timeout = model_wait_timeout

        self._lock = threading.Lock()
        self.status = WorkerStatus(state="STARTING", detail="Booting platform sidecar")
        self.engine: InMemorySidecarEngine | None = None
        self.last_active_ts: float = time.time()

    def touch(self) -> None:
        with self._lock:
            self.last_active_ts = time.time()

    def bootstrap_async(self) -> None:
        thread = threading.Thread(target=self._bootstrap, daemon=True)
        thread.start()

    def _bootstrap(self) -> None:
        try:
            with self._lock:
                self.status = WorkerStatus(
                    state="LOADING_DATA",
                    detail=f"Loading Iceberg snapshot {self.snapshot_id} and waiting for model container",
                )

            iceberg = IcebergCatalogClient(self.settings)

            def _load_arrow() -> pa.Table:
                _, tbl = iceberg.load_snapshot_arrow(self.iceberg_table, self.snapshot_id)
                return tbl

            def _connect_model() -> RemoteModelProxy:
                _wait_for_model_container(self.model_url, timeout_seconds=self.model_wait_timeout)
                return RemoteModelProxy(self.model_url)

            # Parallel startup: read Iceberg snapshot while waiting for team's model container
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                arrow_future = pool.submit(_load_arrow)
                model_future = pool.submit(_connect_model)
                arrow_tbl = arrow_future.result()
                remote_model = model_future.result()

            engine = InMemorySidecarEngine(remote_model, arrow_tbl, lru_maxsize=self.lru_maxsize)
            with self._lock:
                self.engine = engine
                self.last_active_ts = time.time()
                self.status = WorkerStatus(
                    state="READY",
                    detail="OCP platform sidecar ready",
                    row_count=engine.row_count,
                )
        except Exception as exc:
            with self._lock:
                self.status = WorkerStatus(
                    state="FAILED",
                    detail="Sidecar bootstrap failed",
                    error=str(exc),
                )


def create_sidecar_http_server(
    state: SidecarState,
    host: str = "0.0.0.0",
    port: int = 9000,
) -> ThreadingHTTPServer:
    class SidecarHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_bytes(self, status: int, content_type: str, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            self._send_bytes(status, "application/json", json.dumps(payload).encode("utf-8"))

        def _read_json(self) -> dict[str, Any]:
            content_length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(content_length) if content_length > 0 else b"{}"
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ValueError("Expected JSON object")
            return parsed

        def _require_engine(self) -> InMemorySidecarEngine | None:
            engine = state.engine
            if engine is None:
                self._send_json(
                    HTTPStatus.SERVICE_UNAVAILABLE,
                    {"detail": state.status.error or f"Sidecar not ready (state={state.status.state})"},
                )
                return None
            state.touch()
            return engine

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/healthz":
                self._send_json(HTTPStatus.OK, {"status": "ok", "state": state.status.state})
                return
            if self.path == "/status":
                st = state.status
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "state": st.state,
                        "detail": st.detail,
                        "row_count": st.row_count,
                        "error": st.error,
                        "last_active_ts": state.last_active_ts,
                    },
                )
                return
            if self.path == "/schema":
                engine = self._require_engine()
                if engine is None:
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "manifest": engine.manifest.model_dump(),
                        "dimension_values": engine.dimension_values,
                    },
                )
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"detail": f"Unknown path: {self.path}"})

        def do_POST(self) -> None:  # noqa: N802
            engine = self._require_engine()
            if engine is None:
                return
            try:
                body = self._read_json()
                if self.path == "/evaluate":
                    rules = [AdjustmentRule(**r) for r in body.get("rules", [])]
                    params = body.get("params") or None
                    res = engine.evaluate(rules, params=params)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "stack_hash": res.stack_hash,
                            "elapsed_ms": res.elapsed_ms,
                            "cache_hit": res.cache_hit,
                            "row_count": res.row_count,
                        },
                    )
                    return

                if self.path == "/query":
                    stack_hash = str(body["stack_hash"])
                    group_by = [str(g) for g in body.get("group_by", [])]
                    filters = body.get("filters") or {}
                    metrics = body.get("metrics")
                    arrow_tbl = engine.query_pivot(stack_hash, group_by, filters, metrics)
                    self._send_bytes(HTTPStatus.OK, ARROW_IPC_CONTENT_TYPE, table_to_ipc_bytes(arrow_tbl))
                    return

                if self.path == "/attribution":
                    rules = [AdjustmentRule(**r) for r in body.get("rules", [])]
                    target_metric = str(body["target_metric"])
                    filters = body.get("filters") or {}
                    steps = engine.compute_attribution(rules, target_metric, filters)
                    self._send_json(HTTPStatus.OK, {"steps": steps})
                    return

                self._send_json(HTTPStatus.NOT_FOUND, {"detail": f"Unknown path: {self.path}"})
            except KeyError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"detail": str(exc)})
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"detail": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"detail": str(exc)})

    return ThreadingHTTPServer((host, port), SidecarHandler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the OCP Platform Sidecar HTTP + Arrow IPC server.")
    parser.add_argument("--host", default=os.environ.get("SIDECAR_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("SIDECAR_PORT", "9000")))
    parser.add_argument("--model-url", default=os.environ.get("MODEL_CONTAINER_URL", "http://127.0.0.1:9001"))
    parser.add_argument("--iceberg-table", default=os.environ.get("ICEBERG_TABLE", ""))
    parser.add_argument("--snapshot-id", type=int, default=int(os.environ.get("ICEBERG_SNAPSHOT_ID", "0")))
    parser.add_argument("--lru-maxsize", type=int, default=int(os.environ.get("WORKER_LRU_MAXSIZE", "32")))
    args = parser.parse_args()

    if not args.iceberg_table or not args.snapshot_id:
        raise SystemExit("Provide --iceberg-table and --snapshot-id (or set ICEBERG_TABLE / ICEBERG_SNAPSHOT_ID)")

    settings = Settings.from_env()
    state = SidecarState(
        model_url=args.model_url,
        iceberg_table=args.iceberg_table,
        snapshot_id=args.snapshot_id,
        settings=settings,
        lru_maxsize=args.lru_maxsize,
    )
    state.bootstrap_async()

    server = create_sidecar_http_server(state, host=args.host, port=args.port)
    print(
        f"[sidecar] Listening on http://{args.host}:{args.port} "
        f"(table={args.iceberg_table}, snapshot={args.snapshot_id}, model={args.model_url})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
