from pathlib import Path
import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api import admin, auth, community, cron, profiles, reports, tournaments
from app.core.config import get_settings
from app.db.session import init_db
from app.db.seed import seed_if_empty

settings = get_settings()

app = FastAPI(
    title="Student Padel Ireland API",
    version="0.1.0",
    description="Tournament platform for Irish student padel",
)

_cors_origins = settings.cors_origins()

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
)

UPLOAD_DIR = Path(__file__).resolve().parent.parent / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
(UPLOAD_DIR / "profiles").mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")

app.include_router(admin.router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(community.router, prefix="/api")
app.include_router(cron.router, prefix="/api")
app.include_router(profiles.router, prefix="/api")
app.include_router(reports.router, prefix="/api")
app.include_router(tournaments.router, prefix="/api")


def _warn_production_config() -> None:
    if not settings.is_production():
        return
    if settings.secret_key in {"", "dev-secret-change-me", "change-me-to-a-long-random-string"}:
        print("WARNING: SECRET_KEY is still a default value - set a long random secret in production.")
    if settings.is_sqlite_db():
        print("WARNING: DATABASE_URL is SQLite - use Supabase Postgres for production.")
    if not settings.stripe_secret_key:
        print("INFO: Stripe not configured - tournament registration will use demo (free) payments.")
    elif not settings.stripe_webhook_secret:
        print(
            "WARNING: STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is missing - "
            "webhooks will fail. Add a Checkout webhook for checkout.session.completed "
            "(and async_payment_succeeded) to /api/webhooks/stripe."
        )
    if settings.should_seed_demo():
        print("WARNING: SEED_DEMO_DATA is enabled in production - demo passwords will be created.")
    if not (settings.admin_email or "").strip() or not (settings.admin_password or ""):
        print(
            "WARNING: ADMIN_EMAIL / ADMIN_PASSWORD are not set - "
            "the sole platform admin cannot be created or synced from env."
        )
    if settings.resend_api_key and not settings.cron_secret:
        print(
            "WARNING: RESEND_API_KEY is set but CRON_SECRET is missing - "
            "day-before tournament reminder cron cannot authenticate."
        )
    from_addr = (settings.email_from or "").lower()
    if settings.resend_api_key and "studentpadelireland.ie" in from_addr:
        print(
            "WARNING: EMAIL_FROM uses studentpadelireland.ie which Resend rejects. "
            "Set EMAIL_FROM to a verified domain, e.g. "
            "'Student Padel Ireland <noreply@studentpadel.ie>'."
        )


@app.on_event("startup")
def on_startup():
    _warn_production_config()
    init_db()
    seed_if_empty()


@app.get("/health")
def health():
    # RENDER_GIT_COMMIT is set automatically on Render deploys
    sha = (os.environ.get("RENDER_GIT_COMMIT") or os.environ.get("GIT_COMMIT") or "").strip()
    return {
        "status": "ok",
        "service": "student-padel-ireland",
        "git_sha": sha[:12] if sha else "unknown",
    }


@app.get("/api/config/public")
def public_config():
    fee = max(0, int(settings.service_fee_cents or 0))
    return {
        "stripe_publishable_key": settings.stripe_publishable_key or None,
        "frontend_url": settings.frontend_url,
        "demo_payments": not bool(settings.stripe_secret_key),
        "environment": settings.environment,
        # Charged on Stripe Checkout only (not pay-on-arrival)
        "service_fee_cents": fee if settings.stripe_secret_key else 0,
        # Lets newer app builds hide options this server would refuse
        "features": ["social_formats", "schedule_repack"],
    }


@app.get("/api/app-version")
def app_version():
    """Public soft-update policy for native iOS/Android shells (no auth)."""
    return {
        "ios": {
            "latest": (settings.app_version_ios_latest or "1.0.8").strip(),
            "store_url": (settings.app_store_url or "").strip(),
        },
        "android": {
            "latest": (settings.app_version_android_latest or "1.0.7").strip(),
            "store_url": (settings.play_store_url or "").strip(),
        },
    }
