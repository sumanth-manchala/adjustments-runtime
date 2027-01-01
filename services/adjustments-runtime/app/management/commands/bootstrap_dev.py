from __future__ import annotations

import os
from typing import Any

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand

from app.registry import seed_registered_models


class Command(BaseCommand):
    help = "Seed default RegisteredModel entries and auto-create the local dev admin superuser."

    def handle(self, *args: Any, **options: Any) -> None:
        created_models = seed_registered_models()
        self.stdout.write(f"RegisteredModel sync complete ({created_models} newly added).")

        username = os.environ.get("DJANGO_SUPERUSER_USERNAME", "admin")
        password = os.environ.get("DJANGO_SUPERUSER_PASSWORD", "admin")
        email = os.environ.get("DJANGO_SUPERUSER_EMAIL", "admin@ccar.local")

        User = get_user_model()
        if not User.objects.filter(username=username).exists():
            User.objects.create_superuser(username=username, email=email, password=password)
            self.stdout.write(
                f"Created dev superuser '{username}' (password: '{password}') for /admin/."
            )
        else:
            self.stdout.write(f"Superuser '{username}' already exists.")
