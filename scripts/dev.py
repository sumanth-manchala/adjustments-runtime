#!/usr/bin/env python3
"""Simple, customizable CLI launcher for adjustments-runtime (used by Pixi tasks)."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

IS_WINDOWS = os.name == "nt"
PROJECT_ROOT = Path(__file__).resolve().parent.parent
PG_SCRIPT = PROJECT_ROOT / "scripts" / "pg_local.py"
UI_DIR = PROJECT_ROOT / "apps" / "adjustments-ui"
VALID_MODES = ("postgres_local", "local", "postgres_rustfs")


def _bin(name: str) -> str:
    return shutil.which(name) or name


def _is_root() -> bool:
    return hasattr(os, "geteuid") and os.geteuid() == 0


def _resolve_mode(explicit_mode: str | None) -> str:
    if explicit_mode is not None:
        if explicit_mode == "postgres_local" and _is_root():
            raise SystemExit(
                "PostgreSQL refuses to run as root (UID 0). "
                "Use zero-daemon SQLite instead: --mode local"
            )
        return explicit_mode
    env_mode = os.environ.get("STORAGE_MODE")
    if env_mode in VALID_MODES:
        return env_mode
    if _is_root():
        print(
            "Note: running as root (PostgreSQL refuses root); defaulting to --mode local (SQLite).",
            flush=True,
        )
        return "local"
    return "postgres_local"


def _default_pg_port() -> int:
    raw = os.environ.get("PGPORT")
    if raw and raw.isdigit():
        return int(raw)
    return 54320


def _build_env(
    mode: str,
    pg_port: int,
    *,
    api_host: str = "127.0.0.1",
    api_port: int = 8000,
    ui_port: int = 5173,
    delay_ms: int | None = None,
) -> dict[str, str]:
    env = os.environ.copy()
    # Ensure repo packages (adjust_sdk, examples, adjustments-runtime) are always importable
    # regardless of shell env-var expansion differences (cmd.exe vs PowerShell vs bash).
    repo_paths = [
        str(PROJECT_ROOT),
        str(PROJECT_ROOT / "packages" / "adjust-sdk"),
        str(PROJECT_ROOT / "services" / "adjustments-runtime"),
    ]
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = os.pathsep.join(
        repo_paths + ([existing_pp] if existing_pp else [])
    )
    env["STORAGE_MODE"] = mode
    env["PGPORT"] = str(pg_port)

    # Respect explicit user overrides; otherwise clear stale values for local/default modes
    if mode == "postgres_local" and "DATABASE_URL" not in os.environ:
        env["DATABASE_URL"] = (
            f"postgresql+psycopg2://ccar:ccar_pass@127.0.0.1:{pg_port}/ccar_platform"
        )
    if mode == "postgres_local" and "ICEBERG_CATALOG_URI" not in os.environ:
        env["ICEBERG_CATALOG_URI"] = env["DATABASE_URL"]

    env["API_PROXY_TARGET"] = f"http://{api_host}:{api_port}"
    env["CORS_ORIGINS"] = json.dumps(
        [f"http://localhost:{ui_port}", f"http://127.0.0.1:{ui_port}"]
    )
    if delay_ms is not None:
        env["SIMULATED_STARTUP_DELAY_MS"] = str(delay_ms)
    return env


def _run(cmd: list[str], env: dict[str, str] | None = None) -> None:
    printable = " ".join(cmd)
    print(f"-> {printable}", flush=True)
    result = subprocess.run(cmd, cwd=PROJECT_ROOT, env=env)
    if result.returncode != 0:
        raise SystemExit(result.returncode)


def _terminate_procs(procs: list[subprocess.Popen[bytes]]) -> None:
    for proc in procs:
        if proc.poll() is None:
            if IS_WINDOWS:
                proc.terminate()
            else:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                except ProcessLookupError:
                    pass
    deadline = time.monotonic() + 5.0
    for proc in procs:
        remaining = max(0.0, deadline - time.monotonic())
        if proc.poll() is None:
            try:
                proc.wait(timeout=remaining)
            except subprocess.TimeoutExpired:
                if IS_WINDOWS:
                    proc.kill()
                else:
                    try:
                        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                    except ProcessLookupError:
                        pass


def cmd_setup(args: argparse.Namespace) -> None:
    mode = _resolve_mode(args.mode)
    env = _build_env(mode, args.pg_port)
    print(f"Setting up adjustments-runtime (mode={mode})...", flush=True)

    if not args.skip_ui:
        _run([_bin("pnpm"), "--dir", str(UI_DIR), "install"], env=env)

    if mode == "postgres_local":
        _run([sys.executable, str(PG_SCRIPT), "init"], env=env)
        _run([sys.executable, str(PG_SCRIPT), "start"], env=env)

    manage_py = str(PROJECT_ROOT / "services" / "adjustments-runtime" / "manage.py")
    _run([sys.executable, manage_py, "migrate", "--noinput"], env=env)
    _run([sys.executable, manage_py, "bootstrap_dev"], env=env)

    seed_cmd = [sys.executable, "-m", "examples.seed_iceberg"]
    if args.reset:
        seed_cmd.append("--reset")
    _run(seed_cmd, env=env)

    print(
        "\nSetup complete!\n"
        f"  Storage mode : {mode}\n"
        "  Django Admin : http://127.0.0.1:8000/admin/ (admin / admin)\n"
        "  Start app    : pixi run dev"
        + (f" --mode {mode}" if mode != "postgres_local" else "")
        + (f" --pg-port {args.pg_port}" if mode == "postgres_local" and args.pg_port != 54320 else "")
    )


def cmd_seed(args: argparse.Namespace) -> None:
    mode = _resolve_mode(args.mode)
    env = _build_env(mode, args.pg_port)
    if mode == "postgres_local":
        _run([sys.executable, str(PG_SCRIPT), "start"], env=env)
    seed_cmd = [sys.executable, "-m", "examples.seed_iceberg"]
    if args.reset:
        seed_cmd.append("--reset")
    _run(seed_cmd, env=env)


def cmd_start(args: argparse.Namespace) -> None:
    if args.api_only and args.ui_only:
        raise SystemExit("Cannot combine --api-only and --ui-only")

    mode = _resolve_mode(args.mode)
    api_port = args.api_port
    ui_port = args.ui_port
    if args.port is not None:
        if args.ui_only:
            ui_port = args.port
        else:
            api_port = args.port

    env = _build_env(
        mode,
        args.pg_port,
        api_host=args.host,
        api_port=api_port,
        ui_port=ui_port,
        delay_ms=args.delay_ms,
    )

    if mode == "postgres_local" and not args.ui_only:
        _run([sys.executable, str(PG_SCRIPT), "start"], env=env)

    if args.seed and not args.ui_only:
        _run([sys.executable, "-m", "examples.seed_iceberg"], env=env)

    commands: list[tuple[str, list[str]]] = []
    if not args.ui_only:
        uvicorn_cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "app.asgi:application",
            "--app-dir",
            "services/adjustments-runtime",
            "--host",
            args.host,
            "--port",
            str(api_port),
        ]
        if not args.no_reload:
            uvicorn_cmd.append("--reload")
        commands.append(("api", uvicorn_cmd))

    if not args.api_only:
        commands.append(
            (
                "ui",
                [
                    _bin("pnpm"),
                    "--dir",
                    str(UI_DIR),
                    "exec",
                    "vite",
                    "--port",
                    str(ui_port),
                    "--strictPort",
                ],
            )
        )

    print(f"\nStarting adjustments-runtime (mode={mode})")
    if not args.ui_only:
        print(f"  Django Admin  : http://{args.host}:{api_port}/admin/ (admin / admin)")
        print(f"  DRF API       : http://{args.host}:{api_port}/api/models")
    if not args.api_only:
        print(f"  Curve Studio  : http://localhost:{ui_port}/")
        print(f"  Walkthrough   : http://localhost:{ui_port}/?demo=stageshow")
    print("  Press Ctrl+C to stop.\n", flush=True)

    procs: list[subprocess.Popen[bytes]] = []
    stopping = False

    def _handle_stop(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True
        _terminate_procs(procs)

    signal.signal(signal.SIGINT, _handle_stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_stop)

    try:
        for _name, cmd in commands:
            if IS_WINDOWS:
                creationflags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                procs.append(
                    subprocess.Popen(cmd, cwd=PROJECT_ROOT, env=env, creationflags=creationflags)
                )
            else:
                procs.append(
                    subprocess.Popen(cmd, cwd=PROJECT_ROOT, env=env, start_new_session=True)
                )
        exit_code = 0
        while not stopping:
            for proc in procs:
                rc = proc.poll()
                if rc is not None:
                    exit_code = rc
                    stopping = True
                    break
            time.sleep(0.25)
    finally:
        _terminate_procs(procs)

    if exit_code not in (0, -signal.SIGINT, -signal.SIGTERM):
        raise SystemExit(exit_code)


def cmd_check(args: argparse.Namespace) -> None:
    _run(
        [
            _bin("ty"),
            "check",
            "packages/adjust-sdk",
            "examples",
            "services/adjustments-runtime",
            "scripts",
        ]
    )
    _run(
        [sys.executable, "-m", "pytest", "services/adjustments-runtime/tests", "-v"],
        env=_build_env("local", args.pg_port),
    )
    if args.pg:
        _run(
            [sys.executable, "-m", "pytest", "services/adjustments-runtime/tests", "-v"],
            env=_build_env("postgres_local", args.pg_port),
        )
    if not args.skip_ui:
        _run([_bin("pnpm"), "--dir", str(UI_DIR), "run", "build"])


def _add_storage_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--mode",
        choices=VALID_MODES,
        default=None,
        help="Storage mode: postgres_local (default, or local when running as root), local (SQLite), or postgres_rustfs (external Postgres + S3)",
    )
    parser.add_argument(
        "--pg-port",
        type=int,
        default=_default_pg_port(),
        help="Port for local Pixi PostgreSQL (default: 54320 or $PGPORT)",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="scripts/dev.py",
        description="Unified setup, dev server, seed, and check launcher for adjustments-runtime.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_setup = sub.add_parser("setup", help="Install UI deps, init storage, and seed Iceberg tables")
    _add_storage_flags(p_setup)
    p_setup.add_argument("--reset", action="store_true", help="Drop and recreate seeded Iceberg tables")
    p_setup.add_argument("--skip-ui", action="store_true", help="Skip pnpm install for the UI")
    p_setup.set_defaults(func=cmd_setup)

    p_seed = sub.add_parser("seed", help="Seed or reset sample Iceberg tables")
    _add_storage_flags(p_seed)
    p_seed.add_argument("--reset", action="store_true", help="Drop and recreate seeded Iceberg tables")
    p_seed.set_defaults(func=cmd_seed)

    p_start = sub.add_parser("start", help="Run FastAPI runtime and React UI together (or individually)")
    _add_storage_flags(p_start)
    p_start.add_argument("--host", default="127.0.0.1", help="API bind host (default: 127.0.0.1)")
    p_start.add_argument("--api-port", type=int, default=8000, help="FastAPI port (default: 8000)")
    p_start.add_argument("--ui-port", type=int, default=5173, help="Vite UI port (default: 5173)")
    p_start.add_argument("--port", type=int, default=None, help="Shorthand port for --api-only or --ui-only")
    p_start.add_argument("--delay-ms", type=int, default=0, help="Simulated session startup delay (ms)")
    p_start.add_argument("--no-reload", action="store_true", help="Disable uvicorn auto-reload")
    p_start.add_argument("--seed", action="store_true", help="Ensure sample Iceberg tables are seeded before launch")
    p_start.add_argument("--api-only", action="store_true", help="Start only the FastAPI backend")
    p_start.add_argument("--ui-only", action="store_true", help="Start only the React UI")
    p_start.set_defaults(func=cmd_start)

    p_check = sub.add_parser("check", help="Run ty typecheck, pytest, and UI build")
    p_check.add_argument("--pg", action="store_true", help="Also run pytest against local PostgreSQL")
    p_check.add_argument("--pg-port", type=int, default=_default_pg_port(), help="PostgreSQL port for --pg")
    p_check.add_argument("--skip-ui", action="store_true", help="Skip frontend build check")
    p_check.set_defaults(func=cmd_check)

    return parser


def main() -> None:
    args = build_parser().parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
