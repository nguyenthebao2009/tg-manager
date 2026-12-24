from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from telethon import TelegramClient, functions, types
from telethon.errors import FloodWaitError

logger = logging.getLogger(__name__)


def _serialize_message(msg: Any) -> dict[str, Any]:
    reactions_out: list[dict[str, Any]] = []
    if getattr(msg, "reactions", None) and getattr(msg.reactions, "results", None):
        for r in msg.reactions.results:
            emoticon = getattr(r.reaction, "emoticon", None)
            if emoticon:
                reactions_out.append({"emoji": emoticon, "count": int(r.count)})

    reply_to_id = None
    if getattr(msg, "reply_to", None):
        reply_to_id = getattr(msg.reply_to, "reply_to_msg_id", None)

    media_label = ""
    if getattr(msg, "photo", None):
        media_label = "[Ảnh]"
    elif getattr(msg, "video", None):
        media_label = "[Video]"
    elif getattr(msg, "voice", None):
        media_label = "[Tin nhắn thoại]"
    elif getattr(msg, "sticker", None):
        media_label = "[Sticker]"
    elif getattr(msg, "gif", None):
        media_label = "[GIF]"
    elif getattr(msg, "poll", None):
        media_label = "[Bình chọn]"
    elif getattr(msg, "geo", None):
        media_label = "[Vị trí]"
    elif getattr(msg, "document", None):
        media_label = "[Tệp]"

    sender_name = ""
    sender = getattr(msg, "sender", None)
    if sender is not None:
        first = getattr(sender, "first_name", "") or ""
        last = getattr(sender, "last_name", "") or ""
        title = getattr(sender, "title", "") or ""
        sender_name = (f"{first} {last}".strip() or title).strip()

    return {
        "id": int(msg.id),
        "chat_id": int(msg.chat_id) if msg.chat_id is not None else 0,
        "text": msg.message or "",
        "media_label": media_label,
        "out": bool(msg.out),
        "sender_name": sender_name,
        "date": msg.date.isoformat() if msg.date else None,
        "pinned": bool(getattr(msg, "pinned", False)),
        "reply_to_id": reply_to_id,
        "reactions": reactions_out,
    }


def _is_muted(dialog: Any) -> bool:
    notify = getattr(dialog.dialog, "notify_settings", None)
    if not notify:
        return False
    mute_until = getattr(notify, "mute_until", None)
    if not mute_until:
        return False
    if isinstance(mute_until, datetime):
        return mute_until > datetime.now(timezone.utc)
    if isinstance(mute_until, int):
        return mute_until > int(datetime.now(timezone.utc).timestamp())
    return False


async def list_dialogs(
    client: TelegramClient,
    archived: bool = False,
    search: str = "",
    limit: int = 40,
) -> list[dict[str, Any]]:
    needle = search.strip().lower()
    items: list[dict[str, Any]] = []
    async for d in client.iter_dialogs(limit=limit, archived=archived):
        title = (d.name or "").strip() or "Không tên"
        if needle and needle not in title.lower():
            continue
        last_msg = d.message
        last_text = ""
        last_date = None
        if last_msg is not None:
            last_text = (last_msg.message or "").strip()
            if not last_text and last_msg.media:
                last_text = "[Đa phương tiện]"
            if last_msg.date:
                last_date = last_msg.date.isoformat()

        chat_type = "user"
        if d.is_channel:
            chat_type = "channel"
        elif d.is_group:
            chat_type = "group"

        items.append(
            {
                "id": int(d.id),
                "title": title,
                "type": chat_type,
                "unread_count": int(d.unread_count or 0),
                "pinned": bool(getattr(d, "pinned", False)),
                "archived": bool(d.archived),
                "muted": _is_muted(d),
                "last_message": last_text[:120],
                "last_date": last_date,
            }
        )
    return items


async def list_folders(client: TelegramClient) -> list[dict[str, Any]]:
    """Lấy danh sách thư mục chat (Dialog Filters)."""
    try:
        res = await client(functions.messages.GetDialogFiltersRequest())
    except FloodWaitError as exc:
        raise RuntimeError(f"Telegram yêu cầu chờ {exc.seconds} giây.") from exc
    filters = getattr(res, "filters", res) if res is not None else []
    out: list[dict[str, Any]] = []
    for f in filters:
        fid = getattr(f, "id", None)
        title = getattr(f, "title", None)
        if fid is not None and title:
            title_text = getattr(title, "text", str(title))
            out.append({"id": int(fid), "title": str(title_text)})
    return out


