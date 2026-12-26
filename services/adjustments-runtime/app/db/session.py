from __future__ import annotations

from sqlalchemy import Engine, create_engine, inspect, text
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.models import Base

_COLUMN_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    ("adj_sessions", "persona", "VARCHAR(32) NOT NULL DEFAULT 'risk'"),
    ("adj_sets", "persona", "VARCHAR(32) NOT NULL DEFAULT 'risk'"),
    ("adj_sets", "governance_json", "TEXT NOT NULL DEFAULT '{}'"),
    ("adj_drafts", "persona", "VARCHAR(32) NOT NULL DEFAULT 'risk'"),
    ("adj_drafts", "governance_json", "TEXT NOT NULL DEFAULT '{}'"),
)


def build_engine(settings: Settings) -> Engine:
    url = settings.resolved_database_url
    connect_args = {"check_same_thread": False} if url.startswith("sqlite:") else {}
    return create_engine(url, pool_pre_ping=True, connect_args=connect_args)


def _ensure_columns(engine: Engine) -> None:
    inspector = inspect(engine)
    with engine.begin() as conn:
        for table_name, col_name, ddl_type in _COLUMN_MIGRATIONS:
            if not inspector.has_table(table_name):
                continue
            existing = {c["name"] for c in inspector.get_columns(table_name)}
            if col_name not in existing:
                conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {ddl_type}"))


def init_db(engine: Engine) -> sessionmaker:
    Base.metadata.create_all(bind=engine)
    _ensure_columns(engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)
