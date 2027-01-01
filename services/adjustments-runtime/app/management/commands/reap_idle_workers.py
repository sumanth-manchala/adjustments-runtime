"""Django management command to reap idle OCP adjustment worker Pods & Services.

Intended to run as an OpenShift CronJob every 5-10 minutes when WORKER_BACKEND=ocp:
    python services/adjustments-runtime/manage.py reap_idle_workers --idle-ttl 1800
"""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand

from app.config import get_settings
from app.worker.ocp_pod import OcpPodWorkerBackend


class Command(BaseCommand):
    help = "Delete OCP adjustment worker Pods and Services idle longer than OCP_WORKER_IDLE_TTL_SECONDS."

    def add_arguments(self, parser: Any) -> None:
        parser.add_argument(
            "--idle-ttl",
            type=int,
            default=None,
            help="Idle TTL in seconds (defaults to OCP_WORKER_IDLE_TTL_SECONDS).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="List idle worker pods that would be deleted without deleting them.",
        )

    def handle(self, *args: Any, **options: Any) -> None:
        settings = get_settings()
        backend = OcpPodWorkerBackend(settings)
        reaped = backend.reap_idle_workers(
            idle_ttl_seconds=options.get("idle_ttl"),
            dry_run=bool(options.get("dry_run")),
        )
        verb = "Would reap" if options.get("dry_run") else "Reaped"
        if reaped:
            self.stdout.write(f"{verb} {len(reaped)} idle worker(s): {', '.join(reaped)}")
        else:
            self.stdout.write("No idle OCP worker pods found.")
