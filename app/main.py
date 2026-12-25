from __future__ import annotations

import asyncio
import logging
import os
import subprocess
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Request,
    Response,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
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
from telethon import TelegramClient
from telethon.errors import FloodWaitError

from app import tg_admin, tg_chat, tg_contacts, tg_media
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


def _compute_asset_version() -> str:
    """Lấy commit hash ngắn để cache-busting cho CSS/JS mỗi lần deploy."""
    env_commit = os.getenv("RENDER_GIT_COMMIT", "").strip()
    if env_commit:
        return env_commit[:7]
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(BASE_DIR.parent),
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2,
        ).strip()
        if out:
            return out
    except Exception:
        pass
    return "v2"


ASSET_VERSION = _compute_asset_version()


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
    logger.info("Ứng dụng Telegram Account Manager đã khởi động (assets=%s).", ASSET_VERSION)
    try:
        yield
    finally:
        tg_media.cleanup_all_temp_files()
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
    else:
        response.headers.setdefault("Cache-Control", "public, max-age=0, must-revalidate")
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
        context={"error": None, "csrf_token": "", "asset_v": ASSET_VERSION},
    )
    csrf_token = set_login_csrf_cookie(response, settings)
    final_response = templates.TemplateResponse(
        request=request,
        name="login.html",
        context={"error": None, "csrf_token": csrf_token, "asset_v": ASSET_VERSION},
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
                "asset_v": ASSET_VERSION,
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
                "asset_v": ASSET_VERSION,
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
            context={"error": msg, "csrf_token": cookie_csrf, "asset_v": ASSET_VERSION},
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
            "asset_v": ASSET_VERSION,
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


def _require_client(request: Request, account_id: int) -> TelegramClient:
    client = _get_tg(request).get_client(account_id)
    if client is None or not client.is_connected():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tài khoản chưa kết nối. Vui lòng đăng nhập lại tài khoản Telegram.",
        )
    return client


class ArchivePayload(BaseModel):
    archived: bool


class MutePayload(BaseModel):
    muted: bool


class SendMessagePayload(BaseModel):
    text: str
    reply_to: int | None = None
    schedule_iso: str | None = None


class EditMessagePayload(BaseModel):
    text: str


class ForwardMessagePayload(BaseModel):
    to_chat_id: int


class PinMessagePayload(BaseModel):
    unpin: bool = False


class ReactionPayload(BaseModel):
    emoji: str


class DraftPayload(BaseModel):
    text: str = ""


class ReadPayload(BaseModel):
    max_id: int | None = None


