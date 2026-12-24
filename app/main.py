from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import (
    Depends,
    FastAPI,
    Form,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app.auth import (
    AdminSession,
    clear_login_failures,
    clear_session_cookie,
    cleanup_expired_sessions,
    create_session,
    delete_session_by_token,
    get_client_ip,
    get_session_by_token,
    is_ip_blocked,
    is_ws_origin_allowed,
    record_login_failure,
    set_login_csrf_cookie,
    set_session_cookie,
    verify_csrf,
)
from pydantic import BaseModel

from app.config import Settings, load_settings
from app.db import Database
from app.security import constant_time_equals, derive_fernet, verify_plain_password
from app.tg_manager import TelegramManager

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load_settings()
    db = Database(
        database_url=settings.database_url,
        keepalive_seconds=settings.db_keepalive_seconds,
    )
    await db.connect()
    await db.init_schema(str(BASE_DIR.parent / "sql" / "001_init.sql"))
    await cleanup_expired_sessions(db.require_pool())

    fernet = derive_fernet(settings.secret_key)
    tg = TelegramManager(settings.api_id, settings.api_hash, fernet)
    await tg.connect_all_saved(db.require_pool())

    app.state.settings = settings
    app.state.db = db
    app.state.fernet = fernet
    app.state.tg = tg
    logger.info("Ứng dụng Telegram Account Manager đã khởi động.")
    try:
        yield
    finally:
        await tg.disconnect_all()
        await db.close()
        logger.info("Ứng dụng đã dừng gọn gàng.")


app = FastAPI(
    title="Telegram Account Manager",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if not request.url.path.startswith("/static/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Database:
    return request.app.state.db


async def get_current_session(request: Request) -> AdminSession | None:
    settings = get_settings(request)
    db = get_db(request)
    raw_token = request.cookies.get(settings.session_cookie_name)
    return await get_session_by_token(db.require_pool(), raw_token)


async def require_session(request: Request) -> AdminSession:
    session = await get_current_session(request)
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Chưa đăng nhập hoặc phiên đã hết hạn.",
        )
    return session


@app.api_route("/health", methods=["GET", "HEAD"])
async def health(request: Request):
    """Endpoint cho Render & UptimeRobot ping mỗi 5 phút."""
    db: Database = request.app.state.db
    try:
        ok = await db.ping()
    except Exception:
        ok = False
    if request.method == "HEAD":
        return Response(status_code=200 if ok else 503)
    if ok:
        return JSONResponse({"status": "ok", "db": "connected"}, status_code=200)
    return JSONResponse({"status": "degraded", "db": "unavailable"}, status_code=503)


@app.get("/login", response_class=HTMLResponse)
async def login_page(request: Request):
    if await get_current_session(request) is not None:
        return RedirectResponse(url="/", status_code=status.HTTP_303_SEE_OTHER)
    settings = get_settings(request)
    response = templates.TemplateResponse(
        request=request,
        name="login.html",
        context={"error": None, "csrf_token": ""},
    )
    csrf_token = set_login_csrf_cookie(response, settings)
    final_response = templates.TemplateResponse(
        request=request,
        name="login.html",
        context={"error": None, "csrf_token": csrf_token},
    )
    final_response.set_cookie(
        key=settings.csrf_cookie_name,
        value=csrf_token,
        max_age=3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/login",
    )
    return final_response


@app.post("/login")
async def login_submit(
    request: Request,
    password: str = Form(...),
    csrf_token: str = Form(...),
):
    settings = get_settings(request)
    pool = get_db(request).require_pool()
    ip = get_client_ip(request)

    cookie_csrf = request.cookies.get(settings.csrf_cookie_name, "")
    if not cookie_csrf or not constant_time_equals(cookie_csrf, csrf_token):
        return templates.TemplateResponse(
            request=request,
            name="login.html",
            context={
                "error": "Phiên biểu mẫu hết hạn hoặc CSRF không hợp lệ. Vui lòng thử lại.",
                "csrf_token": cookie_csrf,
            },
            status_code=status.HTTP_403_FORBIDDEN,
        )

    blocked_seconds = await is_ip_blocked(pool, ip)
    if blocked_seconds > 0:
        minutes = max(1, (blocked_seconds + 59) // 60)
        return templates.TemplateResponse(
            request=request,
            name="login.html",
            context={
                "error": f"Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau {minutes} phút.",
                "csrf_token": cookie_csrf,
            },
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )

    if not verify_plain_password(password, settings.admin_password):
        lock_seconds = await record_login_failure(pool, ip, settings)
        if lock_seconds > 0:
            minutes = max(1, (lock_seconds + 59) // 60)
            msg = f"Sai mật khẩu. Địa chỉ IP tạm khoá {minutes} phút."
            code = status.HTTP_429_TOO_MANY_REQUESTS
        else:
            msg = "Mật khẩu không đúng."
            code = status.HTTP_401_UNAUTHORIZED
        return templates.TemplateResponse(
            request=request,
            name="login.html",
            context={"error": msg, "csrf_token": cookie_csrf},
            status_code=code,
        )

    await clear_login_failures(pool, ip)
    user_agent = request.headers.get("user-agent", "")
    raw_token, _, _ = await create_session(pool, settings, ip, user_agent)

    response = RedirectResponse(url="/", status_code=status.HTTP_303_SEE_OTHER)
    set_session_cookie(response, settings, raw_token)
    response.delete_cookie(key=settings.csrf_cookie_name, path="/login")
    return response


@app.post("/logout")
async def logout(
    request: Request,
    csrf_token: str = Form(default=""),
    session: AdminSession = Depends(require_session),
):
    supplied = csrf_token or request.headers.get("x-csrf-token", "")
    verify_csrf(session, supplied)
    settings = get_settings(request)
    pool = get_db(request).require_pool()
    raw_token = request.cookies.get(settings.session_cookie_name)
    await delete_session_by_token(pool, raw_token)

    response = RedirectResponse(url="/login", status_code=status.HTTP_303_SEE_OTHER)
    clear_session_cookie(response, settings)
    return response


@app.get("/", response_class=HTMLResponse)
async def dashboard(request: Request):
    session = await get_current_session(request)
    if session is None:
        return RedirectResponse(url="/login", status_code=status.HTTP_303_SEE_OTHER)
    return templates.TemplateResponse(
        request=request,
        name="dashboard.html",
        context={
            "csrf_token": session.csrf_token,
            "session_expires_at": session.expires_at.isoformat(),
        },
    )


@app.get("/api/me")
async def api_me(session: AdminSession = Depends(require_session)):
    return {
        "authenticated": True,
        "created_at": session.created_at.isoformat(),
        "expires_at": session.expires_at.isoformat(),
    }


class SendCodePayload(BaseModel):
    phone: str


class VerifyCodePayload(BaseModel):
    login_id: str
    code: str


class Verify2FAPayload(BaseModel):
    login_id: str
    password: str


def _get_tg(request: Request) -> TelegramManager:
    return request.app.state.tg


def _require_csrf_header(request: Request, session: AdminSession) -> None:
    verify_csrf(session, request.headers.get("x-csrf-token", ""))


@app.get("/api/accounts")
async def api_list_accounts(
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    pool = get_db(request).require_pool()
    accounts = await _get_tg(request).list_accounts(pool)
    return {"accounts": accounts}


@app.post("/api/accounts/send-code")
async def api_send_code(
    request: Request,
    payload: SendCodePayload,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    try:
        return await _get_tg(request).start_login(payload.phone)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@app.post("/api/accounts/verify-code")
async def api_verify_code(
    request: Request,
    payload: VerifyCodePayload,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    pool = get_db(request).require_pool()
    try:
        return await _get_tg(request).verify_code(pool, payload.login_id, payload.code)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@app.post("/api/accounts/verify-2fa")
async def api_verify_2fa(
    request: Request,
    payload: Verify2FAPayload,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    pool = get_db(request).require_pool()
    try:
        return await _get_tg(request).verify_2fa(pool, payload.login_id, payload.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@app.post("/api/accounts/{account_id}/logout")
async def api_logout_account(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    pool = get_db(request).require_pool()
    await _get_tg(request).logout_account(pool, account_id)
    return {"status": "logged_out", "account_id": account_id}


@app.delete("/api/accounts/{account_id}")
async def api_delete_account(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    pool = get_db(request).require_pool()
    await _get_tg(request).delete_account(pool, account_id)
    return {"status": "deleted", "account_id": account_id}


@app.websocket("/api/ws/status")
async def ws_status(websocket: WebSocket):
    settings: Settings = websocket.app.state.settings
    if not is_ws_origin_allowed(websocket, settings):
        await websocket.close(code=1008)
        return

    db: Database = websocket.app.state.db
    raw_token = websocket.cookies.get(settings.session_cookie_name)
    session = await get_session_by_token(db.require_pool(), raw_token)
    if session is None:
        await websocket.close(code=1008)
        return

    await websocket.accept()
    try:
        await websocket.send_json({"type": "connected", "phase": 2})
        while True:
            await asyncio.sleep(30)
            await websocket.send_json({"type": "ping"})
    except WebSocketDisconnect:
        return
