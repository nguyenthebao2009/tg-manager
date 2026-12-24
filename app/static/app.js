(function () {
  "use strict";

  const csrfMeta = document.querySelector('meta[name="csrf-token"]');
  const csrfToken = csrfMeta ? csrfMeta.content : "";
  const ACTIVE_KEY = "tgm_active_account_id";

  const expiryEl = document.getElementById("session-expiry");
  if (expiryEl && expiryEl.dataset.iso) {
    const dt = new Date(expiryEl.dataset.iso);
    if (!Number.isNaN(dt.getTime())) expiryEl.textContent = dt.toLocaleString("vi-VN");
  }

  // Bottom Navigation Views
  const navBtns = document.querySelectorAll(".tg-nav-btn");
  const views = {
    chats: document.getElementById("view-chats"),
    groups: document.getElementById("view-groups"),
    accounts: document.getElementById("view-accounts"),
    settings: document.getElementById("view-settings"),
  };

  function switchView(name) {
    navBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.view === name));
    Object.keys(views).forEach((k) => {
      if (views[k]) views[k].hidden = k !== name;
    });
    if (name === "chats") {
      loadDialogs();
      loadFolders();
    } else if (name === "groups") {
      loadManagedChats();
    } else if (name === "settings") {
      loadProfile();
      loadSessions();
    }
  }
  navBtns.forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));

  // WebSocket status
  const wsStatusEl = document.getElementById("ws-status");
  const wsDotEl = document.getElementById("ws-dot");
  if (wsStatusEl) {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/api/ws/status`;
    let retryDelay = 2000;

    function setWs(text, mode) {
      wsStatusEl.textContent = text;
      if (wsDotEl) wsDotEl.className = `ws-dot ${mode}`;
    }

    function connectWs() {
      setWs("Đang kết nối", "");
      const s = new WebSocket(wsUrl);
      s.onopen = () => {
        retryDelay = 2000;
        setWs("Trực tuyến", "online");
      };
      s.onclose = (ev) => {
        if (ev.code === 1008) return setWs("Bị từ chối", "error");
        setWs("Mất kết nối", "");
        setTimeout(connectWs, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
      };
      s.onerror = () => setWs("Lỗi WS", "error");
    }
    connectWs();
  }

  // Helpers
  async function apiRequest(url, options) {
    const opts = Object.assign({ method: "GET", headers: {} }, options);
    opts.headers["X-CSRF-Token"] = csrfToken;
    if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(url, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || "Có lỗi xảy ra. Vui lòng thử lại.");
    return data;
  }

  function showAlert(el, msg, isErr) {
    if (!el) return;
    el.textContent = msg;
    el.className = `alert ${isErr ? "alert-error" : "alert-success"}`;
    el.hidden = false;
  }
  function hideAlert(el) {
    if (el) el.hidden = true;
  }
  function initials(name) {
    const parts = (name || "TG").trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (parts[0] || "TG").slice(0, 2).toUpperCase();
  }
  function shortTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  }

  function getActiveId() {
    const v = localStorage.getItem(ACTIVE_KEY);
    return v ? parseInt(v, 10) : null;
  }
  function setActiveId(id) {
    if (id == null) localStorage.removeItem(ACTIVE_KEY);
    else localStorage.setItem(ACTIVE_KEY, String(id));
  }

  // ===== ACCOUNTS =====
  const listEl = document.getElementById("accounts-list");
  const accountsAlert = document.getElementById("accounts-alert");
  const activeLabel = document.getElementById("active-account-label");

  function renderAccounts(accounts) {
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!accounts.length) {
      setActiveId(null);
      if (activeLabel) activeLabel.textContent = "Chưa có";
      listEl.innerHTML = '<p class="muted" style="margin:0;">Chưa có tài khoản Telegram nào.</p>';
      return;
    }
    let activeId = getActiveId();
    if (!accounts.some((a) => a.id === activeId)) {
      activeId = accounts[0].id;
      setActiveId(activeId);
    }
    const activeAcc = accounts.find((a) => a.id === activeId);
    if (activeLabel && activeAcc) activeLabel.textContent = activeAcc.display_name;

    accounts.forEach((acc) => {
      const card = document.createElement("div");
      card.className = `account-item${acc.id === activeId ? " is-selected" : ""}`;
      const top = document.createElement("div");
      top.className = "account-top";
      const info = document.createElement("div");
      const name = document.createElement("div");
      name.className = "account-name";
      name.textContent = acc.display_name;
      const meta = document.createElement("div");
      meta.className = "muted";
      meta.textContent = `${acc.phone_masked}${acc.username ? " · @" + acc.username : ""}`;
      info.appendChild(name);
      info.appendChild(meta);

      const badge = document.createElement("span");
      badge.className = `badge ${acc.connected ? "badge-ok" : "badge-off"}`;
      badge.textContent = acc.connected ? "Online" : "Ngắt";
      top.appendChild(info);
      top.appendChild(badge);
      card.appendChild(top);

      const row = document.createElement("div");
      row.className = "btn-row";
      const bSel = document.createElement("button");
      bSel.type = "button";
      bSel.className = `btn btn-sm ${acc.id === activeId ? "btn-primary" : "btn-secondary"}`;
      bSel.textContent = acc.id === activeId ? "Đang dùng" : "Chuyển";
      bSel.disabled = acc.id === activeId;
      bSel.onclick = () => {
        setActiveId(acc.id);
        renderAccounts(accounts);
      };
      const bOut = document.createElement("button");
      bOut.type = "button";
      bOut.className = "btn btn-sm btn-secondary";
      bOut.textContent = "Đăng xuất TG";
      bOut.disabled = !acc.is_active;
      bOut.onclick = async () => {
        if (!confirm(`Đăng xuất Telegram của "${acc.display_name}"?`)) return;
        try {
          await apiRequest(`/api/accounts/${acc.id}/logout`, { method: "POST" });
          showAlert(accountsAlert, "Đã đăng xuất khỏi Telegram.", false);
          await loadAccounts();
        } catch (err) {
          showAlert(accountsAlert, err.message, true);
        }
      };
      const bDel = document.createElement("button");
      bDel.type = "button";
      bDel.className = "btn btn-sm btn-danger";
      bDel.textContent = "Xoá";
      bDel.onclick = async () => {
        if (!confirm(`Xoá hẳn "${acc.display_name}"?`)) return;
        try {
          await apiRequest(`/api/accounts/${acc.id}`, { method: "DELETE" });
          showAlert(accountsAlert, "Đã xoá tài khoản.", false);
          await loadAccounts();
        } catch (err) {
          showAlert(accountsAlert, err.message, true);
        }
      };
      row.append(bSel, bOut, bDel);
      card.appendChild(row);
      listEl.appendChild(card);
    });
  }

  async function loadAccounts() {
    try {
      const data = await apiRequest("/api/accounts");
      renderAccounts(data.accounts || []);
      return data.accounts || [];
    } catch (err) {
      showAlert(accountsAlert, err.message, true);
      return [];
    }
  }

  // Phone -> OTP -> 2FA
  const phoneForm = document.getElementById("step-phone-form");
  const codeForm = document.getElementById("step-code-form");
  const twoFaForm = document.getElementById("step-2fa-form");
  const flowAlert = document.getElementById("login-flow-alert");
  const codeNote = document.getElementById("code-sent-note");
  let currentLoginId = "";

  function resetFlow() {
    currentLoginId = "";
    phoneForm.hidden = false;
    codeForm.hidden = true;
    twoFaForm.hidden = true;
    phoneForm.reset();
    codeForm.reset();
    twoFaForm.reset();
  }
  document.getElementById("btn-reset-flow")?.addEventListener("click", () => { hideAlert(flowAlert); resetFlow(); });
  document.getElementById("btn-reset-2fa")?.addEventListener("click", () => { hideAlert(flowAlert); resetFlow(); });

  phoneForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    const btn = document.getElementById("btn-send-code");
    btn.disabled = true;
    try {
      const data = await apiRequest("/api/accounts/send-code", {
        method: "POST",
        body: { phone: document.getElementById("tg-phone").value.trim() },
      });
      currentLoginId = data.login_id;
      if (codeNote) codeNote.textContent = `Đã gửi OTP tới ${data.phone_masked}.`;
      phoneForm.hidden = true;
      codeForm.hidden = false;
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  codeForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    try {
      const data = await apiRequest("/api/accounts/verify-code", {
        method: "POST",
        body: { login_id: currentLoginId, code: document.getElementById("tg-code").value.trim() },
      });
      if (data.status === "needs_2fa") {
        codeForm.hidden = true;
        twoFaForm.hidden = false;
        return;
      }
      setActiveId(data.account.id);
      resetFlow();
      showAlert(flowAlert, `Đã thêm ${data.account.display_name}!`, false);
      await loadAccounts();
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    }
  });

  twoFaForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert(flowAlert);
    try {
      const data = await apiRequest("/api/accounts/verify-2fa", {
        method: "POST",
        body: { login_id: currentLoginId, password: document.getElementById("tg-2fa").value },
      });
      setActiveId(data.account.id);
      resetFlow();
      showAlert(flowAlert, `Đã thêm ${data.account.display_name}!`, false);
      await loadAccounts();
    } catch (err) {
      showAlert(flowAlert, err.message, true);
    }
  });

  // ===== CHAT (TELEGRAM STYLE) =====
  const chatLayout = document.getElementById("chat-layout");
  const chatAlert = document.getElementById("chat-alert");
  const dialogsListEl = document.getElementById("dialogs-list");
  const foldersBarEl = document.getElementById("folders-bar");
  const dialogSearchEl = document.getElementById("dialog-search");
  const pillInbox = document.getElementById("pill-inbox");
  const pillArchived = document.getElementById("pill-archived");
  const activeChatTitle = document.getElementById("active-chat-title");
  const activeChatMeta = document.getElementById("active-chat-meta");
  const activeChatAvatar = document.getElementById("active-chat-avatar");
  const messagesListEl = document.getElementById("messages-list");
  const replyBanner = document.getElementById("reply-banner");
  const replyBannerText = document.getElementById("reply-banner-text");
  const attachPanel = document.getElementById("attach-panel");
  const msgInput = document.getElementById("msg-input");

  let showArchived = false;
  let currentDialog = null;
  let replyToMsgId = null;

  pillInbox?.addEventListener("click", () => {
    showArchived = false;
    pillInbox.classList.add("active");
    pillArchived?.classList.remove("active");
    loadDialogs();
  });
  pillArchived?.addEventListener("click", () => {
    showArchived = true;
    pillArchived.classList.add("active");
    pillInbox?.classList.remove("active");
    loadDialogs();
  });
  document.getElementById("btn-back-dialogs")?.addEventListener("click", () => {
    chatLayout?.classList.remove("in-chat");
  });
  document.getElementById("btn-toggle-attach")?.addEventListener("click", () => {
    if (attachPanel) attachPanel.hidden = !attachPanel.hidden;
  });

  async function loadFolders() {
    const aid = getActiveId();
    if (!aid || !foldersBarEl) return;
    foldersBarEl.querySelectorAll(".js-dyn-folder").forEach((el) => el.remove());
    try {
      const data = await apiRequest(`/api/accounts/${aid}/folders`);
      (data.folders || []).forEach((f) => {
        const p = document.createElement("button");
        p.type = "button";
        p.className = "tg-folder-pill js-dyn-folder";
        p.textContent = f.title;
        foldersBarEl.appendChild(p);
      });
    } catch (_) {}
  }

  async function loadDialogs() {
    const aid = getActiveId();
    if (!dialogsListEl) return;
    hideAlert(chatAlert);
    if (!aid) {
      dialogsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Vào mục <strong>Tài khoản</strong> để thêm/chọn tài khoản Telegram.</p>';
      return;
    }
    const q = encodeURIComponent(dialogSearchEl?.value.trim() || "");
    try {
      const data = await apiRequest(`/api/accounts/${aid}/dialogs?archived=${showArchived}&search=${q}&limit=40`);
      dialogsListEl.innerHTML = "";
      const dialogs = data.dialogs || [];
      if (!dialogs.length) {
        dialogsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Không có hội thoại nào.</p>';
        return;
      }
      dialogs.forEach((d) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = `tg-dialog-row${currentDialog && currentDialog.id === d.id ? " is-selected" : ""}`;
        row.onclick = () => openDialog(d);

        const av = document.createElement("div");
        av.className = "tg-avatar";
        av.textContent = initials(d.title);

        const main = document.createElement("div");
        main.className = "tg-dialog-main";

        const top = document.createElement("div");
        top.className = "tg-dialog-top";
        const title = document.createElement("div");
        title.className = "tg-dialog-title";
        title.textContent = (d.muted ? "🔕 " : "") + d.title;
        const time = document.createElement("div");
        time.className = "tg-dialog-time";
        time.textContent = shortTime(d.last_date);
        top.append(title, time);

        const bottom = document.createElement("div");
        bottom.className = "tg-dialog-bottom";
        const prev = document.createElement("div");
        prev.className = "tg-dialog-preview";
        prev.textContent = d.last_message || "(trống)";
        bottom.appendChild(prev);
        if (d.unread_count > 0) {
          const u = document.createElement("span");
          u.className = "tg-unread";
          u.textContent = String(d.unread_count);
          bottom.appendChild(u);
        }

        main.append(top, bottom);
        row.append(av, main);
        dialogsListEl.appendChild(row);
      });
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  }

  async function openDialog(d) {
    currentDialog = d;
    replyToMsgId = null;
    if (replyBanner) replyBanner.hidden = true;
    chatLayout?.classList.add("in-chat");
    if (activeChatTitle) activeChatTitle.textContent = d.title;
    if (activeChatAvatar) activeChatAvatar.textContent = initials(d.title);
    if (activeChatMeta) activeChatMeta.textContent = `ID: ${d.id}${d.muted ? " · Đã tắt TB" : ""}`;
    await loadMessages();
  }

  async function loadMessages() {
    const aid = getActiveId();
    if (!aid || !currentDialog || !messagesListEl) return;
    hideAlert(chatAlert);
    try {
      const data = await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages?limit=35`);
      messagesListEl.innerHTML = "";
      (data.messages || []).forEach((m) => {
        const bubble = document.createElement("div");
        bubble.className = `tg-bubble${m.out ? " is-out" : ""}`;

        const textDiv = document.createElement("div");
        const prefix = m.pinned ? "📌 " : "";
        const media = m.media_label ? `${m.media_label} ` : "";
        textDiv.textContent = `${prefix}${media}${m.text || ""}`.trim() || "(tin nhắn trống)";
        bubble.appendChild(textDiv);

        if (m.reactions && m.reactions.length) {
          const rx = document.createElement("div");
          rx.className = "tg-reactions";
          m.reactions.forEach((r) => {
            const p = document.createElement("span");
            p.className = "tg-rx-pill";
            p.textContent = `${r.emoji} ${r.count}`;
            rx.appendChild(p);
          });
          bubble.appendChild(rx);
        }

        const meta = document.createElement("div");
        meta.className = "tg-bubble-meta";
        const t = document.createElement("span");
        t.textContent = shortTime(m.date);
        meta.appendChild(t);
        if (m.out) {
          const chk = document.createElement("span");
          chk.className = "tg-bubble-checks";
          chk.textContent = "✓✓";
          meta.appendChild(chk);
        }
        bubble.appendChild(meta);

        const acts = document.createElement("div");
        acts.className = "tg-msg-actions";
        acts.hidden = true;

        const addAct = (label, fn) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "tg-msg-act";
          b.textContent = label;
          b.onclick = (e) => { e.stopPropagation(); fn(); };
          acts.appendChild(b);
        };
        addAct("Trả lời", () => {
          replyToMsgId = m.id;
          if (replyBannerText) replyBannerText.textContent = `Trả lời tin #${m.id}`;
          if (replyBanner) replyBanner.hidden = false;
          msgInput?.focus();
        });
        addAct("👍", async () => {
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/reaction`, {
            method: "POST", body: { emoji: "👍" },
          });
          await loadMessages();
        });
        addAct(m.pinned ? "Bỏ ghim" : "Ghim", async () => {
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/pin`, {
            method: "POST", body: { unpin: !!m.pinned },
          });
          await loadMessages();
        });
        if (m.out) {
          addAct("Sửa", async () => {
            const nt = prompt("Sửa tin nhắn:", m.text || "");
            if (!nt) return;
            await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}`, {
              method: "PATCH", body: { text: nt },
            });
            await loadMessages();
          });
        }
        addAct("Chuyển tiếp", async () => {
          const toId = prompt("Nhập ID hội thoại đích:");
          if (!toId) return;
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/forward`, {
            method: "POST", body: { to_chat_id: parseInt(toId, 10) },
          });
          showAlert(chatAlert, "Đã chuyển tiếp.", false);
        });
        addAct("Xoá", async () => {
          if (!confirm("Xoá tin nhắn này?")) return;
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}`, { method: "DELETE" });
          await loadMessages();
        });

        bubble.appendChild(acts);
        bubble.onclick = () => { acts.hidden = !acts.hidden; };
        messagesListEl.appendChild(bubble);
      });
      messagesListEl.scrollTop = messagesListEl.scrollHeight;
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  }

  document.getElementById("btn-refresh-dialogs")?.addEventListener("click", loadDialogs);
  dialogSearchEl?.addEventListener("input", () => {
    clearTimeout(window._dlgTimer);
    window._dlgTimer = setTimeout(loadDialogs, 300);
  });
  document.getElementById("btn-cancel-reply")?.addEventListener("click", () => {
    replyToMsgId = null;
    if (replyBanner) replyBanner.hidden = true;
  });

  document.getElementById("btn-mark-read")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/read`, { method: "POST", body: {} });
    loadDialogs();
  });
  document.getElementById("btn-mute-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const next = !currentDialog.muted;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/mute`, { method: "POST", body: { muted: next } });
    currentDialog.muted = next;
    loadDialogs();
  });
  document.getElementById("btn-archive-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const next = !currentDialog.archived;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/archive`, { method: "POST", body: { archived: next } });
    currentDialog.archived = next;
    loadDialogs();
  });

  document.getElementById("send-message-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const text = msgInput.value.trim();
    if (!text) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
        method: "POST", body: { text, reply_to: replyToMsgId },
      });
      msgInput.value = "";
      replyToMsgId = null;
      if (replyBanner) replyBanner.hidden = true;
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  document.getElementById("btn-save-draft")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/draft`, { method: "POST", body: { text: msgInput.value } });
    showAlert(chatAlert, "Đã lưu nháp.", false);
  });
  document.getElementById("btn-schedule-msg")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const text = msgInput.value.trim();
    if (!text) return;
    const iso = prompt("Thời gian ISO (UTC), ví dụ: 2026-12-25T10:00:00Z");
    if (!iso) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
      method: "POST", body: { text, reply_to: replyToMsgId, schedule_iso: iso },
    });
    msgInput.value = "";
    showAlert(chatAlert, "Đã lên lịch.", false);
  });

  document.getElementById("btn-send-media")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const fileInput = document.getElementById("media-file");
    const file = fileInput?.files?.[0];
    if (!file) return showAlert(chatAlert, "Hãy chọn tệp.", true);
    const form = new FormData();
    form.append("file", file);
    form.append("kind", document.getElementById("media-kind")?.value || "file");
    form.append("caption", msgInput.value.trim());
    if (replyToMsgId) form.append("reply_to", String(replyToMsgId));
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/media`, { method: "POST", body: form });
      fileInput.value = "";
      msgInput.value = "";
      if (attachPanel) attachPanel.hidden = true;
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  document.getElementById("btn-send-poll")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const question = prompt("Câu hỏi bình chọn:");
    if (!question) return;
    const optsRaw = prompt("Các lựa chọn (cách nhau bằng dấu phẩy):");
    if (!optsRaw) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/poll`, {
      method: "POST", body: { question, options: optsRaw.split(",").map((s) => s.trim()).filter(Boolean) },
    });
    await loadMessages();
  });

  document.getElementById("btn-send-location")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const lat = parseFloat(prompt("Vĩ độ (latitude), vd: 21.0285") || "");
    const lng = parseFloat(prompt("Kinh độ (longitude), vd: 105.8542") || "");
    if (Number.isNaN(lat) || Number.isNaN(lng)) return;
    await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/location`, {
      method: "POST", body: { latitude: lat, longitude: lng },
    });
    await loadMessages();
  });

  // ===== GROUPS / CHANNELS =====
  const groupsAlert = document.getElementById("groups-alert");
  const managedListEl = document.getElementById("managed-list");

  async function loadManagedChats() {
    const aid = getActiveId();
    if (!managedListEl) return;
    if (!aid) {
      managedListEl.innerHTML = '<p class="muted" style="margin:0;">Chưa chọn tài khoản Telegram.</p>';
      return;
    }
    try {
      const data = await apiRequest(`/api/accounts/${aid}/managed-chats`);
      managedListEl.innerHTML = "";
      const chats = data.chats || [];
      if (!chats.length) {
        managedListEl.innerHTML = '<p class="muted" style="margin:0;">Không có nhóm/kênh nào bạn quản trị.</p>';
        return;
      }
      chats.forEach((c) => {
        const item = document.createElement("div");
        item.className = "account-item";
        const top = document.createElement("div");
        top.className = "account-top";
        const title = document.createElement("div");
        title.className = "account-name";
        title.textContent = `${c.title} (${c.type === "channel" ? "Kênh" : "Nhóm"})`;
        top.appendChild(title);
        item.appendChild(top);

        const row = document.createElement("div");
        row.className = "btn-row";
        const bLink = document.createElement("button");
        bLink.type = "button";
        bLink.className = "btn btn-sm btn-secondary";
        bLink.textContent = "Link mời";
        bLink.onclick = async () => {
          const r = await apiRequest(`/api/accounts/${aid}/managed-chats/${c.id}/invite`, { method: "POST" });
          prompt("Link mời:", r.link || "");
        };
        const bEdit = document.createElement("button");
        bEdit.type = "button";
        bEdit.className = "btn btn-sm btn-secondary";
        bEdit.textContent = "Sửa tên";
        bEdit.onclick = async () => {
          const nt = prompt("Tên mới:", c.title);
          if (!nt) return;
          await apiRequest(`/api/accounts/${aid}/managed-chats/${c.id}`, { method: "PATCH", body: { title: nt } });
          showAlert(groupsAlert, "Đã cập nhật tên.", false);
          loadManagedChats();
        };
        const bBan = document.createElement("button");
        bBan.type = "button";
        bBan.className = "btn btn-sm btn-danger";
        bBan.textContent = "Cấm ID";
        bBan.onclick = async () => {
          const uid = parseInt(prompt("Nhập User ID cần cấm:") || "", 10);
          if (Number.isNaN(uid)) return;
          await apiRequest(`/api/accounts/${aid}/managed-chats/${c.id}/ban`, { method: "POST", body: { user_id: uid, unban: false } });
          showAlert(groupsAlert, `Đã cấm user ${uid}.`, false);
        };
        row.append(bLink, bEdit, bBan);
        item.appendChild(row);
        managedListEl.appendChild(item);
      });
    } catch (err) {
      showAlert(groupsAlert, err.message, true);
    }
  }

  document.getElementById("btn-refresh-managed")?.addEventListener("click", loadManagedChats);
  document.getElementById("create-chat-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const aid = getActiveId();
    if (!aid) return;
    try {
      await apiRequest(`/api/accounts/${aid}/managed-chats`, {
        method: "POST",
        body: {
          title: document.getElementById("new-chat-title").value.trim(),
          about: document.getElementById("new-chat-about").value.trim(),
          is_channel: document.getElementById("new-chat-type").value === "channel",
        },
      });
      e.target.reset();
      showAlert(groupsAlert, "Đã tạo thành công!", false);
      loadManagedChats();
    } catch (err) {
      showAlert(groupsAlert, err.message, true);
    }
  });

  // ===== SETTINGS =====
  const settingsAlert = document.getElementById("settings-alert");
  const sessionsListEl = document.getElementById("sessions-list");

  async function loadProfile() {
    const aid = getActiveId();
    if (!aid) return;
    try {
      const p = await apiRequest(`/api/accounts/${aid}/settings/profile`);
      document.getElementById("pf-first").value = p.first_name || "";
      document.getElementById("pf-last").value = p.last_name || "";
      document.getElementById("pf-about").value = p.about || "";
      const uEl = document.getElementById("pf-username");
      if (uEl) uEl.value = p.username || "";
    } catch (_) {}
  }

  document.getElementById("username-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const aid = getActiveId();
    if (!aid) return;
    const username = document.getElementById("pf-username").value.trim();
    try {
      const res = await apiRequest(`/api/accounts/${aid}/settings/username`, {
        method: "POST",
        body: { username },
      });
      showAlert(settingsAlert, res.username ? `Đã đổi sang @${res.username}` : "Đã xoá username.", false);
      loadAccounts();
    } catch (err) {
      showAlert(settingsAlert, err.message, true);
    }
  });

  msgInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.innerWidth >= 768) {
      e.preventDefault();
      document.getElementById("send-message-form")?.requestSubmit();
    }
  });

  document.getElementById("profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const aid = getActiveId();
    if (!aid) return;
    try {
      await apiRequest(`/api/accounts/${aid}/settings/profile`, {
        method: "POST",
        body: {
          first_name: document.getElementById("pf-first").value.trim(),
          last_name: document.getElementById("pf-last").value.trim(),
          about: document.getElementById("pf-about").value.trim(),
        },
      });
      showAlert(settingsAlert, "Đã cập nhật hồ sơ.", false);
    } catch (err) {
      showAlert(settingsAlert, err.message, true);
    }
  });

  document.getElementById("btn-upload-avatar")?.addEventListener("click", async () => {
    const aid = getActiveId();
    const fi = document.getElementById("avatar-file");
    const file = fi?.files?.[0];
    if (!aid || !file) return showAlert(settingsAlert, "Hãy chọn ảnh.", true);
    const form = new FormData();
    form.append("file", file);
    try {
      await apiRequest(`/api/accounts/${aid}/settings/photo`, { method: "POST", body: form });
      fi.value = "";
      showAlert(settingsAlert, "Đã đổi ảnh đại diện.", false);
    } catch (err) {
      showAlert(settingsAlert, err.message, true);
    }
  });

  async function loadSessions() {
    const aid = getActiveId();
    if (!aid || !sessionsListEl) return;
    try {
      const data = await apiRequest(`/api/accounts/${aid}/settings/sessions`);
      sessionsListEl.innerHTML = "";
      (data.sessions || []).forEach((s) => {
        const item = document.createElement("div");
        item.className = "account-item";
        const top = document.createElement("div");
        top.className = "account-top";
        const title = document.createElement("div");
        title.className = "account-name";
        title.textContent = `${s.device_model} · ${s.platform}${s.current ? " (Hiện tại)" : ""}`;
        top.appendChild(title);
        if (!s.current) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "btn btn-sm btn-danger";
          b.textContent = "Đăng xuất";
          b.onclick = async () => {
            if (!confirm("Ngắt phiên thiết bị này?")) return;
            await apiRequest(`/api/accounts/${aid}/settings/sessions/${s.hash}`, { method: "DELETE" });
            loadSessions();
          };
          top.appendChild(b);
        }
        const sub = document.createElement("div");
        sub.className = "muted";
        sub.textContent = `${s.app_name} · ${s.country}`;
        item.append(top, sub);
        sessionsListEl.appendChild(item);
      });
    } catch (err) {
      showAlert(settingsAlert, err.message, true);
    }
  }
  document.getElementById("btn-refresh-sessions")?.addEventListener("click", loadSessions);

  // Init
  loadAccounts().then(() => {
    loadDialogs();
    loadFolders();
  });
})();