@app.get("/api/accounts/{account_id}/dialogs")
async def api_list_dialogs(
    account_id: int,
    request: Request,
    archived: bool = False,
    search: str = "",
    limit: int = 40,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        items = await tg_chat.list_dialogs(client, archived=archived, search=search, limit=limit)
        return {"dialogs": items}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/folders")
async def api_list_folders(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"folders": await tg_chat.list_folders(client)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/archive")
async def api_archive_dialog(
    account_id: int,
    chat_id: int,
    payload: ArchivePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.set_dialog_archive(client, chat_id, payload.archived)
        return {"status": "ok", "archived": payload.archived}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/mute")
async def api_mute_dialog(
    account_id: int,
    chat_id: int,
    payload: MutePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.set_dialog_mute(client, chat_id, payload.muted)
        return {"status": "ok", "muted": payload.muted}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/messages")
async def api_get_messages(
    account_id: int,
    chat_id: int,
    request: Request,
    limit: int = 35,
    offset_id: int = 0,
    search: str = "",
    around_id: int = 0,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        msgs = await tg_chat.get_messages(
            client, chat_id, limit=limit, offset_id=offset_id, search=search, around_id=around_id
        )
        return {"messages": msgs}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        logger.exception("Lỗi khi tải tin nhắn cho chat_id=%s", chat_id)
        raise HTTPException(
            status_code=500,
            detail=f"Không thể tải tin nhắn ({exc.__class__.__name__}).",
        ) from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages")
async def api_send_message(
    account_id: int,
    chat_id: int,
    payload: SendMessagePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        msg = await tg_chat.send_message(
            client,
            chat_id,
            payload.text,
            reply_to=payload.reply_to,
            schedule_iso=payload.schedule_iso,
        )
        return {"message": msg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.patch("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}")
async def api_edit_message(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: EditMessagePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        msg = await tg_chat.edit_message(client, chat_id, msg_id, payload.text)
        return {"message": msg}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.delete("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}")
async def api_delete_message(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.delete_message(client, chat_id, msg_id)
        return {"status": "deleted", "message_id": msg_id}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/forward")
async def api_forward_message(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: ForwardMessagePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.forward_message(client, chat_id, payload.to_chat_id, msg_id)
        return {"status": "forwarded"}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/pin")
async def api_pin_message(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: PinMessagePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.pin_message(client, chat_id, msg_id, unpin=payload.unpin)
        return {"status": "ok", "pinned": not payload.unpin}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/reaction")
async def api_react_message(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: ReactionPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.send_reaction(client, chat_id, msg_id, payload.emoji)
        return {"status": "ok"}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/draft")
async def api_save_draft(
    account_id: int,
    chat_id: int,
    payload: DraftPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.save_draft(client, chat_id, payload.text)
        return {"status": "saved"}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/read")
async def api_mark_read(
    account_id: int,
    chat_id: int,
    payload: ReadPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.mark_read(client, chat_id, max_id=payload.max_id)
        return {"status": "read"}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class PollPayload(BaseModel):
    question: str
    options: list[str]
    multiple_choice: bool = False


class LocationPayload(BaseModel):
    latitude: float
    longitude: float


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/media")
async def api_send_media(
    account_id: int,
    chat_id: int,
    request: Request,
    file: UploadFile = File(...),
    kind: str = Form(default="file"),
    caption: str = Form(default=""),
    reply_to: int | None = Form(default=None),
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    allowed_kinds = {"photo", "video", "file", "voice", "sticker", "gif"}
    safe_kind = kind if kind in allowed_kinds else "file"
    try:
        data = await file.read(tg_media.MAX_UPLOAD_BYTES + 1)
        return await tg_media.send_media_bytes(
            client=client,
            chat_id=chat_id,
            data=data,
            filename=file.filename or "upload.bin",
            caption=caption,
            kind=safe_kind,
            reply_to=reply_to,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/poll")
async def api_send_poll(
    account_id: int,
    chat_id: int,
    payload: PollPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_media.send_poll(
            client,
            chat_id,
            payload.question,
            payload.options,
            multiple_choice=payload.multiple_choice,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/location")
async def api_send_location(
    account_id: int,
    chat_id: int,
    payload: LocationPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_media.send_location(client, chat_id, payload.latitude, payload.longitude)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class CreateChatPayload(BaseModel):
    title: str
    about: str = ""
    is_channel: bool = False


class EditChatPayload(BaseModel):
    title: str | None = None
    about: str | None = None


class BanUserPayload(BaseModel):
    user_id: int
    unban: bool = False


class JoinRequestPayload(BaseModel):
    user_id: int
    approve: bool = True


class ProfilePayload(BaseModel):
    first_name: str
    last_name: str = ""
    about: str = ""


@app.get("/api/accounts/{account_id}/managed-chats")
async def api_managed_chats(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"chats": await tg_admin.list_managed_chats(client)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/managed-chats")
async def api_create_chat(
    account_id: int,
    payload: CreateChatPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.create_group_or_channel(
            client, payload.title, about=payload.about, is_channel=payload.is_channel
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.patch("/api/accounts/{account_id}/managed-chats/{chat_id}")
async def api_edit_chat(
    account_id: int,
    chat_id: int,
    payload: EditChatPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.update_chat_info(client, chat_id, title=payload.title, about=payload.about)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/managed-chats/{chat_id}/invite")
async def api_export_invite(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.export_invite_link(client, chat_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/managed-chats/{chat_id}/ban")
async def api_ban_user(
    account_id: int,
    chat_id: int,
    payload: BanUserPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.ban_user(client, chat_id, payload.user_id, unban=payload.unban)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/managed-chats/{chat_id}/join-request")
async def api_join_request(
    account_id: int,
    chat_id: int,
    payload: JoinRequestPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.approve_join_request(client, chat_id, payload.user_id, approve=payload.approve)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/settings/profile")
async def api_get_profile(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return await tg_admin.get_profile(client)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/settings/profile")
async def api_update_profile(
    account_id: int,
    payload: ProfilePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.update_profile(client, payload.first_name, payload.last_name, payload.about)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class UsernamePayload(BaseModel):
    username: str


@app.post("/api/accounts/{account_id}/settings/username")
async def api_update_username(
    account_id: int,
    payload: UsernamePayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.update_username(client, payload.username)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể đổi username: {exc.__class__.__name__}") from exc


@app.post("/api/accounts/{account_id}/settings/photo")
async def api_update_photo(
    account_id: int,
    request: Request,
    file: UploadFile = File(...),
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        data = await file.read(5 * 1024 * 1024 + 1)
        res = await tg_admin.update_profile_photo(client, data, file.filename or "avatar.jpg")
        tg_media.invalidate_avatar_cache(account_id)
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/avatar")
async def api_dialog_avatar(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        data = await tg_media.get_avatar_bytes(client, account_id, chat_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception:
        return Response(status_code=404)
    if not data:
        return Response(status_code=404)
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=600"},
    )


@app.get("/api/accounts/{account_id}/me/avatar")
async def api_me_avatar(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        me = await client.get_me()
        data = await tg_media.get_avatar_bytes(client, account_id, int(me.id))
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception:
        return Response(status_code=404)
    if not data:
        return Response(status_code=404)
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=600"},
    )


@app.get("/api/accounts/{account_id}/settings/sessions")
async def api_list_sessions(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"sessions": await tg_admin.list_authorizations(client)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.delete("/api/accounts/{account_id}/settings/sessions/{auth_hash}")
async def api_reset_session(
    account_id: int,
    auth_hash: str,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_admin.reset_authorization(client, int(auth_hash))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Mã phiên không hợp lệ.") from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/contacts")
async def api_list_contacts(
    account_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"contacts": await tg_contacts.list_contacts(client)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class ImportContactPayload(BaseModel):
    phone: str
    first_name: str = ""
    last_name: str = ""


@app.post("/api/accounts/{account_id}/contacts")
async def api_import_contact(
    account_id: int,
    payload: ImportContactPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_contacts.import_contact(
            client, payload.phone, payload.first_name, payload.last_name
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/clear-history")
async def api_clear_history(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        await tg_chat.clear_history(client, chat_id)
        return {"status": "cleared"}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/leave")
async def api_leave_chat(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.leave_chat(client, chat_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class ReportPayload(BaseModel):
    reason: str = "spam"
    message_ids: list[int] | None = None


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/report")
async def api_report_peer(
    account_id: int,
    chat_id: int,
    payload: ReportPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.report_peer(client, chat_id, payload.reason, payload.message_ids)
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/bot-commands")
async def api_bot_commands(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"commands": await tg_chat.get_bot_commands(client, chat_id)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/menu-button")
async def api_bot_menu_button(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return await tg_chat.get_bot_menu_button(client, chat_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/media")
async def api_get_message_media(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    client = _require_client(request, account_id)
    try:
        byte_iter, mime, filename, size = await tg_media.download_message_media(
            client=client,
            chat_id=chat_id,
            msg_id=msg_id,
            session_key=session.token_hash,
            peer_override=tg_chat.get_cached_peer(client, chat_id),
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc

    headers = {
        "Content-Disposition": f'inline; filename="{filename}"',
        "Cache-Control": "private, no-store",
    }
    if size is not None:
        headers["Content-Length"] = str(size)
    return StreamingResponse(byte_iter, media_type=mime, headers=headers)


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/sender-avatar")
async def api_message_sender_avatar(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        sender_id = await tg_chat.get_message_sender_id(client, chat_id, msg_id)
        if sender_id is None:
            return Response(status_code=404)
        data = await tg_media.get_avatar_bytes(client, account_id, sender_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception:
        return Response(status_code=404)
    if not data:
        return Response(status_code=404)
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=600"},
    )


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/sender-info")
async def api_message_sender_info(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return await tg_chat.get_message_sender_info(client, chat_id, msg_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


class CallbackButtonPayload(BaseModel):
    data: str


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/callback")
async def api_message_callback(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: CallbackButtonPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.click_inline_callback(client, chat_id, msg_id, payload.data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể xử lý nút bấm: {exc.__class__.__name__}") from exc


@app.get("/api/accounts/{account_id}/search/global")
async def api_search_global_peers(
    account_id: int,
    request: Request,
    q: str = "",
    limit: int = 20,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        chats = await tg_chat.search_global_peers(client, q, limit=limit)
        return {"chats": chats}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        logger.warning("search/global lỗi: %s", exc.__class__.__name__)
        raise HTTPException(status_code=400, detail=f"Không thể tìm kiếm toàn cầu ({exc.__class__.__name__}).") from exc


@app.get("/api/accounts/{account_id}/search/messages")
async def api_search_global_messages(
    account_id: int,
    request: Request,
    q: str = "",
    limit: int = 25,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        msgs = await tg_chat.search_global_messages(client, q, limit=limit)
        return {"messages": msgs}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        logger.warning("search/messages lỗi: %s", exc.__class__.__name__)
        raise HTTPException(status_code=400, detail=f"Không thể tìm nội dung tin nhắn ({exc.__class__.__name__}).") from exc


@app.get("/api/accounts/{account_id}/search/media")
async def api_search_global_media(
    account_id: int,
    request: Request,
    q: str = "",
    limit: int = 36,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        items = await tg_chat.search_global_messages(client, q, limit=limit, media_only=True)
        return {"items": items}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        logger.warning("search/media lỗi: %s", exc.__class__.__name__)
        raise HTTPException(status_code=400, detail=f"Không thể tìm media ({exc.__class__.__name__}).") from exc


@app.get("/api/accounts/{account_id}/search/posts")
async def api_search_channel_posts(
    account_id: int,
    request: Request,
    q: str = "",
    limit: int = 25,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        items = await tg_chat.search_channel_posts(client, q, limit=limit)
        return {"messages": items}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        logger.warning("search/posts lỗi: %s", exc.__class__.__name__)
        raise HTTPException(status_code=400, detail=f"Không thể tìm bài viết kênh ({exc.__class__.__name__}).") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/thumb")
async def api_message_thumb(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        data = await tg_media.get_message_thumb_bytes(
            client, account_id, chat_id, msg_id, peer_override=tg_chat.get_cached_peer(client, chat_id)
        )
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception:
        return Response(status_code=404)
    if not data:
        return Response(status_code=404)
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=600"},
    )


class EditScheduledPayload(BaseModel):
    text: str
    schedule_iso: str | None = None


class VotePollPayload(BaseModel):
    options: list[str]


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/scheduled")
async def api_list_scheduled(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"messages": await tg_chat.list_scheduled_messages(client, chat_id)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.patch("/api/accounts/{account_id}/dialogs/{chat_id}/scheduled/{msg_id}")
async def api_edit_scheduled(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: EditScheduledPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.edit_scheduled_message(client, chat_id, msg_id, payload.text, payload.schedule_iso)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.delete("/api/accounts/{account_id}/dialogs/{chat_id}/scheduled/{msg_id}")
async def api_delete_scheduled(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.delete_scheduled_messages(client, chat_id, [msg_id])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/scheduled/{msg_id}/send-now")
async def api_send_scheduled_now(
    account_id: int,
    chat_id: int,
    msg_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.send_scheduled_messages_now(client, chat_id, [msg_id])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.get("/api/accounts/{account_id}/dialogs/{chat_id}/pinned")
async def api_list_pinned(
    account_id: int,
    chat_id: int,
    request: Request,
    limit: int = 50,
    session: AdminSession = Depends(require_session),
):
    del session
    client = _require_client(request, account_id)
    try:
        return {"messages": await tg_chat.list_pinned_messages(client, chat_id, limit=limit)}
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/unpin-all")
async def api_unpin_all(
    account_id: int,
    chat_id: int,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.unpin_all_messages(client, chat_id)
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc


@app.post("/api/accounts/{account_id}/dialogs/{chat_id}/messages/{msg_id}/vote")
async def api_vote_poll(
    account_id: int,
    chat_id: int,
    msg_id: int,
    payload: VotePollPayload,
    request: Request,
    session: AdminSession = Depends(require_session),
):
    _require_csrf_header(request, session)
    client = _require_client(request, account_id)
    try:
        return await tg_chat.vote_poll(client, chat_id, msg_id, payload.options)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FloodWaitError as exc:
        raise HTTPException(status_code=429, detail=f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể bỏ phiếu: {exc.__class__.__name__}") from exc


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
        await websocket.send_json({"type": "connected", "phase": 4})
        while True:
            await asyncio.sleep(30)
            await websocket.send_json({"type": "ping"})
    except WebSocketDisconnect:
        return
    finally:
        tg_media.cleanup_session_temp_files(session.token_hash)
