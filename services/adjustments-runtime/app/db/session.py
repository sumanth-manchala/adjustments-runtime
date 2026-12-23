from __future__ import annotations

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.models import Base


def build_engine(settings: Settings) -> Engine:
    url = settings.resolved_database_url
    connect_args = {"check_same_thread": False} if url.startswith("sqlite:") else {}
    return create_engine(url, pool_pre_ping=True, connect_args=connect_args)


def init_db(engine: Engine) -> sessionmaker:
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)
