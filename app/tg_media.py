from __future__ import annotations

import asyncio
import io
import logging
import mimetypes
import os
import re
import secrets
import shutil
import time
import uuid
from pathlib import Path
from typing import Any, AsyncIterator

from telethon import TelegramClient, functions, types
from telethon.errors import FloodWaitError

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB để an toàn RAM trên Render
MAX_RAM_MEDIA_BYTES = 20 * 1024 * 1024  # <= 20 MB trả thẳng qua RAM, không ghi đĩa
TEMP_MEDIA_ROOT = Path("/tmp/tg_media_cache")
TEMP_MEDIA_TTL_SECONDS = 10 * 60  # tự xoá sau 10 phút
AVATAR_CACHE_TTL_SECONDS = 12 * 60  # 12 phút
AVATAR_CACHE_MAX_ITEMS = 300

# (account_id, chat_id) -> (jpeg_bytes | None, expires_at_monotonic)
_avatar_cache: dict[tuple[int, int], tuple[bytes | None, float]] = {}

# session_token_hash -> set[Path] các file tạm (>20MB) của phiên đó
_session_temp_files: dict[str, set[Path]] = {}
_cleanup_tasks: set[asyncio.Task[None]] = set()


def _safe_filename(name: str, fallback: str = "media") -> str:
    base = os.path.basename(name or "").strip()
    cleaned = re.sub(r'[^A-Za-z0-9._-]+', "_", base)
    return cleaned[:100] or fallback


