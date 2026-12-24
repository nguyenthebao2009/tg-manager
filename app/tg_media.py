from __future__ import annotations

import io
import secrets
from typing import Any

from telethon import TelegramClient, functions, types

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB để an toàn RAM trên Render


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
