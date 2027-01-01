from __future__ import annotations

import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "app.settings")

from django.conf import settings
from django.contrib.staticfiles.handlers import ASGIStaticFilesHandler
from django.core.asgi import get_asgi_application

_django_asgi_app = get_asgi_application()
application = ASGIStaticFilesHandler(_django_asgi_app) if settings.DEBUG else _django_asgi_app
