from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_LOCAL_DIR = PROJECT_ROOT / ".local_data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Storage modes:
    #   postgres_local  -> Local Pixi PostgreSQL (metadata + SqlCatalog) + local disk warehouse (default)
    #   local           -> SQLite (metadata + SqlCatalog) + local disk warehouse (zero daemon)
    #   postgres_rustfs -> External PostgreSQL (metadata + SqlCatalog) + S3 / RustFS warehouse
    storage_mode: Literal["postgres_rustfs", "postgres_local", "local"] = "postgres_local"

    pg_host: str = Field(default="127.0.0.1", validation_alias=AliasChoices("pg_host", "PGHOST"))
    pg_port: int = Field(default=54320, validation_alias=AliasChoices("pg_port", "PGPORT"))
    pg_user: str = Field(default="ccar", validation_alias=AliasChoices("pg_user", "CCAR_PG_USER"))
    pg_password: str = Field(
        default="ccar_pass", validation_alias=AliasChoices("pg_password", "CCAR_PG_PASSWORD")
    )
    pg_db: str = Field(default="ccar_platform", validation_alias=AliasChoices("pg_db", "CCAR_PG_DB"))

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
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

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
    return Settings()
