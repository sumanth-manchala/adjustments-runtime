from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_LOCAL_DIR = PROJECT_ROOT / ".local_data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Storage modes:
    #   postgres_rustfs -> PostgreSQL (metadata + SqlCatalog) + RustFS S3
    #   postgres_local  -> Local Pixi PostgreSQL 16 (metadata + SqlCatalog) + local disk warehouse
    #   local           -> SQLite (metadata + SqlCatalog) + local disk warehouse (zero daemon)
    storage_mode: Literal["postgres_rustfs", "postgres_local", "local"] = "postgres_rustfs"

    database_url: str = "postgresql+psycopg2://ccar:ccar_pass@localhost:5432/ccar_platform"
    iceberg_catalog_uri: str = "postgresql+psycopg2://ccar:ccar_pass@localhost:5432/ccar_platform"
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
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    @property
    def local_dir_path(self) -> Path:
        path = Path(self.local_data_dir).resolve()
        path.mkdir(parents=True, exist_ok=True)
        (path / "warehouse").mkdir(parents=True, exist_ok=True)
        return path

    @property
    def resolved_database_url(self) -> str:
        if self.storage_mode == "local":
            return f"sqlite:///{self.local_dir_path / 'platform.db'}"
        return self.database_url

    @property
    def resolved_iceberg_catalog_uri(self) -> str:
        if self.storage_mode == "local":
            return f"sqlite:///{self.local_dir_path / 'iceberg_catalog.db'}"
        return self.iceberg_catalog_uri

    @property
    def resolved_iceberg_warehouse(self) -> str:
        if self.storage_mode in ("local", "postgres_local"):
            return f"file://{self.local_dir_path / 'warehouse'}"
        return self.iceberg_warehouse


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
