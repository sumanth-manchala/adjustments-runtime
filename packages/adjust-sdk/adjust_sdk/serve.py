"""Lightweight HTTP + Arrow IPC server for a model team's adjustment container.

Usage inside a model team's Docker/OCP container:
    python -m adjust_sdk.serve --model examples.retail_credit_model:RetailCreditModel --port 9001

Uses only Python stdlib (`http.server`) + `pyarrow` + `adjust_sdk`, so model images
never need Django, DRF, FastAPI, or Iceberg/DB credentials.
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import struct
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pyarrow as pa

from adjust_sdk.model import AdjustmentModel
from adjust_sdk.rules import AdjustmentRule

ARROW_IPC_CONTENT_TYPE = "application/vnd.apache.arrow.stream"
FRAMED_EVAL_CONTENT_TYPE = "application/vnd.ccar.arrow-eval"


def table_to_ipc_bytes(table: pa.Table) -> bytes:
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    return sink.getvalue().to_pybytes()


def schema_to_ipc_bytes(schema: pa.Schema) -> bytes:
    return table_to_ipc_bytes(schema.empty_table())


def ipc_bytes_to_table(payload: bytes) -> pa.Table:
    reader = pa.ipc.open_stream(pa.py_buffer(payload))
    return reader.read_all()


def encode_eval_frame(
    base_table: pa.Table,
    rules: list[AdjustmentRule],
    params: dict[str, Any] | None = None,
) -> bytes:
    """Encode `(rules, params, base_table)` into a length-prefixed binary frame:
    [4-byte big-endian uint32 meta_len][UTF-8 JSON meta][Arrow IPC stream bytes].
    """
    meta = {
        "rules": [r.model_dump() for r in rules],
        "params": params or {},
    }
    meta_bytes = json.dumps(meta).encode("utf-8")
    arrow_bytes = table_to_ipc_bytes(base_table)
    return struct.pack(">I", len(meta_bytes)) + meta_bytes + arrow_bytes


def decode_eval_frame(payload: bytes) -> tuple[pa.Table, list[AdjustmentRule], dict[str, Any]]:
    if len(payload) < 4:
        raise ValueError("Invalid eval frame: payload shorter than 4-byte header")
    (meta_len,) = struct.unpack(">I", payload[:4])
    if len(payload) < 4 + meta_len:
        raise ValueError("Invalid eval frame: truncated JSON metadata")
    meta = json.loads(payload[4 : 4 + meta_len].decode("utf-8"))
    rules = [AdjustmentRule(**r) for r in meta.get("rules", [])]
    params = meta.get("params") or {}
    base_table = ipc_bytes_to_table(payload[4 + meta_len :])
    return base_table, rules, params


def load_model(entrypoint: str) -> AdjustmentModel:
    if ":" not in entrypoint:
        raise ValueError(f"Invalid model entrypoint '{entrypoint}': expected 'module.path:ClassName'")
    module_path, attr_name = entrypoint.split(":", 1)
    module = importlib.import_module(module_path)
    cls = getattr(module, attr_name)
    instance = cls()
    if not isinstance(instance, AdjustmentModel):
        raise TypeError(f"Entrypoint '{entrypoint}' did not return an AdjustmentModel instance")
    return instance


def create_model_http_server(
    model: AdjustmentModel,
    host: str = "127.0.0.1",
    port: int = 9001,
) -> ThreadingHTTPServer:
    schema_bytes = schema_to_ipc_bytes(model.describe())
    metadata_bytes = json.dumps(
        {
            "model_id": model.model_id,
            "display_name": model.display_name,
            "description": model.description,
            "iceberg_table": model.iceberg_table,
            "primary_metric": model.primary_metric,
            "version": model.version,
            "default_persona": str(model.default_persona),
        }
    ).encode("utf-8")

    class ModelHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Quiet per-request logs in high-frequency sidecar loopback
            return

        def _send_bytes(self, status: int, content_type: str, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            self._send_bytes(status, "application/json", json.dumps(payload).encode("utf-8"))

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/healthz":
                self._send_json(
                    HTTPStatus.OK,
                    {"status": "ok", "model_id": model.model_id, "version": model.version},
                )
                return
            if self.path == "/metadata":
                self._send_bytes(HTTPStatus.OK, "application/json", metadata_bytes)
                return
            if self.path == "/schema":
                self._send_bytes(HTTPStatus.OK, ARROW_IPC_CONTENT_TYPE, schema_bytes)
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"detail": f"Unknown path: {self.path}"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/evaluate":
                self._send_json(HTTPStatus.NOT_FOUND, {"detail": f"Unknown path: {self.path}"})
                return
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(content_length)
                base_table, rules, params = decode_eval_frame(raw)
                result_table = model.evaluate(base_table, rules, params=params)
                self._send_bytes(HTTPStatus.OK, ARROW_IPC_CONTENT_TYPE, table_to_ipc_bytes(result_table))
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"detail": str(exc)})

    return ThreadingHTTPServer((host, port), ModelHandler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve an AdjustmentModel over local HTTP + Arrow IPC.")
    parser.add_argument(
        "--model",
        default=os.environ.get("MODEL_ENTRYPOINT", ""),
        help="Python import path in 'module.path:ClassName' format (or MODEL_ENTRYPOINT env var).",
    )
    parser.add_argument("--host", default=os.environ.get("MODEL_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("MODEL_PORT", "9001")))
    args = parser.parse_args()

    if not args.model:
        raise SystemExit("Provide --model or set MODEL_ENTRYPOINT (e.g. examples.retail_credit_model:RetailCreditModel)")

    model = load_model(args.model)
    server = create_model_http_server(model, host=args.host, port=args.port)
    print(f"[adjust-sdk] Serving model '{model.model_id}' v{model.version} on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
