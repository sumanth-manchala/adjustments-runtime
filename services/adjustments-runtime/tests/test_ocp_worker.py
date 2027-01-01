"""Tests for Phase 2 OCP WorkerBackend, Sidecar HTTP/Arrow server, and adjust_sdk.serve."""

from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from kubernetes import client as k8s_client
from kubernetes.client.exceptions import ApiException

from adjust_sdk import AdjustmentRule
from adjust_sdk.serve import create_model_http_server
from app.config import Settings
from app.iceberg.catalog import IcebergCatalogClient
from app.worker.ocp_pod import (
    WORKER_LABEL_APP,
    WORKER_LABEL_MANAGED,
    OcpPodWorkerBackend,
    worker_resource_name,
)
from app.worker.sidecar_server import SidecarState, create_sidecar_http_server
from examples.retail_credit_model import RetailCreditModel, generate_retail_credit_base


class FakeCoreV1Api:
    """In-memory mock of kubernetes.client.CoreV1Api for unit testing OcpPodWorkerBackend."""

    def __init__(self) -> None:
        self.pods: dict[tuple[str, str], Any] = {}
        self.services: dict[tuple[str, str], Any] = {}
        self.deleted_pods: list[str] = []
        self.deleted_services: list[str] = []

    def read_namespaced_pod(self, name: str, namespace: str) -> Any:
        pod = self.pods.get((namespace, name))
        if pod is None:
            raise ApiException(status=404, reason="Not Found")
        return pod

    def create_namespaced_pod(self, namespace: str, body: Any) -> Any:
        name = body.metadata.name
        if (namespace, name) in self.pods:
            raise ApiException(status=409, reason="Already Exists")
        body.status = k8s_client.V1PodStatus(phase="Running", container_statuses=[])
        body.metadata.creation_timestamp = datetime.now(timezone.utc)
        self.pods[(namespace, name)] = body
        return body

    def delete_namespaced_pod(self, name: str, namespace: str) -> None:
        if (namespace, name) not in self.pods:
            raise ApiException(status=404, reason="Not Found")
        del self.pods[(namespace, name)]
        self.deleted_pods.append(name)

    def read_namespaced_service(self, name: str, namespace: str) -> Any:
        svc = self.services.get((namespace, name))
        if svc is None:
            raise ApiException(status=404, reason="Not Found")
        return svc

    def create_namespaced_service(self, namespace: str, body: Any) -> Any:
        name = body.metadata.name
        if (namespace, name) in self.services:
            raise ApiException(status=409, reason="Already Exists")
        self.services[(namespace, name)] = body
        return body

    def delete_namespaced_service(self, name: str, namespace: str) -> None:
        if (namespace, name) not in self.services:
            raise ApiException(status=404, reason="Not Found")
        del self.services[(namespace, name)]
        self.deleted_services.append(name)

    def list_namespaced_pod(self, namespace: str, label_selector: str = "") -> Any:
        items = [p for (ns, _), p in self.pods.items() if ns == namespace]
        return SimpleNamespace(items=items)


