from __future__ import annotations

import base64
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from telethon import TelegramClient, functions, types, utils
from telethon.errors import FloodWaitError

logger = logging.getLogger(__name__)

# Bounded cache: (id(client), signed_peer_id) -> InputPeer (hỗ trợ mở hội thoại từ kết quả tìm kiếm toàn cầu)
_peer_cache: dict[tuple[int, int], Any] = {}
_PEER_CACHE_MAX = 800


def _remember_peer(client: TelegramClient, entity: Any) -> int | None:
    try:
        pid = int(utils.get_peer_id(entity))
        inp = utils.get_input_peer(entity)
    except Exception:
        return None
    if len(_peer_cache) >= _PEER_CACHE_MAX:
        _peer_cache.clear()
    _peer_cache[(id(client), pid)] = inp
    return pid


async def _resolve_peer(client: TelegramClient, chat_id: int) -> Any:
    cached = _peer_cache.get((id(client), int(chat_id)))
    if cached is not None:
        return cached
    return await client.get_input_entity(chat_id)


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
    sender_id = getattr(msg, "sender_id", None)
    sender = getattr(msg, "sender", None)
    if sender is not None:
        first = getattr(sender, "first_name", "") or ""
        last = getattr(sender, "last_name", "") or ""
        title = getattr(sender, "title", "") or ""
        sender_name = (f"{first} {last}".strip() or title).strip()
        if sender_id is None:
            sender_id = getattr(sender, "id", None)

    keyboard: list[list[str]] = []
    keyboard_remove = False
    inline_keyboard: list[list[dict[str, str]]] = []
    markup = getattr(msg, "reply_markup", None)
    # Trong Telethon/MTProto, constructor xoá ReplyKeyboardMarkup là ReplyKeyboardHide
    # (không phải ReplyKeyboardRemove của Bot API).
    if isinstance(markup, types.ReplyKeyboardHide):
        keyboard_remove = True
    elif isinstance(markup, types.ReplyKeyboardMarkup):
        for row in markup.rows:
            row_labels: list[str] = []
            for btn in row.buttons:
                label = getattr(btn, "text", "")
                if label:
                    row_labels.append(label)
            if row_labels:
                keyboard.append(row_labels)
    elif isinstance(markup, types.ReplyInlineMarkup):
        for row in markup.rows:
            row_btns: list[dict[str, str]] = []
            for btn in row.buttons:
                label = str(getattr(btn, "text", "") or "")
                if not label:
                    continue
                if isinstance(btn, types.KeyboardButtonUrl):
                    row_btns.append({
                        "text": label,
                        "type": "url",
                        "url": str(getattr(btn, "url", "") or ""),
                    })
                elif isinstance(btn, types.KeyboardButtonCallback):
                    raw_data = getattr(btn, "data", b"") or b""
                    if isinstance(raw_data, str):
                        raw_data = raw_data.encode("utf-8")
                    row_btns.append({
                        "text": label,
                        "type": "callback",
                        "data": base64.b64encode(bytes(raw_data)).decode("ascii"),
                    })
                elif isinstance(btn, types.KeyboardButtonSwitchInline):
                    row_btns.append({
                        "text": label,
                        "type": "switch_inline",
                    })
            if row_btns:
                inline_keyboard.append(row_btns)

    file_name = ""
    if getattr(msg, "document", None):
        for attr in getattr(msg.document, "attributes", []) or []:
            fname = getattr(attr, "file_name", None)
            if fname:
                file_name = fname
                break

    file_obj = getattr(msg, "file", None)
    media_mime = getattr(file_obj, "mime_type", None) or ""
    media_size = int(getattr(file_obj, "size", 0) or 0) if file_obj is not None else 0

    edited = bool(getattr(msg, "edit_date", None))
    forwarded_from = ""
    fwd = getattr(msg, "fwd_from", None)
    if fwd is not None:
        try:
            fwd_name = getattr(fwd, "from_name", None)
            if fwd_name:
                forwarded_from = str(fwd_name).strip()
            if not forwarded_from:
                fwd_obj = getattr(msg, "forward", None)
                if fwd_obj is not None:
                    f_chat = getattr(fwd_obj, "chat", None)
                    f_sender = getattr(fwd_obj, "sender", None)
                    if f_chat is not None:
                        forwarded_from = str(getattr(f_chat, "title", "") or "").strip()
                    elif f_sender is not None:
                        ff = getattr(f_sender, "first_name", "") or ""
                        fl = getattr(f_sender, "last_name", "") or ""
                        ft = getattr(f_sender, "title", "") or ""
                        forwarded_from = (f"{ff} {fl}".strip() or ft).strip()
        except Exception:
            forwarded_from = ""
        if not forwarded_from:
            forwarded_from = "nguồn ẩn"

    poll_out = _serialize_poll(msg)

    return {
        "id": int(msg.id),
        "chat_id": int(msg.chat_id) if msg.chat_id is not None else 0,
        "text": msg.message or "",
        "media_label": media_label,
        "file_name": file_name,
        "media_mime": media_mime,
        "media_size": media_size,
        "out": bool(msg.out),
        "sender_id": int(sender_id) if isinstance(sender_id, int) else None,
        "sender_name": sender_name,
        "date": msg.date.isoformat() if msg.date else None,
        "edited": edited,
        "forwarded_from": forwarded_from,
        "pinned": bool(getattr(msg, "pinned", False)),
        "reply_to_id": reply_to_id,
        "reactions": reactions_out,
        "keyboard": keyboard,
        "keyboard_remove": keyboard_remove,
        "inline_keyboard": inline_keyboard,
        "poll": poll_out,
    }


