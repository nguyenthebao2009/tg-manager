from __future__ import annotations

import io
import logging
import secrets
import time
from typing import Any

from telethon import TelegramClient, functions, types
from telethon.errors import FloodWaitError

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB để an toàn RAM trên Render
AVATAR_CACHE_TTL_SECONDS = 12 * 60  # 12 phút
AVATAR_CACHE_MAX_ITEMS = 300

# (account_id, chat_id) -> (jpeg_bytes | None, expires_at_monotonic)
_avatar_cache: dict[tuple[int, int], tuple[bytes | None, float]] = {}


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
