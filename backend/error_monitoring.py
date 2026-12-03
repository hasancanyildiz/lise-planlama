import logging
import os

import sentry_sdk
from sentry_sdk.integrations.fastapi import FastApiIntegration
from sentry_sdk.integrations.starlette import StarletteIntegration
from sentry_sdk.types import Event, Hint
from sentry_sdk.utils import BadDsn

logger = logging.getLogger(__name__)


def minimize_error_event(event: Event, _hint: Hint) -> Event | None:
    exceptions = event.get("exception", {}).get("values", [])
    if not exceptions:
        return None

    # Keep source locations for debugging. Request data, exception messages
    # and SQL parameters can contain school records.
    for exception in exceptions:
        for key in tuple(exception):
            if key not in {"type", "module", "mechanism", "stacktrace"}:
                exception.pop(key)
        if "mechanism" in exception:
            exception["mechanism"].pop("data", None)
            exception["mechanism"].pop("meta", None)
        for frame in exception.get("stacktrace", {}).get("frames", []):
            for key in tuple(frame):
                if key not in {"filename", "lineno", "function", "module", "in_app"}:
                    frame.pop(key)

    for key in tuple(event):
        if key not in {
            "event_id", "timestamp", "platform", "level", "environment", "release",
            "exception", "sdk",
        }:
            event.pop(key)
    return event


def configure_error_monitoring(*, production: bool) -> None:
    dsn = os.environ.get("SENTRY_DSN", "").strip()
    if not production or not dsn:
        return

    try:
        sentry_sdk.init(
            dsn=dsn,
            environment="production",
            default_integrations=False,
            auto_enabling_integrations=False,
            integrations=[StarletteIntegration(), FastApiIntegration()],
            data_collection={
                "user_info": False,
                "http_bodies": [],
                "stack_frame_variables": False,
            },
            max_breadcrumbs=0,
            send_client_reports=False,
            before_send=minimize_error_event,
        )
    except BadDsn:
        logger.warning("SENTRY_DSN geçersiz. Hata izleme etkinleştirilemedi.")