def test_ocp_pod_spec_restricted_scc_and_credential_isolation(tmp_path: Path) -> None:
    cfg = Settings(
        storage_mode="local",
        local_data_dir=str(tmp_path),
        worker_backend="ocp",
        ocp_namespace="ccar-adjustments",
        ocp_sidecar_image="registry.corp.bank/ccar/sidecar:1.0",
        ocp_image_pull_secret="corp-regcred",
        ocp_worker_service_account="adjustments-runtime",
    )
    backend = OcpPodWorkerBackend(cfg, core_v1=FakeCoreV1Api())

    pod = backend.build_worker_pod(
        "retail_credit_9q",
        123456789,
        iceberg_table="ccar.retail_credit_base",
        python_entrypoint="examples.retail_credit_model:RetailCreditModel",
        model_image="registry.corp.bank/ccar/retail-credit-9q:2026.Q4",
        cpu_limit="4",
        memory_limit="8Gi",
    )

    assert pod.metadata is not None
    assert pod.metadata.labels is not None
    assert pod.metadata.name == worker_resource_name("retail_credit_9q", 123456789)
    assert pod.metadata.namespace == "ccar-adjustments"
    assert pod.metadata.labels["app"] == WORKER_LABEL_APP
    assert pod.metadata.labels[WORKER_LABEL_MANAGED] == "adjustments-runtime"

    # OpenShift restricted-v2 SCC / K8s restricted PSS compliance
    assert pod.spec is not None
    assert pod.spec.security_context is not None
    assert pod.spec.security_context.seccomp_profile is not None
    assert pod.spec.security_context.run_as_non_root is True
    assert pod.spec.security_context.seccomp_profile.type == "RuntimeDefault"
    assert pod.spec.containers is not None
    assert len(pod.spec.containers) == 2

    sidecar, model = pod.spec.containers
    assert sidecar.name == "platform-sidecar"
    assert model.name == "model-worker"
    for c in (sidecar, model):
        assert c.security_context is not None
        assert c.security_context.capabilities is not None
        assert c.security_context.seccomp_profile is not None
        assert c.volume_mounts is not None
        assert c.security_context.run_as_non_root is True
        assert c.security_context.allow_privilege_escalation is False
        assert c.security_context.capabilities.drop == ["ALL"]
        assert c.security_context.seccomp_profile.type == "RuntimeDefault"
        assert any(vm.mount_path == "/tmp" for vm in c.volume_mounts)
        assert c.resources is not None
        assert c.resources.limits == {"cpu": "4", "memory": "8Gi"}

    # Credential isolation: S3 / Iceberg env vars ONLY on platform-sidecar, never on model-worker
    sidecar_env_names = {e.name for e in (sidecar.env or [])}
    model_env_names = {e.name for e in (model.env or [])}
    assert "ICEBERG_CATALOG_URI" in sidecar_env_names
    assert "S3_SECRET_KEY" in sidecar_env_names
    assert "ICEBERG_CATALOG_URI" not in model_env_names
    assert "S3_SECRET_KEY" not in model_env_names
    assert "MODEL_ENTRYPOINT" in model_env_names