def _text_of(val: Any) -> str:
    if val is None:
        return ""
    return str(getattr(val, "text", val) or "")


def _serialize_poll(msg: Any) -> dict[str, Any] | None:
    media = getattr(msg, "media", None)
    if not isinstance(media, types.MessageMediaPoll):
        return None
    poll = getattr(media, "poll", None)
    if poll is None:
        return None
    results = getattr(media, "results", None)
    total_voters = int(getattr(results, "total_voters", 0) or 0) if results is not None else 0
    voter_map: dict[bytes, Any] = {}
    for rv in (getattr(results, "results", None) or []):
        opt_bytes = bytes(getattr(rv, "option", b"") or b"")
        voter_map[opt_bytes] = rv
    has_voted = any(bool(getattr(rv, "chosen", False)) for rv in voter_map.values())
    closed = bool(getattr(poll, "closed", False))
    show_results = has_voted or closed
    options_out: list[dict[str, Any]] = []
    for ans in getattr(poll, "answers", None) or []:
        opt_bytes = bytes(getattr(ans, "option", b"") or b"")
        rv = voter_map.get(opt_bytes)
        voters = int(getattr(rv, "voters", 0) or 0) if rv is not None else 0
        percent = int(round((voters * 100.0) / total_voters)) if total_voters > 0 else 0
        options_out.append({
            "text": _text_of(getattr(ans, "text", "")),
            "option_b64": base64.b64encode(opt_bytes).decode("ascii"),
            "voters": voters,
            "percent": percent,
            "chosen": bool(getattr(rv, "chosen", False)) if rv is not None else False,
            "correct": bool(getattr(rv, "correct", False)) if rv is not None else False,
        })
    return {
        "id": int(getattr(poll, "id", 0) or 0),
        "question": _text_of(getattr(poll, "question", "")),
        "closed": closed,
        "public_voters": bool(getattr(poll, "public_voters", False)),
        "multiple_choice": bool(getattr(poll, "multiple_choice", False)),
        "quiz": bool(getattr(poll, "quiz", False)),
        "total_voters": total_voters,
        "has_voted": has_voted,
        "show_results": show_results,
        "solution": str(getattr(results, "solution", "") or "") if results is not None else "",
        "options": options_out,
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

        ent = getattr(d, "entity", None)
        username = getattr(ent, "username", "") or ""
        members = getattr(ent, "participants_count", None)
        is_bot = bool(getattr(ent, "bot", False))
        is_contact = bool(getattr(ent, "contact", False))

        items.append(
            {
                "id": int(d.id),
                "title": title,
                "type": chat_type,
                "username": username,
                "members_count": int(members) if isinstance(members, int) else None,
                "is_bot": is_bot,
                "is_contact": is_contact,
                "unread_count": int(d.unread_count or 0),
                "pinned": bool(getattr(d, "pinned", False)),
                "archived": bool(d.archived),
                "muted": _is_muted(d),
                "last_message": last_text[:120],
                "last_date": last_date,
            }
        )
    return items


def _peer_id_list(peers: Any) -> list[int]:
    out: list[int] = []
    for p in peers or []:
        try:
            out.append(int(utils.get_peer_id(p)))
        except Exception:
            continue
    return out


async def list_folders(client: TelegramClient) -> list[dict[str, Any]]:
    """Lấy danh sách thư mục chat (Dialog Filters) kèm đầy đủ quy tắc lọc."""
    try:
        res = await client(functions.messages.GetDialogFiltersRequest())
    except FloodWaitError:
        raise
    filters = getattr(res, "filters", res) if res is not None else []
    out: list[dict[str, Any]] = []
    for f in filters:
        if not isinstance(f, types.DialogFilter):
            continue
        fid = getattr(f, "id", None)
        title = getattr(f, "title", None)
        if fid is None or not title:
            continue
        out.append({
            "id": int(fid),
            "title": _text_of(title),
            "emoticon": str(getattr(f, "emoticon", "") or ""),
            "contacts": bool(getattr(f, "contacts", False)),
            "non_contacts": bool(getattr(f, "non_contacts", False)),
            "groups": bool(getattr(f, "groups", False)),
            "broadcasts": bool(getattr(f, "broadcasts", False)),
            "bots": bool(getattr(f, "bots", False)),
            "exclude_muted": bool(getattr(f, "exclude_muted", False)),
            "exclude_read": bool(getattr(f, "exclude_read", False)),
            "exclude_archived": bool(getattr(f, "exclude_archived", False)),
            "pinned_peer_ids": _peer_id_list(getattr(f, "pinned_peers", [])),
            "include_peer_ids": _peer_id_list(getattr(f, "include_peers", [])),
            "exclude_peer_ids": _peer_id_list(getattr(f, "exclude_peers", [])),
        })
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
    around_id: int = 0,
) -> list[dict[str, Any]]:
    entity = await _resolve_peer(client, chat_id)
    safe_limit = max(1, min(limit, 80))
    kwargs: dict[str, Any] = {"limit": safe_limit}
    if around_id > 0:
        kwargs["offset_id"] = around_id
        kwargs["add_offset"] = -(safe_limit // 2)
    elif offset_id > 0:
        kwargs["offset_id"] = offset_id
    if search.strip():
        kwargs["search"] = search.strip()
    msgs = await client.get_messages(entity, **kwargs)
    serialized = [_serialize_message(m) for m in msgs if m is not None]
    if len(_msg_sender_cache) >= _MSG_SENDER_CACHE_MAX:
        _msg_sender_cache.clear()
    cid_int = int(chat_id)
    client_key = id(client)
    for item in serialized:
        if isinstance(item.get("sender_id"), int):
            _msg_sender_cache[(client_key, cid_int, int(item["id"]))] = item["sender_id"]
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
    entity = await _resolve_peer(client, chat_id)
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


async def clear_history(
    client: TelegramClient, chat_id: int, revoke: bool = True
) -> None:
    """Xóa lịch sử trò chuyện (menu overflow 'Xóa lịch sử' trong Telegram)."""
    entity = await client.get_input_entity(chat_id)
    await client(
        functions.messages.DeleteHistoryRequest(
            peer=entity,
            max_id=0,
            revoke=revoke,
        )
    )


async def leave_chat(client: TelegramClient, chat_id: int) -> dict[str, Any]:
    """Rời nhóm/kênh, hoặc xoá cuộc trò chuyện riêng nếu là chat 1-1."""
    entity = await client.get_entity(chat_id)
    if isinstance(entity, (types.Channel,)):
        await client(functions.channels.LeaveChannelRequest(channel=entity))
        return {"status": "left_channel"}
    if isinstance(entity, types.Chat):
        me = await client.get_me()
        await client(
            functions.messages.DeleteChatUserRequest(chat_id=entity.id, user_id=me.id)
        )
        return {"status": "left_group"}
    # Chat riêng (user) hoặc bot: không có khái niệm "rời", chỉ xoá lịch sử.
    await clear_history(client, chat_id, revoke=False)
    return {"status": "history_deleted"}


async def report_peer(
    client: TelegramClient,
    chat_id: int,
    reason: str = "spam",
    message_ids: list[int] | None = None,
) -> dict[str, Any]:
    """Báo cáo hội thoại (spam/bạo lực/khiêu dâm/khác)."""
    reasons = {
        "spam": types.InputReportReasonSpam(),
        "violence": types.InputReportReasonViolence(),
        "porn": types.InputReportReasonPornography(),
        "child_abuse": types.InputReportReasonChildAbuse(),
        "other": types.InputReportReasonOther(),
    }
    entity = await client.get_input_entity(chat_id)
    reason_obj = reasons.get(reason, types.InputReportReasonSpam())
    try:
        if message_ids:
            await client(
                functions.messages.ReportRequest(
                    peer=entity,
                    id=message_ids,
                    reason=reason_obj,
                    message="",
                )
            )
        else:
            await client(
                functions.account.ReportPeerRequest(peer=entity, reason=reason_obj, message="")
            )
    except Exception as exc:
        logger.warning("Báo cáo hội thoại thất bại: %s", exc.__class__.__name__)
        raise RuntimeError("Không thể gửi báo cáo lúc này.") from exc
    return {"status": "reported"}


async def get_bot_commands(client: TelegramClient, chat_id: int) -> list[dict[str, str]]:
    """Lấy danh sách lệnh (/start, /help...) do BotFather khai báo cho bot này,
    dùng cho ô gợi ý tự động khi gõ '/' trong khung soạn tin (giống Telegram thật)."""
    entity = await client.get_entity(chat_id)
    if not getattr(entity, "bot", False):
        return []
    full = await client(functions.users.GetFullUserRequest(id=entity))
    bot_info = getattr(getattr(full, "full_user", None), "bot_info", None)
    commands = getattr(bot_info, "commands", None) or []
    return [{"command": c.command, "description": c.description} for c in commands]


async def get_bot_menu_button(client: TelegramClient, chat_id: int) -> dict[str, str]:
    """Lấy cấu hình nút menu thật của bot từ GetFullUserRequest -> bot_info.menu_button.
    Lưu ý: bots.getBotMenuButton chỉ dành cho tài khoản bot (trả USER_BOT_REQUIRED với user),
    nên user account phải đọc trường menu_button trong BotInfo.
    Với BotMenuButton (web_app), frontend mở URL trong tab mới thay vì nhúng WebView SDK."""
    entity = await client.get_entity(chat_id)
    if not getattr(entity, "bot", False):
        return {"type": "default", "text": "", "url": ""}
    try:
        full = await client(functions.users.GetFullUserRequest(id=entity))
    except FloodWaitError:
        raise
    except Exception as exc:
        logger.debug("Không lấy được BotInfo cho %s: %s", chat_id, exc.__class__.__name__)
        return {"type": "default", "text": "", "url": ""}
    bot_info = getattr(getattr(full, "full_user", None), "bot_info", None)
    res = getattr(bot_info, "menu_button", None)
    if isinstance(res, types.BotMenuButton):
        return {
            "type": "web_app",
            "text": str(getattr(res, "text", "") or ""),
            "url": str(getattr(res, "url", "") or ""),
        }
    if isinstance(res, types.BotMenuButtonCommands):
        return {"type": "commands", "text": "Menu", "url": ""}
    return {"type": "default", "text": "", "url": ""}


# Bounded cache: (id(client), chat_id, msg_id) -> sender_id để tránh gọi get_messages lặp lại
# khi load nhiều avatar người gửi trong cùng một nhóm.
_msg_sender_cache: dict[tuple[int, int, int], int] = {}
_MSG_SENDER_CACHE_MAX = 1500


async def get_message_sender_id(
    client: TelegramClient, chat_id: int, msg_id: int
) -> int | None:
    key = (id(client), int(chat_id), int(msg_id))
    cached = _msg_sender_cache.get(key)
    if cached is not None:
        return cached
    entity = await client.get_input_entity(chat_id)
    msg = await client.get_messages(entity, ids=msg_id)
    if msg is None:
        return None
    sender_id = getattr(msg, "sender_id", None)
    if not isinstance(sender_id, int):
        sender = getattr(msg, "sender", None)
        sid = getattr(sender, "id", None)
        sender_id = int(sid) if isinstance(sid, int) else None
    if isinstance(sender_id, int):
        if len(_msg_sender_cache) >= _MSG_SENDER_CACHE_MAX:
            _msg_sender_cache.clear()
        _msg_sender_cache[key] = sender_id
    return sender_id


async def get_message_sender_info(
    client: TelegramClient, chat_id: int, msg_id: int
) -> dict[str, Any]:
    sender_id = await get_message_sender_id(client, chat_id, msg_id)
    if sender_id is None:
        raise FileNotFoundError("Không xác định được người gửi của tin nhắn này.")
    ent = await client.get_entity(sender_id)
    first = getattr(ent, "first_name", "") or ""
    last = getattr(ent, "last_name", "") or ""
    title = getattr(ent, "title", "") or ""
    name = (f"{first} {last}".strip() or title).strip() or "Không tên"
    username = getattr(ent, "username", "") or ""
    return {
        "id": int(getattr(ent, "id", sender_id)),
        "name": name,
        "username": username,
        "is_bot": bool(getattr(ent, "bot", False)),
        "is_channel": bool(isinstance(ent, types.Channel)),
    }


async def click_inline_callback(
    client: TelegramClient, chat_id: int, msg_id: int, data_b64: str
) -> dict[str, Any]:
    try:
        raw_data = base64.b64decode(data_b64, validate=True)
    except Exception as exc:
        raise ValueError("Dữ liệu nút callback không hợp lệ.") from exc
    entity = await client.get_input_entity(chat_id)
    res = await client(
        functions.messages.GetBotCallbackAnswerRequest(
            peer=entity,
            msg_id=msg_id,
            data=raw_data,
        )
    )
    return {"message": str(getattr(res, "message", "") or "")}


def get_cached_peer(client: TelegramClient, chat_id: int) -> Any | None:
    return _peer_cache.get((id(client), int(chat_id)))


def _entity_summary(client: TelegramClient, ent: Any) -> dict[str, Any] | None:
    pid = _remember_peer(client, ent)
    if pid is None:
        return None
    if isinstance(ent, types.Channel):
        chat_type = "channel" if not getattr(ent, "megagroup", False) else "group"
        title = (getattr(ent, "title", "") or "").strip() or "Không tên"
        members = getattr(ent, "participants_count", None)
        return {
            "id": pid,
            "title": title,
            "type": chat_type,
            "username": getattr(ent, "username", "") or "",
            "members_count": int(members) if isinstance(members, int) else None,
            "is_bot": False,
            "verified": bool(getattr(ent, "verified", False)),
            "bot_has_main_app": False,
            "archived": False,
            "muted": False,
        }
    if isinstance(ent, types.Chat):
        title = (getattr(ent, "title", "") or "").strip() or "Không tên"
        members = getattr(ent, "participants_count", None)
        return {
            "id": pid,
            "title": title,
            "type": "group",
            "username": "",
            "members_count": int(members) if isinstance(members, int) else None,
            "is_bot": False,
            "verified": False,
            "bot_has_main_app": False,
            "archived": False,
            "muted": False,
        }
    if isinstance(ent, types.User):
        first = getattr(ent, "first_name", "") or ""
        last = getattr(ent, "last_name", "") or ""
        uname = getattr(ent, "username", "") or ""
        title = (f"{first} {last}".strip() or uname or "Không tên").strip()
        return {
            "id": pid,
            "title": title,
            "type": "user",
            "username": uname,
            "members_count": None,
            "is_bot": bool(getattr(ent, "bot", False)),
            "verified": bool(getattr(ent, "verified", False)),
            "bot_has_main_app": bool(getattr(ent, "bot_has_main_app", False)),
            "archived": False,
            "muted": False,
        }
    return None


async def search_global_peers(
    client: TelegramClient, query: str, limit: int = 20
) -> list[dict[str, Any]]:
    """Tầng 2: Tìm người dùng/kênh/nhóm công khai toàn cầu qua contacts.SearchRequest."""
    q = query.strip().lstrip("@")
    if len(q) < 2:
        return []
    safe_limit = max(1, min(limit, 30))
    res = await client(functions.contacts.SearchRequest(q=q, limit=safe_limit))
    entities: dict[int, Any] = {}
    for u in getattr(res, "users", []) or []:
        if not getattr(u, "deleted", False):
            entities[int(utils.get_peer_id(u))] = u
    for c in getattr(res, "chats", []) or []:
        entities[int(utils.get_peer_id(c))] = c

    seen: set[int] = set()
    out: list[dict[str, Any]] = []
    # Ưu tiên kết quả khớp toàn cục trong res.results rồi tới my_results
    for group_attr in ("results", "my_results"):
        for peer in getattr(res, group_attr, []) or []:
            try:
                pid = int(utils.get_peer_id(peer))
            except Exception:
                continue
            if pid in seen:
                continue
            ent = entities.get(pid)
            if ent is None:
                continue
            summary = _entity_summary(client, ent)
            if summary:
                seen.add(pid)
                out.append(summary)
    return out


def _serialize_search_messages_result(
    client: TelegramClient, res: Any
) -> list[dict[str, Any]]:
    peer_map: dict[int, dict[str, Any]] = {}
    for u in getattr(res, "users", []) or []:
        s = _entity_summary(client, u)
        if s:
            peer_map[s["id"]] = s
    for c in getattr(res, "chats", []) or []:
        s = _entity_summary(client, c)
        if s:
            peer_map[s["id"]] = s

    out: list[dict[str, Any]] = []
    for m in getattr(res, "messages", []) or []:
        if m is None or not isinstance(m, types.Message):
            continue
        try:
            chat_id = int(utils.get_peer_id(m.peer_id))
        except Exception:
            continue
        chat_info = peer_map.get(chat_id, {"id": chat_id, "title": "Hội thoại", "type": "user", "username": ""})
        media_label = ""
        media_kind = ""
        file_name = ""
        media_size = 0
        media_mime = ""
        media = getattr(m, "media", None)
        if isinstance(media, types.MessageMediaPhoto):
            media_label = "[Ảnh]"
            media_kind = "photo"
        elif isinstance(media, types.MessageMediaDocument) and getattr(media, "document", None):
            doc = media.document
            media_mime = str(getattr(doc, "mime_type", "") or "")
            media_size = int(getattr(doc, "size", 0) or 0)
            attrs = getattr(doc, "attributes", []) or []
            is_video = any(isinstance(a, types.DocumentAttributeVideo) for a in attrs)
            is_gif = any(isinstance(a, types.DocumentAttributeAnimated) for a in attrs)
            is_sticker = any(isinstance(a, types.DocumentAttributeSticker) for a in attrs)
            is_voice = any(isinstance(a, types.DocumentAttributeAudio) and getattr(a, "voice", False) for a in attrs)
            for a in attrs:
                fn = getattr(a, "file_name", None)
                if fn:
                    file_name = str(fn)
                    break
            if is_gif:
                media_label = "[GIF]"
                media_kind = "gif"
            elif is_video:
                media_label = "[Video]"
                media_kind = "video"
            elif is_sticker:
                media_label = "[Sticker]"
                media_kind = "sticker"
            elif is_voice:
                media_label = "[Tin nhắn thoại]"
                media_kind = "voice"
            else:
                media_label = "[Tệp]"
                media_kind = "file"

        sender_name = ""
        if getattr(m, "from_id", None) is not None:
            try:
                spid = int(utils.get_peer_id(m.from_id))
                sender_name = peer_map.get(spid, {}).get("title", "")
            except Exception:
                sender_name = ""

        out.append({
            "id": int(m.id),
            "chat_id": chat_id,
            "chat_title": chat_info.get("title", "Hội thoại"),
            "chat_type": chat_info.get("type", "user"),
            "chat_username": chat_info.get("username", ""),
            "sender_name": sender_name,
            "text": m.message or "",
            "date": m.date.isoformat() if m.date else None,
            "media_label": media_label,
            "media_kind": media_kind,
            "media_mime": media_mime,
            "media_size": media_size,
            "file_name": file_name,
            "out": bool(getattr(m, "out", False)),
        })
    return out


async def search_global_messages(
    client: TelegramClient,
    query: str,
    limit: int = 25,
    broadcasts_only: bool = False,
    media_only: bool = False,
) -> list[dict[str, Any]]:
    """Tầng 3: Tìm nội dung tin nhắn hoặc ảnh/video xuyên suốt nhiều hội thoại qua SearchGlobalRequest."""
    q = query.strip()
    if not media_only and not q:
        return []
    safe_limit = max(1, min(limit, 45))
    msg_filter: Any = types.InputMessagesFilterPhotoVideo() if media_only else types.InputMessagesFilterEmpty()
    res = await client(
        functions.messages.SearchGlobalRequest(
            q=q,
            filter=msg_filter,
            min_date=None,
            max_date=None,
            offset_rate=0,
            offset_peer=types.InputPeerEmpty(),
            offset_id=0,
            limit=safe_limit,
            broadcasts_only=True if broadcasts_only else None,
        )
    )
    return _serialize_search_messages_result(client, res)


async def search_channel_posts(
    client: TelegramClient, query: str, limit: int = 25
) -> list[dict[str, Any]]:
    """Tìm bài viết trong kênh: hỗ trợ #hashtag công khai qua channels.SearchPostsRequest,
    hoặc văn bản tự do trên các kênh đã tham gia qua SearchGlobalRequest(broadcasts_only=True)."""
    q = query.strip()
    if not q:
        return []
    safe_limit = max(1, min(limit, 35))
    if q.startswith("#") and " " not in q and len(q) > 1:
        tag = q.lstrip("#")
        try:
            res = await client(
                functions.channels.SearchPostsRequest(
                    hashtag=tag,
                    offset_rate=0,
                    offset_peer=types.InputPeerEmpty(),
                    offset_id=0,
                    limit=safe_limit,
                )
            )
            return _serialize_search_messages_result(client, res)
        except FloodWaitError:
            raise
        except Exception as exc:
            logger.debug("SearchPostsRequest thất bại, fallback SearchGlobalRequest: %s", exc.__class__.__name__)
    return await search_global_messages(client, q, limit=safe_limit, broadcasts_only=True)


async def list_scheduled_messages(client: TelegramClient, chat_id: int) -> list[dict[str, Any]]:
    peer = await _resolve_peer(client, chat_id)
    res = await client(functions.messages.GetScheduledHistoryRequest(peer=peer, hash=0))
    msgs = [m for m in (getattr(res, "messages", None) or []) if isinstance(m, types.Message)]
    out = [_serialize_message(m) for m in msgs]
    out.sort(key=lambda it: it.get("date") or "")
    return out


async def edit_scheduled_message(
    client: TelegramClient,
    chat_id: int,
    msg_id: int,
    text: str,
    schedule_iso: str | None = None,
) -> dict[str, Any]:
    body = text.strip()
    if not body:
        raise ValueError("Nội dung tin nhắn không được để trống.")
    peer = await _resolve_peer(client, chat_id)
    schedule_dt = None
    if schedule_iso:
        schedule_dt = datetime.fromisoformat(schedule_iso.replace("Z", "+00:00"))
        if schedule_dt.tzinfo is None:
            schedule_dt = schedule_dt.replace(tzinfo=timezone.utc)
    await client(
        functions.messages.EditMessageRequest(
            peer=peer,
            id=msg_id,
            message=body,
            schedule_date=schedule_dt,
        )
    )
    return {"status": "updated", "id": msg_id}


async def delete_scheduled_messages(
    client: TelegramClient, chat_id: int, msg_ids: list[int]
) -> dict[str, Any]:
    peer = await _resolve_peer(client, chat_id)
    clean_ids = [int(i) for i in msg_ids if int(i) > 0]
    if not clean_ids:
        raise ValueError("Chưa chọn tin nhắn đã lên lịch.")
    await client(functions.messages.DeleteScheduledMessagesRequest(peer=peer, id=clean_ids))
    return {"status": "deleted", "ids": clean_ids}


async def send_scheduled_messages_now(
    client: TelegramClient, chat_id: int, msg_ids: list[int]
) -> dict[str, Any]:
    peer = await _resolve_peer(client, chat_id)
    clean_ids = [int(i) for i in msg_ids if int(i) > 0]
    if not clean_ids:
        raise ValueError("Chưa chọn tin nhắn đã lên lịch.")
    await client(functions.messages.SendScheduledMessagesRequest(peer=peer, id=clean_ids))
    return {"status": "sent", "ids": clean_ids}


async def list_pinned_messages(
    client: TelegramClient, chat_id: int, limit: int = 50
) -> list[dict[str, Any]]:
    peer = await _resolve_peer(client, chat_id)
    safe_limit = max(1, min(limit, 80))
    msgs = await client.get_messages(peer, limit=safe_limit, filter=types.InputMessagesFilterPinned())
    return [_serialize_message(m) for m in msgs if m is not None]


async def unpin_all_messages(client: TelegramClient, chat_id: int) -> dict[str, Any]:
    peer = await _resolve_peer(client, chat_id)
    await client(functions.messages.UnpinAllMessagesRequest(peer=peer))
    return {"status": "unpinned_all"}


async def vote_poll(
    client: TelegramClient, chat_id: int, msg_id: int, options_b64: list[str]
) -> dict[str, Any]:
    if not options_b64:
        raise ValueError("Hãy chọn ít nhất 1 phương án bình chọn.")
    raw_opts: list[bytes] = []
    for item in options_b64:
        try:
            raw_opts.append(base64.b64decode(item, validate=True))
        except Exception as exc:
            raise ValueError("Phương án bình chọn không hợp lệ.") from exc
    peer = await _resolve_peer(client, chat_id)
    await client(functions.messages.SendVoteRequest(peer=peer, msg_id=msg_id, options=raw_opts))
    refreshed = await client.get_messages(peer, ids=msg_id)
    if refreshed is None:
        return {"status": "voted", "poll": None}
    return {"status": "voted", "poll": _serialize_poll(refreshed)}