def _delete_file_quiet(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except Exception:
        pass
    try:
        parent = path.parent
        if parent != TEMP_MEDIA_ROOT and parent.exists() and not any(parent.iterdir()):
            parent.rmdir()
    except Exception:
        pass


def cleanup_session_temp_files(session_key: str) -> None:
    """Xoá ngay mọi file tạm thuộc về phiên khi WebSocket ngắt kết nối."""
    paths = _session_temp_files.pop(session_key, None)
    if not paths:
        return
    for p in list(paths):
        _delete_file_quiet(p)


def cleanup_all_temp_files() -> None:
    """Dọn toàn bộ thư mục tạm khi ứng dụng tắt."""
    for key in list(_session_temp_files.keys()):
        cleanup_session_temp_files(key)
    try:
        if TEMP_MEDIA_ROOT.exists():
            shutil.rmtree(TEMP_MEDIA_ROOT, ignore_errors=True)
    except Exception:
        pass


async def _auto_delete_after(path: Path, session_key: str, delay_seconds: int) -> None:
    try:
        await asyncio.sleep(delay_seconds)
    except asyncio.CancelledError:
        return
    paths = _session_temp_files.get(session_key)
    if paths is not None:
        paths.discard(path)
        if not paths:
            _session_temp_files.pop(session_key, None)
    _delete_file_quiet(path)


def _schedule_temp_delete(path: Path, session_key: str) -> None:
    _session_temp_files.setdefault(session_key, set()).add(path)
    task = asyncio.create_task(_auto_delete_after(path, session_key, TEMP_MEDIA_TTL_SECONDS))
    _cleanup_tasks.add(task)
    task.add_done_callback(_cleanup_tasks.discard)


def _guess_mime_and_name(msg: Any) -> tuple[str, str]:
    file_obj = getattr(msg, "file", None)
    mime = getattr(file_obj, "mime_type", None) or ""
    fname = getattr(file_obj, "name", None) or ""
    ext = getattr(file_obj, "ext", None) or ""

    if not mime:
        if getattr(msg, "photo", None):
            mime = "image/jpeg"
            ext = ext or ".jpg"
        elif getattr(msg, "video", None):
            mime = "video/mp4"
            ext = ext or ".mp4"
        elif getattr(msg, "gif", None):
            mime = "video/mp4"
            ext = ext or ".mp4"
        elif getattr(msg, "voice", None):
            mime = "audio/ogg"
            ext = ext or ".ogg"
        elif getattr(msg, "sticker", None):
            mime = "image/webp"
            ext = ext or ".webp"
        elif fname:
            mime = mimetypes.guess_type(fname)[0] or "application/octet-stream"
        else:
            mime = "application/octet-stream"

    if not fname:
        if not ext:
            ext = mimetypes.guess_extension(mime) or ""
        fname = f"tg_msg_{msg.id}{ext}"
    return mime, _safe_filename(fname, f"tg_msg_{msg.id}")


async def _iter_temp_file(path: Path, chunk_size: int = 256 * 1024) -> AsyncIterator[bytes]:
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            yield chunk


async def download_message_media(
    client: TelegramClient,
    chat_id: int,
    msg_id: int,
    session_key: str,
    peer_override: Any | None = None,
) -> tuple[AsyncIterator[bytes], str, str, int | None]:
    """Tải media của 1 tin nhắn.
    - Ưu tiên RAM (<=20MB): không tạo file vật lý.
    - File >20MB: ghi tạm vào /tmp/tg_media_cache/<uuid>, tự xoá sau 10 phút
      hoặc ngay khi WebSocket phiên ngắt kết nối.
    Trả về (async_byte_iterator, mime_type, safe_filename, size_bytes_or_none).
    """
    entity = peer_override if peer_override is not None else await client.get_input_entity(chat_id)
    msg = await client.get_messages(entity, ids=msg_id)
    if msg is None or not getattr(msg, "media", None):
        raise FileNotFoundError("Tin nhắn không chứa đa phương tiện.")

    file_obj = getattr(msg, "file", None)
    size = int(getattr(file_obj, "size", 0) or 0)
    mime, filename = _guess_mime_and_name(msg)

    if size <= MAX_RAM_MEDIA_BYTES:
        data = await client.download_media(msg, file=bytes)
        if not data:
            raise FileNotFoundError("Không thể tải nội dung đa phương tiện.")
        raw = bytes(data)

        async def _ram_iter() -> AsyncIterator[bytes]:
            yield raw

        return _ram_iter(), mime, filename, len(raw)

    session_dir = TEMP_MEDIA_ROOT / re.sub(r"[^a-zA-Z0-9]", "", session_key)[:16]
    session_dir.mkdir(parents=True, exist_ok=True)
    temp_path = session_dir / f"{uuid.uuid4().hex}_{filename}"
    try:
        saved = await client.download_media(msg, file=str(temp_path))
    except Exception:
        _delete_file_quiet(temp_path)
        raise
    if not saved or not temp_path.exists():
        _delete_file_quiet(temp_path)
        raise FileNotFoundError("Không thể tải tệp lớn.")

    _schedule_temp_delete(temp_path, session_key)
    actual_size = temp_path.stat().st_size
    return _iter_temp_file(temp_path), mime, filename, actual_size


def _prune_avatar_cache(now: float) -> None:
    expired = [k for k, (_, exp) in _avatar_cache.items() if exp <= now]
    for k in expired:
        _avatar_cache.pop(k, None)
    if len(_avatar_cache) > AVATAR_CACHE_MAX_ITEMS:
        oldest = sorted(_avatar_cache.items(), key=lambda kv: kv[1][1])
        for k, _ in oldest[: len(_avatar_cache) - AVATAR_CACHE_MAX_ITEMS]:
            _avatar_cache.pop(k, None)


def invalidate_avatar_cache(account_id: int, chat_id: int | None = None) -> None:
    if chat_id is None:
        keys = [k for k in _avatar_cache if k[0] == account_id]
        for k in keys:
            _avatar_cache.pop(k, None)
    else:
        _avatar_cache.pop((account_id, chat_id), None)


async def get_avatar_bytes(
    client: TelegramClient,
    account_id: int,
    chat_id: int,
    ttl_seconds: int = AVATAR_CACHE_TTL_SECONDS,
) -> bytes | None:
    """Tải avatar nhỏ (download_big=False) vào RAM với TTL cache để tránh FloodWait."""
    key = (account_id, chat_id)
    now = time.monotonic()
    cached = _avatar_cache.get(key)
    if cached is not None and cached[1] > now:
        return cached[0]

    entity = await client.get_entity(chat_id)
    try:
        data = await client.download_profile_photo(entity, file=bytes, download_big=False)
    except FloodWaitError:
        raise
    except Exception as exc:
        logger.debug("Không thể tải avatar (%s, %s): %s", account_id, chat_id, exc.__class__.__name__)
        data = None

    raw: bytes | None = data if isinstance(data, (bytes, bytearray)) and len(data) > 0 else None
    if raw is not None:
        raw = bytes(raw)
    _prune_avatar_cache(now)
    # Nếu không có ảnh, cache 404 trong thời gian ngắn hơn (5 phút) phòng người dùng mới đổi ảnh
    cache_ttl = ttl_seconds if raw is not None else min(ttl_seconds, 300)
    _avatar_cache[key] = (raw, now + cache_ttl)
    return raw


_THUMB_CACHE_TTL_SECONDS = 10 * 60
_THUMB_CACHE_MAX_ITEMS = 200
_thumb_cache: dict[tuple[int, int, int], tuple[bytes | None, float]] = {}


def _prune_thumb_cache(now: float) -> None:
    expired = [k for k, (_, exp) in _thumb_cache.items() if exp <= now]
    for k in expired:
        _thumb_cache.pop(k, None)
    if len(_thumb_cache) > _THUMB_CACHE_MAX_ITEMS:
        oldest = sorted(_thumb_cache.items(), key=lambda kv: kv[1][1])
        for k, _ in oldest[: len(_thumb_cache) - _THUMB_CACHE_MAX_ITEMS]:
            _thumb_cache.pop(k, None)


async def get_message_thumb_bytes(
    client: TelegramClient,
    account_id: int,
    chat_id: int,
    msg_id: int,
    peer_override: Any | None = None,
) -> bytes | None:
    """Tải ảnh thu nhỏ (thumb) vào RAM với TTL cache cho lưới Media 3 cột."""
    key = (account_id, chat_id, msg_id)
    now = time.monotonic()
    cached = _thumb_cache.get(key)
    if cached is not None and cached[1] > now:
        return cached[0]

    entity = peer_override if peer_override is not None else await client.get_input_entity(chat_id)
    msg = await client.get_messages(entity, ids=msg_id)
    if msg is None or not getattr(msg, "media", None):
        return None
    raw: bytes | None = None
    try:
        # Ưu tiên thumb nhỏ nhất đủ nét cho ô vuông 120px, tránh tốn RAM
        data = await client.download_media(msg, file=bytes, thumb=1)
        if not data:
            data = await client.download_media(msg, file=bytes, thumb=0)
        if isinstance(data, (bytes, bytearray)) and 0 < len(data) <= 512 * 1024:
            raw = bytes(data)
    except FloodWaitError:
        raise
    except Exception as exc:
        logger.debug("Không tải được thumb (%s, %s, %s): %s", account_id, chat_id, msg_id, exc.__class__.__name__)
        raw = None

    _prune_thumb_cache(now)
    _thumb_cache[key] = (raw, now + (_THUMB_CACHE_TTL_SECONDS if raw is not None else 180))
    return raw


async def send_media_bytes(
    client: TelegramClient,
    chat_id: int,
    data: bytes,
    filename: str,
    caption: str = "",
    kind: str = "file",
    reply_to: int | None = None,
) -> dict[str, Any]:
    """Gửi ảnh/video/file/voice/sticker/GIF trực tiếp từ bộ nhớ (không lưu ổ đĩa)."""
    if not data:
        raise ValueError("Tệp tải lên đang trống.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("Tệp vượt quá giới hạn 15 MB.")

    buf = io.BytesIO(data)
    buf.name = filename or "upload.bin"
    entity = await client.get_input_entity(chat_id)

    kwargs: dict[str, Any] = {
        "caption": caption.strip() if kind not in {"sticker", "voice"} else "",
        "reply_to": reply_to,
    }
    if kind == "file":
        kwargs["force_document"] = True
    elif kind == "voice":
        kwargs["voice_note"] = True
    elif kind == "video":
        kwargs["supports_streaming"] = True

    msg = await client.send_file(entity, buf, **kwargs)
    return {"id": int(msg.id), "chat_id": chat_id, "kind": kind}


async def send_poll(
    client: TelegramClient,
    chat_id: int,
    question: str,
    options: list[str],
    multiple_choice: bool = False,
) -> dict[str, Any]:
    q = question.strip()
    clean_opts = [o.strip() for o in options if o.strip()]
    if not q:
        raise ValueError("Câu hỏi bình chọn không được để trống.")
    if len(clean_opts) < 2 or len(clean_opts) > 10:
        raise ValueError("Bình chọn cần từ 2 đến 10 lựa chọn.")

    answers = [
        types.PollAnswer(
            text=types.TextWithEntities(text=opt, entities=[]),
            option=bytes([idx]),
        )
        for idx, opt in enumerate(clean_opts)
    ]
    poll = types.Poll(
        id=secrets.randbits(63),
        question=types.TextWithEntities(text=q, entities=[]),
        answers=answers,
        multiple_choice=multiple_choice,
    )
    entity = await client.get_input_entity(chat_id)
    res = await client(
        functions.messages.SendMediaRequest(
            peer=entity,
            media=types.InputMediaPoll(poll=poll),
            message="",
            random_id=secrets.randbits(63),
        )
    )
    return {"status": "sent", "updates": bool(res)}


async def send_location(
    client: TelegramClient,
    chat_id: int,
    latitude: float,
    longitude: float,
) -> dict[str, Any]:
    if not (-90.0 <= latitude <= 90.0) or not (-180.0 <= longitude <= 180.0):
        raise ValueError("Toạ độ vị trí không hợp lệ.")
    entity = await client.get_input_entity(chat_id)
    res = await client(
        functions.messages.SendMediaRequest(
            peer=entity,
            media=types.InputMediaGeoPoint(
                geo_point=types.InputGeoPoint(lat=latitude, long=longitude)
            ),
            message="",
            random_id=secrets.randbits(63),
        )
    )
    return {"status": "sent", "updates": bool(res)}
