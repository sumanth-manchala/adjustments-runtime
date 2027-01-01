#!/usr/bin/env python3
"""Pure-Python local PostgreSQL cluster helper (uses only Pixi-installed Postgres binaries)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

IS_WINDOWS = os.name == "nt"
PROJECT_ROOT = Path(__file__).resolve().parent.parent
PGDATA = PROJECT_ROOT / ".local_data" / "pgdata"
PGLOG = PROJECT_ROOT / ".local_data" / "postgres.log"
WAREHOUSE = PROJECT_ROOT / ".local_data" / "warehouse"
PGHOST = "127.0.0.1"


def _bin(name: str) -> str:
    return shutil.which(name) or name


def _uid() -> int:
    return os.getuid() if hasattr(os, "getuid") else 0


def _is_root() -> bool:
    return hasattr(os, "geteuid") and os.geteuid() == 0


def _require_non_root() -> None:
    if _is_root():
        raise SystemExit(
            "PostgreSQL refuses to run as root (UID 0).\n"
            "Use zero-daemon SQLite instead:  pixi run setup --mode local && pixi run dev --mode local\n"
            "Or run as a non-root user."
        )


def _config() -> tuple[Path, int, str, str, str]:
    default_pgrun = Path(tempfile.gettempdir()) / f"ccar-pgrun-{_uid()}"
    pgrun = Path(os.environ.get("PGRUN", str(default_pgrun)))
    pgport = int(os.environ.get("PGPORT", "54320"))
    db_user = os.environ.get("CCAR_PG_USER", "ccar")
    db_pass = os.environ.get("CCAR_PG_PASSWORD", "ccar_pass")
    db_name = os.environ.get("CCAR_PG_DB", "ccar_platform")
    if not IS_WINDOWS:
        pgrun.mkdir(parents=True, exist_ok=True)
    WAREHOUSE.mkdir(parents=True, exist_ok=True)
    return pgrun, pgport, db_user, db_pass, db_name


def _pg_running() -> bool:
    if not (PGDATA / "PG_VERSION").exists():
        return False
    res = subprocess.run(
        [_bin("pg_ctl"), "-D", str(PGDATA), "status"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def _run(cmd: list[str], *, input_text: str | None = None) -> None:
    res = subprocess.run(cmd, input=input_text, text=True)
    if res.returncode != 0:
        raise SystemExit(res.returncode)


def start_cluster() -> None:
    _require_non_root()
    pgrun, pgport, _, _, _ = _config()
    if _pg_running():
        print(f"PostgreSQL is already running on port {pgport}")
        return
    if not (PGDATA / "PG_VERSION").exists():
        raise SystemExit(
            f"PostgreSQL cluster not initialized at {PGDATA}. Run: pixi run pg-init"
        )
    pg_opts = f"-h {PGHOST} -p {pgport}" if IS_WINDOWS else f"-k {pgrun} -h {PGHOST} -p {pgport}"
    _run(
        [
            _bin("pg_ctl"),
            "-D",
            str(PGDATA),
            "-l",
            str(PGLOG),
            "-o",
            pg_opts,
            "start",
        ]
    )
    for _ in range(30):
        probe = subprocess.run(
            [_bin("pg_isready"), "-h", PGHOST, "-p", str(pgport)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if probe.returncode == 0:
            print(f"PostgreSQL is ready at {PGHOST}:{pgport}")
            return
        time.sleep(0.5)
    raise SystemExit(f"PostgreSQL failed to become ready; check {PGLOG}")


def stop_cluster() -> None:
    if _pg_running():
        _run([_bin("pg_ctl"), "-D", str(PGDATA), "-m", "fast", "-w", "stop"])
    else:
        print("PostgreSQL is not running")


def status_cluster() -> None:
    if not (PGDATA / "PG_VERSION").exists():
        print(f"PostgreSQL cluster not initialized at {PGDATA}")
        raise SystemExit(3)
    res = subprocess.run([_bin("pg_ctl"), "-D", str(PGDATA), "status"])
    raise SystemExit(res.returncode)


def init_cluster() -> None:
    _require_non_root()
    pgrun, pgport, db_user, db_pass, db_name = _config()
    if (PGDATA / "PG_VERSION").exists():
        print(f"PostgreSQL cluster already initialized at {PGDATA}")
    else:
        print(f"Initializing PostgreSQL cluster at {PGDATA}...")
        _run(
            [
                _bin("initdb"),
                "-D",
                str(PGDATA),
                "--username=postgres",
                "--auth=trust",
                "--encoding=UTF8",
                "--no-locale",
            ]
        )
        conf_path = PGDATA / "postgresql.conf"
        with conf_path.open("a", encoding="utf-8") as fh:
            fh.write(f"listen_addresses = '{PGHOST}'\n")
            fh.write(f"port = {pgport}\n")
            if not IS_WINDOWS:
                fh.write(f"unix_socket_directories = '{pgrun}'\n")

    started_temp = False
    if not _pg_running():
        start_cluster()
        started_temp = True

    connect_host = PGHOST if IS_WINDOWS else str(pgrun)
    print(f"Ensuring role '{db_user}' and database '{db_name}' exist...")
    role_sql = f"""
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '{db_user}') THEN
    CREATE ROLE {db_user} WITH LOGIN PASSWORD '{db_pass}' CREATEDB;
  ELSE
    ALTER ROLE {db_user} WITH PASSWORD '{db_pass}';
  END IF;
END
$$;
"""
    _run(
        [
            _bin("psql"),
            "-h",
            connect_host,
            "-p",
            str(pgport),
            "-U",
            "postgres",
            "-d",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
        ],
        input_text=role_sql,
    )

    check = subprocess.run(
        [
            _bin("psql"),
            "-h",
            connect_host,
            "-p",
            str(pgport),
            "-U",
            "postgres",
            "-d",
            "postgres",
            "-tAc",
            f"SELECT 1 FROM pg_database WHERE datname='{db_name}'",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    if check.stdout.strip() != "1":
        _run(
            [
                _bin("createdb"),
                "-h",
                connect_host,
                "-p",
                str(pgport),
                "-U",
                "postgres",
                "-O",
                db_user,
                db_name,
            ]
        )

    print(
        f"PostgreSQL local setup complete "
        f"(postgresql+psycopg2://{db_user}:{db_pass}@{PGHOST}:{pgport}/{db_name})"
    )
    if started_temp:
        stop_cluster()


def main() -> None:
    action = sys.argv[1] if len(sys.argv) > 1 else "status"
    if action == "init":
        init_cluster()
    elif action == "start":
        start_cluster()
    elif action == "stop":
        stop_cluster()
    elif action == "status":
        status_cluster()
    else:
        raise SystemExit(f"Usage: {sys.argv[0]} {{init|start|stop|status}}")


if __name__ == "__main__":
    main()