async def set_dialog_archive(
    client: TelegramClient, chat_id: int, archived: bool
) -> None:
    entity = await client.get_input_entity(chat_id)
    await client.edit_folder(entity, folder=1 if archived else 0)


async def set_dialog_mute(
    client: TelegramClient, chat_id: int, muted: bool
) -> None:
    peer = await client.get_input_entity(chat_id)
    mute_until = (
        datetime.now(timezone.utc) + timedelta(days=3650)
        if muted
        else datetime.fromtimestamp(0, tz=timezone.utc)
    )
    await client(
        functions.account.UpdateNotifySettingsRequest(
            peer=types.InputNotifyPeer(peer=peer),
            settings=types.InputPeerNotifySettings(mute_until=mute_until),
        )
    )


async def get_messages(
    client: TelegramClient,
    chat_id: int,
    limit: int = 35,
    offset_id: int = 0,
    search: str = "",
) -> list[dict[str, Any]]:
    entity = await client.get_input_entity(chat_id)
    kwargs: dict[str, Any] = {"limit": max(1, min(limit, 80))}
    if offset_id > 0:
        kwargs["offset_id"] = offset_id
    if search.strip():
        kwargs["search"] = search.strip()
    msgs = await client.get_messages(entity, **kwargs)
    serialized = [_serialize_message(m) for m in msgs if m is not None]
    serialized.reverse()
    return serialized


async def send_message(
    client: TelegramClient,
    chat_id: int,
    text: str,
    reply_to: int | None = None,
    schedule_iso: str | None = None,
) -> dict[str, Any]:
    body = text.strip()
    if not body:
        raise ValueError("Nội dung tin nhắn không được để trống.")
    schedule_dt = None
    if schedule_iso:
        schedule_dt = datetime.fromisoformat(schedule_iso.replace("Z", "+00:00"))
        if schedule_dt.tzinfo is None:
            schedule_dt = schedule_dt.replace(tzinfo=timezone.utc)
    entity = await client.get_input_entity(chat_id)
    msg = await client.send_message(
        entity,
        body,
        reply_to=reply_to,
        schedule=schedule_dt,
    )
    return _serialize_message(msg)


async def edit_message(
    client: TelegramClient, chat_id: int, message_id: int, text: str
) -> dict[str, Any]:
    body = text.strip()
    if not body:
        raise ValueError("Nội dung sửa không được để trống.")
    entity = await client.get_input_entity(chat_id)
    msg = await client.edit_message(entity, message_id, body)
    return _serialize_message(msg)


async def delete_message(
    client: TelegramClient, chat_id: int, message_id: int
) -> None:
    entity = await client.get_input_entity(chat_id)
    await client.delete_messages(entity, [message_id], revoke=True)


async def forward_message(
    client: TelegramClient, from_chat_id: int, to_chat_id: int, message_id: int
) -> None:
    from_entity = await client.get_input_entity(from_chat_id)
    to_entity = await client.get_input_entity(to_chat_id)
    await client.forward_messages(to_entity, message_id, from_entity)


async def pin_message(
    client: TelegramClient, chat_id: int, message_id: int, unpin: bool = False
) -> None:
    entity = await client.get_input_entity(chat_id)
    if unpin:
        await client.unpin_message(entity, message_id)
    else:
        await client.pin_message(entity, message_id, notify=False)


async def send_reaction(
    client: TelegramClient, chat_id: int, message_id: int, emoji: str
) -> None:
    peer = await client.get_input_entity(chat_id)
    reaction = [types.ReactionEmoji(emoticon=emoji)] if emoji else []
    await client(
        functions.messages.SendReactionRequest(
            peer=peer,
            msg_id=message_id,
            reaction=reaction,
        )
    )


async def save_draft(
    client: TelegramClient, chat_id: int, text: str
) -> None:
    peer = await client.get_input_entity(chat_id)
    await client(
        functions.messages.SaveDraftRequest(
            peer=peer,
            message=text,
        )
    )


async def mark_read(
    client: TelegramClient, chat_id: int, max_id: int | None = None
) -> None:
    entity = await client.get_input_entity(chat_id)
    if max_id:
        await client.send_read_acknowledge(entity, max_id=max_id)
    else:
        await client.send_read_acknowledge(entity)
