"""Phase 2 OpenShift / Kubernetes Pod-per-(model_id, snapshot_id) WorkerBackend.

Spawns one 2-container Pod + ClusterIP Service per `(model_id, snapshot_id)`:
  - Container 1 (`platform-sidecar`): loads the Iceberg snapshot into Arrow RAM,
    serves DuckDB pivot/rollup/attribution on `:9000`, and calls Container 2 over
    `http://127.0.0.1:9001/evaluate` (Arrow IPC). Receives Iceberg/S3 env vars.
  - Container 2 (`model-worker`): runs the model team's registered OCP image with
    `python -m adjust_sdk.serve --model <python_entrypoint> --port 9001`. Receives
    ZERO Iceberg/S3/DB credentials.

Compliant with OpenShift `restricted-v2` SCC and Kubernetes `restricted` PSS
(`runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`,
`seccompProfile: RuntimeDefault`, no hardcoded UID, `emptyDir` mounted at `/tmp`).
"""

from __future__ import annotations

import hashlib
import re
import ssl
import time
from typing import Any

import httpx
import pyarrow as pa
from kubernetes import client as k8s_client
from kubernetes import config as k8s_config
from kubernetes.client.exceptions import ApiException

from adjust_sdk import AdjustmentRule, SchemaManifest
from adjust_sdk.serve import ipc_bytes_to_table
from app.config import Settings
from app.worker.protocol import EvalResult, WorkerStatus

WORKER_LABEL_APP = "ccar-adjustment-worker"
WORKER_LABEL_MODEL = "ccar.platform/model-id"
WORKER_LABEL_SNAPSHOT = "ccar.platform/snapshot-id"
WORKER_LABEL_MANAGED = "app.kubernetes.io/managed-by"

_CRASH_REASONS = frozenset(
    {
        "ImagePullBackOff",
        "ErrImagePull",
        "CrashLoopBackOff",
        "CreateContainerConfigError",
        "CreateContainerError",
        "InvalidImageName",
        "RunContainerError",
    }
)


def _sanitize_label(value: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_.-]+", "-", value).strip("-_.")
    return (cleaned or "unknown")[:63]


def worker_resource_name(model_id: str, snapshot_id: int) -> str:
    """Deterministic DNS-1123 name for the Pod and ClusterIP Service of `(model_id, snapshot_id)`."""
    slug = re.sub(r"[^a-z0-9]+", "-", model_id.lower()).strip("-")[:24] or "model"
    digest = hashlib.sha256(f"{model_id}:{snapshot_id}".encode("utf-8")).hexdigest()[:10]
    return f"adj-w-{slug}-{digest}"


def _build_restricted_security_context() -> k8s_client.V1SecurityContext:
    return k8s_client.V1SecurityContext(
        run_as_non_root=True,
        allow_privilege_escalation=False,
        capabilities=k8s_client.V1Capabilities(drop=["ALL"]),
        seccomp_profile=k8s_client.V1SeccompProfile(type="RuntimeDefault"),
    )


def _load_core_v1_api(kubeconfig: str | None = None) -> k8s_client.CoreV1Api:
    try:
        k8s_config.load_incluster_config()
    except k8s_config.ConfigException:
        k8s_config.load_kube_config(config_file=kubeconfig)
    return k8s_client.CoreV1Api()


