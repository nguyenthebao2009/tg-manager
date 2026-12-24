from __future__ import annotations

import os
from dataclasses import dataclass
from dotenv import load_dotenv

load_dotenv()


def _parse_bool(value: str | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    api_id: int
    api_hash: str
    database_url: str
    admin_password: str
    secret_key: str
    cookie_secure: bool
    allowed_origins: tuple[str, ...]
    session_cookie_name: str = "tgm_session"
    csrf_cookie_name: str = "tgm_csrf"
    session_ttl_seconds: int = 60 * 60 * 24 * 7  # 7 ngày
    login_max_attempts: int = 5
    login_window_seconds: int = 60 * 15  # 15 phút
    login_block_seconds: int = 60 * 15  # khoá 15 phút
    db_keepalive_seconds: int = 60 * 4  # SELECT 1 mỗi 4 phút


def load_settings() -> Settings:
    api_id_raw = os.getenv("API_ID", "").strip()
    api_hash = os.getenv("API_HASH", "").strip()
    database_url = os.getenv("DATABASE_URL", "").strip()
    admin_password = os.getenv("ADMIN_PASSWORD", "")
    secret_key = os.getenv("SECRET_KEY", "").strip()

    missing: list[str] = []
    if not api_id_raw:
        missing.append("API_ID")
    if not api_hash:
        missing.append("API_HASH")
    if not database_url:
        missing.append("DATABASE_URL")
    if not admin_password:
        missing.append("ADMIN_PASSWORD")
    if not secret_key:
        missing.append("SECRET_KEY")

    if missing:
        raise RuntimeError(f"Thiếu biến môi trường bắt buộc: {', '.join(missing)}")

    try:
        api_id = int(api_id_raw)
    except ValueError as exc:
        raise RuntimeError("API_ID phải là số nguyên.") from exc

    if len(secret_key) < 32:
        raise RuntimeError("SECRET_KEY phải dài tối thiểu 32 ký tự.")

    origins_raw = os.getenv("ALLOWED_ORIGINS", "").strip()
    allowed_origins = tuple(
        o.strip().rstrip("/") for o in origins_raw.split(",") if o.strip()
    )

    return Settings(
        api_id=api_id,
        api_hash=api_hash,
        database_url=database_url,
        admin_password=admin_password,
        secret_key=secret_key,
        cookie_secure=_parse_bool(os.getenv("COOKIE_SECURE"), default=True),
        allowed_origins=allowed_origins,
    )
