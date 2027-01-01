from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_LOCAL_DIR = PROJECT_ROOT / ".local_data"


def _load_dotenv_file(path: Path) -> None:
    """Minimal .env loader (no external dependency required)."""
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return int(raw.strip())


def _env_cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ORIGINS")
    if not raw:
        return ["http://localhost:5173", "http://127.0.0.1:5173"]
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed]
    except json.JSONDecodeError:
        pass
    return [item.strip() for item in raw.split(",") if item.strip()]


@dataclass
class Settings:
    # Storage modes:
    #   postgres_local  -> Local Pixi PostgreSQL (metadata + SqlCatalog) + local disk warehouse (default)
    #   local           -> SQLite (metadata + SqlCatalog) + local disk warehouse (zero daemon)
    #   postgres_rustfs -> External PostgreSQL (metadata + SqlCatalog) + S3 / RustFS warehouse
    storage_mode: Literal["postgres_rustfs", "postgres_local", "local"] = "postgres_local"

    pg_host: str = "127.0.0.1"
    pg_port: int = 54320
    pg_user: str = "ccar"
    pg_password: str = "ccar_pass"
    pg_db: str = "ccar_platform"

    database_url: str | None = None
    iceberg_catalog_uri: str | None = None
    iceberg_warehouse: str = "s3://ccar-warehouse/"
    iceberg_namespace: str = "ccar"

    s3_endpoint: str = "http://localhost:9000"
    s3_access_key: str = "rustfsadmin"
    s3_secret_key: str = "rustfsadmin"
    s3_region: str = "us-east-1"
    s3_path_style_access: bool = True

    local_data_dir: str = str(DEFAULT_LOCAL_DIR)
    simulated_startup_delay_ms: int = 0
    worker_lru_maxsize: int = 32

    # Compute / Worker backend toggle:
    #   in_process -> Phase 1 in-memory worker pool (default for laptop dev / tests)
    #   ocp        -> Phase 2 OpenShift / Kubernetes 2-container Pod-per-(model_id, snapshot_id)
    worker_backend: Literal["in_process", "ocp"] = "in_process"
    ocp_namespace: str = "ccar-adjustments"
    ocp_sidecar_image: str = "registry.corp.bank/ccar/adjustments-sidecar:latest"
    ocp_image_pull_policy: str = "IfNotPresent"
    ocp_image_pull_secret: str | None = None
    ocp_worker_service_account: str | None = None
    ocp_worker_idle_ttl_seconds: int = 1800
    ocp_worker_timeout_seconds: int = 60
    ocp_worker_cpu_limit: str = "2"
    ocp_worker_memory_limit: str = "4Gi"
    ocp_sidecar_port: int = 9000
    ocp_model_port: int = 9001
    ocp_kubeconfig: str | None = None
    ocp_sidecar_url_override: str | None = None
    ocp_use_api_proxy: bool = False
    ocp_sidecar_iceberg_catalog_uri: str | None = None
    ocp_sidecar_s3_endpoint: str | None = None

    cors_origins: list[str] = field(
        default_factory=lambda: ["http://localhost:5173", "http://127.0.0.1:5173"]
    )
    django_secret_key: str = "dev-only-insecure-ccar-adjustments-secret-key"
    django_debug: bool = True

    @classmethod
    def from_env(cls) -> Settings:
        _load_dotenv_file(PROJECT_ROOT / ".env")
        raw_mode = os.environ.get("STORAGE_MODE", "postgres_local").strip()
        mode: Literal["postgres_rustfs", "postgres_local", "local"]
        if raw_mode == "local":
            mode = "local"
        elif raw_mode == "postgres_rustfs":
            mode = "postgres_rustfs"
        else:
            mode = "postgres_local"

        raw_worker = os.environ.get("WORKER_BACKEND", "in_process").strip().lower()
        worker_backend: Literal["in_process", "ocp"] = "ocp" if raw_worker == "ocp" else "in_process"

        return cls(
            storage_mode=mode,
            pg_host=os.environ.get("PGHOST", os.environ.get("PG_HOST", "127.0.0.1")),
            pg_port=_env_int("PGPORT", _env_int("PG_PORT", 54320)),
            pg_user=os.environ.get("CCAR_PG_USER", os.environ.get("PG_USER", "ccar")),
            pg_password=os.environ.get("CCAR_PG_PASSWORD", os.environ.get("PG_PASSWORD", "ccar_pass")),
            pg_db=os.environ.get("CCAR_PG_DB", os.environ.get("PG_DB", "ccar_platform")),
            database_url=os.environ.get("DATABASE_URL") or None,
            iceberg_catalog_uri=os.environ.get("ICEBERG_CATALOG_URI") or None,
            iceberg_warehouse=os.environ.get("ICEBERG_WAREHOUSE", "s3://ccar-warehouse/"),
            iceberg_namespace=os.environ.get("ICEBERG_NAMESPACE", "ccar"),
            s3_endpoint=os.environ.get("S3_ENDPOINT", "http://localhost:9000"),
            s3_access_key=os.environ.get("S3_ACCESS_KEY", "rustfsadmin"),
            s3_secret_key=os.environ.get("S3_SECRET_KEY", "rustfsadmin"),
            s3_region=os.environ.get("S3_REGION", "us-east-1"),
            s3_path_style_access=_env_bool("S3_PATH_STYLE_ACCESS", True),
            local_data_dir=os.environ.get("LOCAL_DATA_DIR", str(DEFAULT_LOCAL_DIR)),
            simulated_startup_delay_ms=_env_int("SIMULATED_STARTUP_DELAY_MS", 0),
            worker_lru_maxsize=_env_int("WORKER_LRU_MAXSIZE", 32),
            worker_backend=worker_backend,
            ocp_namespace=os.environ.get("OCP_NAMESPACE", "ccar-adjustments"),
            ocp_sidecar_image=os.environ.get(
                "OCP_SIDECAR_IMAGE", "registry.corp.bank/ccar/adjustments-sidecar:latest"
            ),
            ocp_image_pull_policy=os.environ.get("OCP_IMAGE_PULL_POLICY", "IfNotPresent"),
            ocp_image_pull_secret=os.environ.get("OCP_IMAGE_PULL_SECRET") or None,
            ocp_worker_service_account=os.environ.get("OCP_WORKER_SERVICE_ACCOUNT") or None,
            ocp_worker_idle_ttl_seconds=_env_int("OCP_WORKER_IDLE_TTL_SECONDS", 1800),
            ocp_worker_timeout_seconds=_env_int("OCP_WORKER_TIMEOUT_SECONDS", 60),
            ocp_worker_cpu_limit=os.environ.get("OCP_WORKER_CPU_LIMIT", "2"),
            ocp_worker_memory_limit=os.environ.get("OCP_WORKER_MEMORY_LIMIT", "4Gi"),
            ocp_sidecar_port=_env_int("OCP_SIDECAR_PORT", 9000),
            ocp_model_port=_env_int("OCP_MODEL_PORT", 9001),
            ocp_kubeconfig=os.environ.get("OCP_KUBECONFIG") or None,
            ocp_sidecar_url_override=os.environ.get("OCP_SIDECAR_URL_OVERRIDE") or None,
            ocp_use_api_proxy=_env_bool("OCP_USE_API_PROXY", False),
            ocp_sidecar_iceberg_catalog_uri=os.environ.get("OCP_SIDECAR_ICEBERG_CATALOG_URI") or None,
            ocp_sidecar_s3_endpoint=os.environ.get("OCP_SIDECAR_S3_ENDPOINT") or None,
            cors_origins=_env_cors_origins(),
            django_secret_key=os.environ.get(
                "DJANGO_SECRET_KEY", "dev-only-insecure-ccar-adjustments-secret-key"
            ),
            django_debug=_env_bool("DJANGO_DEBUG", True),
        )

    @property
    def local_dir_path(self) -> Path:
        path = Path(self.local_data_dir).resolve()
        path.mkdir(parents=True, exist_ok=True)
        (path / "warehouse").mkdir(parents=True, exist_ok=True)
        return path

    @property
    def _default_pg_url(self) -> str:
        if self.storage_mode == "postgres_local":
            return (
                f"postgresql+psycopg2://{self.pg_user}:{self.pg_password}"
                f"@{self.pg_host}:{self.pg_port}/{self.pg_db}"
            )
        return "postgresql+psycopg2://ccar:ccar_pass@localhost:5432/ccar_platform"

    @property
    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        if self.storage_mode == "local":
            return f"sqlite:///{(self.local_dir_path / 'platform.db').as_posix()}"
        return self._default_pg_url

    @property
    def django_database_config(self) -> dict[str, Any]:
        url = self.resolved_database_url
        if url.startswith("sqlite:///"):
            db_path = url[len("sqlite:///") :]
            return {
                "ENGINE": "django.db.backends.sqlite3",
                "NAME": db_path,
            }
        # Normalize SQLAlchemy-style postgresql+psycopg2:// to standard URL for parsing
        parsed = urlparse(url.replace("postgresql+psycopg2://", "postgresql://"))
        return {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": (parsed.path or "/ccar_platform").lstrip("/"),
            "USER": parsed.username or self.pg_user,
            "PASSWORD": parsed.password or self.pg_password,
            "HOST": parsed.hostname or self.pg_host,
            "PORT": str(parsed.port or self.pg_port),
        }

    @property
    def resolved_iceberg_catalog_uri(self) -> str:
        if self.iceberg_catalog_uri:
            return self.iceberg_catalog_uri
        if self.storage_mode == "local":
            return f"sqlite:///{(self.local_dir_path / 'iceberg_catalog.db').as_posix()}"
        return self._default_pg_url

    @property
    def resolved_iceberg_warehouse(self) -> str:
        if self.storage_mode in ("local", "postgres_local"):
            # Return a plain POSIX path (not .as_uri()): PyIceberg's PyArrowFileIO does not
            # unquote %20 in file:// URIs and fails on Windows file:///C:/... leading slashes,
            # whereas plain paths (e.g. C:/Users/First Last/.../warehouse) hit _is_local_path().
            return (self.local_dir_path / "warehouse").as_posix()
        return self.iceberg_warehouse


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_env()