class OcpPodWorkerBackend:
    """OpenShift / Kubernetes WorkerBackend implementing `WorkerBackend` protocol."""

    def __init__(
        self,
        settings: Settings,
        *,
        core_v1: Any | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.settings = settings
        self._core_v1 = core_v1
        self._http_override = http_client
        self._http_cached: httpx.Client | None = None

    @property
    def _http(self) -> httpx.Client:
        if self._http_override is not None:
            return self._http_override
        if self._http_cached is not None:
            return self._http_cached

        timeout = float(self.settings.ocp_worker_timeout_seconds)
        if self.settings.ocp_use_api_proxy:
            k8s_cfg = self.core_v1.api_client.configuration
            verify: bool | ssl.SSLContext = bool(getattr(k8s_cfg, "verify_ssl", True))
            ca_cert = getattr(k8s_cfg, "ssl_ca_cert", None)
            cert_file = getattr(k8s_cfg, "cert_file", None)
            key_file = getattr(k8s_cfg, "key_file", None)
            if verify and (ca_cert or cert_file):
                ctx = ssl.create_default_context(cafile=ca_cert) if ca_cert else ssl.create_default_context()
                if cert_file:
                    ctx.load_cert_chain(certfile=cert_file, keyfile=key_file)
                verify = ctx
            headers: dict[str, str] = {}
            auth_val = k8s_cfg.get_api_key_with_prefix("authorization")
            if auth_val:
                headers["Authorization"] = str(auth_val)
            self._http_cached = httpx.Client(timeout=timeout, verify=verify, headers=headers)
        else:
            self._http_cached = httpx.Client(timeout=timeout)
        return self._http_cached

    @property
    def core_v1(self) -> Any:
        if self._core_v1 is None:
            self._core_v1 = _load_core_v1_api(self.settings.ocp_kubeconfig)
        return self._core_v1

    def _lookup_registered_model(self, model_id: str) -> dict[str, str]:
        """Read model image, entrypoint, and Iceberg table from Django `RegisteredModel`."""
        from app.models import RegisteredModel
        from app.registry import BUILTIN_ENTRYPOINTS, load_model_from_entrypoint

        rec = RegisteredModel.objects.filter(model_id=model_id, is_active=True).first()
        if rec is not None:
            return {
                "model_id": str(rec.model_id),
                "iceberg_table": str(rec.iceberg_table),
                "python_entrypoint": str(rec.python_entrypoint),
                "ocp_image": str(rec.ocp_image) or self.settings.ocp_sidecar_image,
                "cpu_limit": str(rec.cpu_limit).strip() or self.settings.ocp_worker_cpu_limit,
                "memory_limit": str(rec.memory_limit).strip() or self.settings.ocp_worker_memory_limit,
            }

        for ep, default_img in BUILTIN_ENTRYPOINTS:
            m = load_model_from_entrypoint(ep)
            if m.model_id == model_id:
                return {
                    "model_id": m.model_id,
                    "iceberg_table": m.iceberg_table,
                    "python_entrypoint": ep,
                    "ocp_image": default_img,
                    "cpu_limit": self.settings.ocp_worker_cpu_limit,
                    "memory_limit": self.settings.ocp_worker_memory_limit,
                }
        raise ValueError(f"Unknown or inactive model_id '{model_id}'")

    def _sidecar_base_url(self, model_id: str, snapshot_id: int) -> str:
        if self.settings.ocp_sidecar_url_override:
            return self.settings.ocp_sidecar_url_override.rstrip("/")
        name = worker_resource_name(model_id, snapshot_id)
        ns = self.settings.ocp_namespace
        port = self.settings.ocp_sidecar_port
        if self.settings.ocp_use_api_proxy:
            k8s_host = str(self.core_v1.api_client.configuration.host).rstrip("/")
            return f"{k8s_host}/api/v1/namespaces/{ns}/services/http:{name}:{port}/proxy"
        return f"http://{name}.{ns}.svc.cluster.local:{port}"

    def build_worker_pod(
        self,
        model_id: str,
        snapshot_id: int,
        *,
        iceberg_table: str,
        python_entrypoint: str,
        model_image: str,
        cpu_limit: str | None = None,
        memory_limit: str | None = None,
    ) -> k8s_client.V1Pod:
        """Construct an OpenShift `restricted-v2` compliant 2-container Worker Pod spec."""
        name = worker_resource_name(model_id, snapshot_id)
        ns = self.settings.ocp_namespace
        sidecar_port = self.settings.ocp_sidecar_port
        model_port = self.settings.ocp_model_port
        resolved_cpu = (cpu_limit or "").strip() or self.settings.ocp_worker_cpu_limit
        resolved_mem = (memory_limit or "").strip() or self.settings.ocp_worker_memory_limit

        labels = {
            "app": WORKER_LABEL_APP,
            WORKER_LABEL_MANAGED: "adjustments-runtime",
            WORKER_LABEL_MODEL: _sanitize_label(model_id),
            WORKER_LABEL_SNAPSHOT: str(snapshot_id),
        }

        sidecar_catalog_uri = (
            self.settings.ocp_sidecar_iceberg_catalog_uri
            or self.settings.resolved_iceberg_catalog_uri
        )
        sidecar_s3_endpoint = self.settings.ocp_sidecar_s3_endpoint or self.settings.s3_endpoint

        # Iceberg/S3 credentials are injected ONLY into Container 1 (Platform Sidecar),
        # never into Container 2 (Team Model Image).
        sidecar_env = [
            k8s_client.V1EnvVar(name="STORAGE_MODE", value=self.settings.storage_mode),
            k8s_client.V1EnvVar(name="ICEBERG_CATALOG_URI", value=sidecar_catalog_uri),
            k8s_client.V1EnvVar(name="ICEBERG_WAREHOUSE", value=self.settings.resolved_iceberg_warehouse),
            k8s_client.V1EnvVar(name="ICEBERG_TABLE", value=iceberg_table),
            k8s_client.V1EnvVar(name="ICEBERG_SNAPSHOT_ID", value=str(snapshot_id)),
            k8s_client.V1EnvVar(name="SIDECAR_HOST", value="0.0.0.0"),
            k8s_client.V1EnvVar(name="SIDECAR_PORT", value=str(sidecar_port)),
            k8s_client.V1EnvVar(name="MODEL_CONTAINER_URL", value=f"http://127.0.0.1:{model_port}"),
            k8s_client.V1EnvVar(name="WORKER_LRU_MAXSIZE", value=str(self.settings.worker_lru_maxsize)),
            k8s_client.V1EnvVar(name="S3_ENDPOINT", value=sidecar_s3_endpoint),
            k8s_client.V1EnvVar(name="S3_ACCESS_KEY", value=self.settings.s3_access_key),
            k8s_client.V1EnvVar(name="S3_SECRET_KEY", value=self.settings.s3_secret_key),
            k8s_client.V1EnvVar(name="S3_REGION", value=self.settings.s3_region),
            k8s_client.V1EnvVar(
                name="S3_PATH_STYLE_ACCESS",
                value="true" if self.settings.s3_path_style_access else "false",
            ),
            k8s_client.V1EnvVar(name="TMPDIR", value="/tmp"),
        ]

        model_env = [
            k8s_client.V1EnvVar(name="MODEL_ENTRYPOINT", value=python_entrypoint),
            # Bind 0.0.0.0 so kubelet's httpGet readinessProbe (sent to the Pod IP)
            # succeeds; only port 9000 (platform-sidecar) is exposed by the ClusterIP Service.
            k8s_client.V1EnvVar(name="MODEL_HOST", value="0.0.0.0"),
            k8s_client.V1EnvVar(name="MODEL_PORT", value=str(model_port)),
            k8s_client.V1EnvVar(name="TMPDIR", value="/tmp"),
        ]

        tmp_mount = k8s_client.V1VolumeMount(name="tmp-spill", mount_path="/tmp")
        sec_ctx = _build_restricted_security_context()

        sidecar_container = k8s_client.V1Container(
            name="platform-sidecar",
            image=self.settings.ocp_sidecar_image,
            image_pull_policy=self.settings.ocp_image_pull_policy,
            command=["python", "-m", "app.worker.sidecar_server"],
            ports=[k8s_client.V1ContainerPort(container_port=sidecar_port, name="sidecar-http")],
            env=sidecar_env,
            volume_mounts=[tmp_mount],
            security_context=sec_ctx,
            resources=k8s_client.V1ResourceRequirements(
                requests={"cpu": "250m", "memory": "512Mi"},
                limits={
                    "cpu": resolved_cpu,
                    "memory": resolved_mem,
                },
            ),
            readiness_probe=k8s_client.V1Probe(
                http_get=k8s_client.V1HTTPGetAction(path="/healthz", port=sidecar_port),
                initial_delay_seconds=2,
                period_seconds=3,
            ),
        )

        model_container = k8s_client.V1Container(
            name="model-worker",
            image=model_image,
            image_pull_policy=self.settings.ocp_image_pull_policy,
            command=["python", "-m", "adjust_sdk.serve"],
            ports=[k8s_client.V1ContainerPort(container_port=model_port, name="model-http")],
            env=model_env,
            volume_mounts=[tmp_mount],
            security_context=sec_ctx,
            resources=k8s_client.V1ResourceRequirements(
                requests={"cpu": "250m", "memory": "512Mi"},
                limits={
                    "cpu": resolved_cpu,
                    "memory": resolved_mem,
                },
            ),
            readiness_probe=k8s_client.V1Probe(
                http_get=k8s_client.V1HTTPGetAction(path="/healthz", port=model_port),
                initial_delay_seconds=2,
                period_seconds=3,
            ),
        )

        image_pull_secrets = (
            [k8s_client.V1LocalObjectReference(name=self.settings.ocp_image_pull_secret)]
            if self.settings.ocp_image_pull_secret
            else None
        )

        pod_spec = k8s_client.V1PodSpec(
            restart_policy="Always",
            service_account_name=self.settings.ocp_worker_service_account or None,
            image_pull_secrets=image_pull_secrets,
            security_context=k8s_client.V1PodSecurityContext(
                run_as_non_root=True,
                seccomp_profile=k8s_client.V1SeccompProfile(type="RuntimeDefault"),
            ),
            containers=[sidecar_container, model_container],
            volumes=[k8s_client.V1Volume(name="tmp-spill", empty_dir=k8s_client.V1EmptyDirVolumeSource())],
        )

        return k8s_client.V1Pod(
            api_version="v1",
            kind="Pod",
            metadata=k8s_client.V1ObjectMeta(name=name, namespace=ns, labels=labels),
            spec=pod_spec,
        )

    def build_worker_service(self, model_id: str, snapshot_id: int) -> k8s_client.V1Service:
        name = worker_resource_name(model_id, snapshot_id)
        ns = self.settings.ocp_namespace
        sidecar_port = self.settings.ocp_sidecar_port
        selector = {
            "app": WORKER_LABEL_APP,
            WORKER_LABEL_MODEL: _sanitize_label(model_id),
            WORKER_LABEL_SNAPSHOT: str(snapshot_id),
        }
        return k8s_client.V1Service(
            api_version="v1",
            kind="Service",
            metadata=k8s_client.V1ObjectMeta(
                name=name,
                namespace=ns,
                labels={
                    **selector,
                    WORKER_LABEL_MANAGED: "adjustments-runtime",
                },
            ),
            spec=k8s_client.V1ServiceSpec(
                type="ClusterIP",
                selector=selector,
                ports=[
                    k8s_client.V1ServicePort(
                        name="sidecar-http",
                        port=sidecar_port,
                        target_port=sidecar_port,
                    )
                ],
            ),
        )

    def ensure_worker(self, model_id: str, snapshot_id: int) -> WorkerStatus:
        meta = self._lookup_registered_model(model_id)
        name = worker_resource_name(model_id, snapshot_id)
        ns = self.settings.ocp_namespace

        pod_exists = True
        try:
            self.core_v1.read_namespaced_pod(name=name, namespace=ns)
        except ApiException as exc:
            if exc.status == 404:
                pod_exists = False
            else:
                raise

        if not pod_exists:
            pod = self.build_worker_pod(
                model_id,
                snapshot_id,
                iceberg_table=meta["iceberg_table"],
                python_entrypoint=meta["python_entrypoint"],
                model_image=meta["ocp_image"],
                cpu_limit=meta["cpu_limit"],
                memory_limit=meta["memory_limit"],
            )
            try:
                self.core_v1.create_namespaced_pod(namespace=ns, body=pod)
            except ApiException as exc:
                if exc.status != 409:  # Ignore race where another request created it
                    raise

        svc_exists = True
        try:
            self.core_v1.read_namespaced_service(name=name, namespace=ns)
        except ApiException as exc:
            if exc.status == 404:
                svc_exists = False
            else:
                raise

        if not svc_exists:
            svc = self.build_worker_service(model_id, snapshot_id)
            try:
                self.core_v1.create_namespaced_service(namespace=ns, body=svc)
            except ApiException as exc:
                if exc.status != 409:
                    raise

        return self.get_status(model_id, snapshot_id)

    def get_status(self, model_id: str, snapshot_id: int) -> WorkerStatus:
        name = worker_resource_name(model_id, snapshot_id)
        ns = self.settings.ocp_namespace

        try:
            pod = self.core_v1.read_namespaced_pod(name=name, namespace=ns)
        except ApiException as exc:
            if exc.status == 404:
                return WorkerStatus(state="STARTING", detail=f"Worker pod {name} not yet created")
            return WorkerStatus(state="FAILED", detail="Kubernetes API error", error=str(exc))

        phase = getattr(pod.status, "phase", None) or "Pending"
        container_statuses = getattr(pod.status, "container_statuses", None) or []

        for cs in container_statuses:
            waiting = getattr(getattr(cs, "state", None), "waiting", None)
            if waiting is not None and waiting.reason in _CRASH_REASONS:
                return WorkerStatus(
                    state="FAILED",
                    detail=f"Container '{cs.name}' failed: {waiting.reason}",
                    error=waiting.message or waiting.reason,
                )
            terminated = getattr(getattr(cs, "state", None), "terminated", None)
            if terminated is not None and terminated.exit_code not in (None, 0):
                return WorkerStatus(
                    state="FAILED",
                    detail=f"Container '{cs.name}' exited with code {terminated.exit_code}",
                    error=terminated.message or terminated.reason,
                )

        if phase == "Failed":
            return WorkerStatus(
                state="FAILED",
                detail=f"Pod {name} entered Failed phase",
                error=getattr(pod.status, "message", None) or "Pod failed",
            )

        if phase != "Running":
            return WorkerStatus(state="STARTING", detail=f"OCP Pod {name} is {phase}")

        # Pod is Running -> query Sidecar `/status` for LOADING_DATA / READY / FAILED
        try:
            resp = self._http.get(f"{self._sidecar_base_url(model_id, snapshot_id)}/status", timeout=5.0)
            if resp.status_code == 200:
                data = resp.json()
                return WorkerStatus(
                    state=str(data.get("state", "LOADING_DATA")),
                    detail=str(data.get("detail", "Loading Iceberg snapshot")),
                    row_count=int(data.get("row_count", 0)),
                    error=data.get("error"),
                )
            return WorkerStatus(state="STARTING", detail=f"Waiting for sidecar HTTP ({resp.status_code})")
        except Exception:
            return WorkerStatus(state="STARTING", detail=f"Waiting for sidecar container in pod {name}")

    def get_schema_info(self, model_id: str, snapshot_id: int) -> tuple[SchemaManifest, dict[str, list[Any]]]:
        resp = self._http.get(f"{self._sidecar_base_url(model_id, snapshot_id)}/schema")
        resp.raise_for_status()
        payload = resp.json()
        manifest = SchemaManifest(**payload["manifest"])
        dimension_values = payload.get("dimension_values") or {}
        return manifest, dimension_values

    def evaluate(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        params: dict[str, Any] | None = None,
    ) -> EvalResult:
        resp = self._http.post(
            f"{self._sidecar_base_url(model_id, snapshot_id)}/evaluate",
            json={
                "rules": [r.model_dump() for r in rules],
                "params": params or {},
            },
        )
        resp.raise_for_status()
        data = resp.json()
        return EvalResult(
            stack_hash=str(data["stack_hash"]),
            elapsed_ms=float(data["elapsed_ms"]),
            cache_hit=bool(data["cache_hit"]),
            row_count=int(data["row_count"]),
        )

    def query_pivot(
        self,
        model_id: str,
        snapshot_id: int,
        stack_hash: str,
        group_by: list[str],
        filters: dict[str, list[Any]],
        metrics: list[str] | None = None,
    ) -> pa.Table:
        resp = self._http.post(
            f"{self._sidecar_base_url(model_id, snapshot_id)}/query",
            json={
                "stack_hash": stack_hash,
                "group_by": group_by,
                "filters": filters,
                "metrics": metrics,
            },
        )
        if resp.status_code == 404:
            raise KeyError(resp.text)
        resp.raise_for_status()
        return ipc_bytes_to_table(resp.content)

    def compute_attribution(
        self,
        model_id: str,
        snapshot_id: int,
        rules: list[AdjustmentRule],
        target_metric: str,
        filters: dict[str, list[Any]],
    ) -> list[dict[str, Any]]:
        resp = self._http.post(
            f"{self._sidecar_base_url(model_id, snapshot_id)}/attribution",
            json={
                "rules": [r.model_dump() for r in rules],
                "target_metric": target_metric,
                "filters": filters,
            },
        )
        resp.raise_for_status()
        data = resp.json()
        return list(data.get("steps", []))

    def delete_worker(self, name: str) -> None:
        ns = self.settings.ocp_namespace
        for fn in (self.core_v1.delete_namespaced_pod, self.core_v1.delete_namespaced_service):
            try:
                fn(name=name, namespace=ns)
            except ApiException as exc:
                if exc.status != 404:
                    raise

    def reap_idle_workers(self, *, idle_ttl_seconds: int | None = None, dry_run: bool = False) -> list[str]:
        """Delete worker Pods + Services idle longer than `idle_ttl_seconds`."""
        ttl = idle_ttl_seconds if idle_ttl_seconds is not None else self.settings.ocp_worker_idle_ttl_seconds
        ns = self.settings.ocp_namespace
        now = time.time()
        reaped: list[str] = []

        pod_list = self.core_v1.list_namespaced_pod(
            namespace=ns,
            label_selector=f"app={WORKER_LABEL_APP},{WORKER_LABEL_MANAGED}=adjustments-runtime",
        )
        for pod in pod_list.items:
            pod_name = str(pod.metadata.name)
            last_active: float | None = None
            try:
                url = f"http://{pod_name}.{ns}.svc.cluster.local:{self.settings.ocp_sidecar_port}/status"
                if self.settings.ocp_sidecar_url_override:
                    url = f"{self.settings.ocp_sidecar_url_override.rstrip('/')}/status"
                resp = self._http.get(url, timeout=3.0)
                if resp.status_code == 200:
                    raw_ts = resp.json().get("last_active_ts")
                    if raw_ts is not None:
                        last_active = float(raw_ts)
            except Exception:
                pass

            if last_active is None and pod.metadata.creation_timestamp is not None:
                last_active = pod.metadata.creation_timestamp.timestamp()

            if last_active is not None and (now - last_active) >= ttl:
                if not dry_run:
                    self.delete_worker(pod_name)
                reaped.append(pod_name)

        return reaped