def test_ocp_sidecar_and_model_http_arrow_loopback(tmp_path: Path) -> None:
    """Full end-to-end HTTP + Arrow IPC test: OcpPodWorkerBackend -> Sidecar -> adjust_sdk.serve."""
    cfg = Settings(
        storage_mode="local",
        local_data_dir=str(tmp_path),
        worker_backend="ocp",
        ocp_namespace="ccar-adjustments",
    )

    # Seed a real local Iceberg snapshot
    iceberg = IcebergCatalogClient(cfg)
    iceberg.ensure_namespace("ccar")
    base_tbl = generate_retail_credit_base(seed=42, scale=1.0, pd_shift=1.0)
    iceberg.write_table_snapshots("ccar.retail_credit_base", [base_tbl], reset=True)
    snap_id = int(iceberg.list_snapshots("ccar.retail_credit_base")[0]["snapshot_id"])

    # Start Container 2 (adjust_sdk.serve) on ephemeral port
    model_server = create_model_http_server(RetailCreditModel(), host="127.0.0.1", port=0)
    model_port = model_server.server_address[1]
    model_thread = threading.Thread(target=model_server.serve_forever, daemon=True)
    model_thread.start()

    # Start Container 1 (sidecar_server) on ephemeral port pointing at Container 2
    sidecar_state = SidecarState(
        model_url=f"http://127.0.0.1:{model_port}",
        iceberg_table="ccar.retail_credit_base",
        snapshot_id=snap_id,
        settings=cfg,
    )
    sidecar_state.bootstrap_async()
    sidecar_server = create_sidecar_http_server(sidecar_state, host="127.0.0.1", port=0)
    sidecar_port = sidecar_server.server_address[1]
    sidecar_thread = threading.Thread(target=sidecar_server.serve_forever, daemon=True)
    sidecar_thread.start()

    try:
        cfg.ocp_sidecar_url_override = f"http://127.0.0.1:{sidecar_port}"
        fake_k8s = FakeCoreV1Api()
        backend = OcpPodWorkerBackend(cfg, core_v1=fake_k8s)

        # Ensure pod + service created
        status = backend.ensure_worker("retail_credit_9q", snap_id)
        deadline = time.monotonic() + 15.0
        while status.state in ("STARTING", "LOADING_DATA") and time.monotonic() < deadline:
            time.sleep(0.1)
            status = backend.get_status("retail_credit_9q", snap_id)

        assert status.state == "READY", f"Expected READY, got {status}"
        assert status.row_count == base_tbl.num_rows

        # Schema & dimension discovery over HTTP
        manifest, dim_values = backend.get_schema_info("retail_credit_9q", snap_id)
        assert "nco" in manifest.columns
        assert "Credit Card" in dim_values["product"]

        # Evaluate a PD shock rule over Sidecar -> Model Container Arrow IPC
        rule = AdjustmentRule(
            id="r1",
            name="Credit Card PD +25%",
            filters={"product": ["Credit Card"]},
            target_metric="pd",
            operation="multiply",
            value=1.25,
        )
        eval_res = backend.evaluate("retail_credit_9q", snap_id, [rule])
        assert eval_res.cache_hit is False
        assert eval_res.row_count == base_tbl.num_rows

        # Second call hits Sidecar LRU cache
        eval_res_2 = backend.evaluate("retail_credit_9q", snap_id, [rule])
        assert eval_res_2.cache_hit is True
        assert eval_res_2.stack_hash == eval_res.stack_hash

        # Query DuckDB pivot streamed back as Arrow IPC
        pivot_tbl = backend.query_pivot(
            "retail_credit_9q",
            snap_id,
            eval_res.stack_hash,
            group_by=["quarter"],
            filters={"scenario": ["Severely Adverse"], "product": ["Credit Card"]},
            metrics=["nco"],
        )
        assert pivot_tbl.num_rows == 9
        assert "nco_delta" in pivot_tbl.column_names
        deltas = pivot_tbl.column("nco_delta").to_pylist()
        assert all(d > 0 for d in deltas)

        # Attribution waterfall
        steps = backend.compute_attribution(
            "retail_credit_9q",
            snap_id,
            [rule],
            target_metric="nco",
            filters={"scenario": ["Severely Adverse"], "product": ["Credit Card"]},
        )
        assert len(steps) == 3  # Base, rule r1, Adjusted
        assert steps[1]["delta"] > 0
    finally:
        sidecar_server.shutdown()
        sidecar_server.server_close()
        model_server.shutdown()
        model_server.server_close()


def test_ocp_crash_status_and_idle_reaper(tmp_path: Path) -> None:
    cfg = Settings(
        storage_mode="local",
        local_data_dir=str(tmp_path),
        worker_backend="ocp",
        ocp_namespace="ccar-adjustments",
        ocp_worker_idle_ttl_seconds=60,
    )
    fake_k8s = FakeCoreV1Api()
    backend = OcpPodWorkerBackend(cfg, core_v1=fake_k8s)

    backend.ensure_worker("retail_credit_9q", 999)
    pod_name = worker_resource_name("retail_credit_9q", 999)
    pod = fake_k8s.pods[("ccar-adjustments", pod_name)]

    # Simulate ImagePullBackOff on model-worker container
    pod.status = k8s_client.V1PodStatus(
        phase="Pending",
        container_statuses=[
            k8s_client.V1ContainerStatus(
                name="model-worker",
                image="registry.corp.bank/ccar/retail-credit-9q:2026.Q4",
                image_id="",
                ready=False,
                restart_count=0,
                state=k8s_client.V1ContainerState(
                    waiting=k8s_client.V1ContainerStateWaiting(
                        reason="ImagePullBackOff",
                        message="pull access denied",
                    ),
                ),
            )
        ],
    )
    st = backend.get_status("retail_credit_9q", 999)
    assert st.state == "FAILED"
    assert "ImagePullBackOff" in st.detail

    # Simulate idle pod older than TTL -> reaper deletes both Pod and Service
    pod.metadata.creation_timestamp = datetime.now(timezone.utc) - timedelta(minutes=10)
    reaped = backend.reap_idle_workers(idle_ttl_seconds=60)
    assert reaped == [pod_name]
    assert fake_k8s.deleted_pods == [pod_name]
    assert fake_k8s.deleted_services == [pod_name]
