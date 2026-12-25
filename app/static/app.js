(function () {
  "use strict";

  const csrfMeta = document.querySelector('meta[name="csrf-token"]');
  const csrfToken = csrfMeta ? csrfMeta.content : "";
  const ACTIVE_KEY = "tgm_active_account_id";

  // Dark mode (Chế độ đêm)
  const THEME_KEY = "tgm_theme";
  function applyTheme(theme) {
    if (theme === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }
  applyTheme(localStorage.getItem(THEME_KEY) || "light");
  function toggleTheme() {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  }
  document.getElementById("btn-toggle-dark")?.addEventListener("click", () => { toggleTheme(); closeAllDropdowns(); });
  document.getElementById("btn-toggle-dark-2")?.addEventListener("click", toggleTheme);

  const expiryEl = document.getElementById("session-expiry");
  if (expiryEl && expiryEl.dataset.iso) {
    const dt = new Date(expiryEl.dataset.iso);
    if (!Number.isNaN(dt.getTime())) expiryEl.textContent = dt.toLocaleString("vi-VN");
  }

  // Bottom Navigation Views
  const tgAppRoot = document.getElementById("tg-app-root");
  const headerTitleEl = document.getElementById("tg-header-title");
  const viewTitles = {
    chats: "Telegram",
    groups: "Danh bạ",
    settings: "Cài đặt",
    accounts: "Hồ sơ",
  };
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
    if (headerTitleEl && viewTitles[name]) headerTitleEl.textContent = viewTitles[name];
    if (name !== "chats") {
      tgAppRoot?.classList.remove("in-chat");
      closeMediaLightbox();
    }
    if (name === "chats") {
      loadDialogs();
      loadFolders();
    } else if (name === "groups") {
      loadContacts();
    } else if (name === "settings") {
      loadProfile();
    } else if (name === "accounts") {
      maybeShowPhoneReconfirm();
    }
  }
  navBtns.forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
  document.getElementById("btn-header-refresh")?.addEventListener("click", () => {
    const active = document.querySelector(".tg-nav-btn.is-active")?.dataset.view || "chats";
    switchView(active);
  });
  document.getElementById("btn-fab-new")?.addEventListener("click", () => {
    switchView("groups");
    setTimeout(() => document.getElementById("contacts-search")?.focus(), 100);
  });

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
  function avatarPalette(name) {
    const s = String(name || "");
    let hash = 0;
    for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    return `pal-${hash % 7}`;
  }
  function initials(name) {
    const parts = (name || "TG").trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (parts[0] || "TG").slice(0, 2).toUpperCase();
  }
  function populateAvatar(container, accountId, chatId, displayName, extraClass, cacheBust) {
    if (!container) return;
    container.className = `tg-avatar${extraClass ? " " + extraClass : ""} ${avatarPalette(displayName)}`;
    container.innerHTML = "";
    const initSpan = document.createElement("span");
    initSpan.className = "tg-avatar-initials";
    initSpan.textContent = initials(displayName);
    container.appendChild(initSpan);
    if (!accountId) return;
    const url = chatId === "me"
      ? `/api/accounts/${accountId}/me/avatar${cacheBust ? "?t=" + cacheBust : ""}`
      : `/api/accounts/${accountId}/dialogs/${chatId}/avatar${cacheBust ? "?t=" + cacheBust : ""}`;
    const img = document.createElement("img");
    img.className = "tg-avatar-img";
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.onload = () => container.classList.add("has-photo");
    img.onerror = () => {
      container.classList.remove("has-photo");
      img.remove();
    };
    img.src = url;
    container.appendChild(img);
  }

  function populateSenderAvatar(container, accountId, chatId, msgId, displayName, extraClass) {
    if (!container) return;
    container.className = `tg-avatar${extraClass ? " " + extraClass : ""} ${avatarPalette(displayName)}`;
    container.innerHTML = "";
    const initSpan = document.createElement("span");
    initSpan.className = "tg-avatar-initials";
    initSpan.textContent = initials(displayName);
    container.appendChild(initSpan);
    if (!accountId || !chatId || !msgId) return;
    const img = document.createElement("img");
    img.className = "tg-avatar-img";
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.onload = () => container.classList.add("has-photo");
    img.onerror = () => {
      container.classList.remove("has-photo");
      img.remove();
    };
    img.src = `/api/accounts/${accountId}/dialogs/${chatId}/messages/${msgId}/sender-avatar`;
    container.appendChild(img);
  }

  // ===== SENDER INFO MODAL (Group messages) =====
  const senderInfoOverlay = document.getElementById("sender-info-overlay");
  const senderModalAvatar = document.getElementById("sender-modal-avatar");
  const senderModalName = document.getElementById("sender-modal-name");
  const senderModalUsername = document.getElementById("sender-modal-username");
  const senderModalNote = document.getElementById("sender-modal-note");
  let activeSenderInfo = null;

  function closeSenderInfoModal() {
    if (senderInfoOverlay) senderInfoOverlay.hidden = true;
    activeSenderInfo = null;
  }

  async function openSenderInfoModal(aid, chatId, m) {
    if (!senderInfoOverlay || !aid || !chatId || !m) return;
    const fallbackName = m.sender_name || "Người gửi";
    activeSenderInfo = m.sender_id ? { id: m.sender_id, name: fallbackName, username: "" } : null;
    if (senderModalAvatar) {
      populateSenderAvatar(senderModalAvatar, aid, chatId, m.id, fallbackName, "tg-sender-modal-avatar");
    }
    if (senderModalName) senderModalName.textContent = fallbackName;
    if (senderModalUsername) senderModalUsername.textContent = "Đang tải...";
    if (senderModalNote) {
      senderModalNote.textContent = "";
      senderModalNote.hidden = true;
    }
    senderInfoOverlay.hidden = false;
    try {
      const info = await apiRequest(`/api/accounts/${aid}/dialogs/${chatId}/messages/${m.id}/sender-info`);
      if (senderInfoOverlay.hidden) return;
      activeSenderInfo = info;
      if (senderModalName) senderModalName.textContent = info.name || fallbackName;
      if (senderModalUsername) {
        senderModalUsername.textContent = info.username ? `@${info.username}` : "";
      }
      if (senderModalAvatar && info.name) {
        populateSenderAvatar(senderModalAvatar, aid, chatId, m.id, info.name, "tg-sender-modal-avatar");
      }
    } catch (err) {
      if (senderInfoOverlay.hidden) return;
      if (senderModalUsername) senderModalUsername.textContent = "";
      if (senderModalNote) {
        senderModalNote.textContent = err.message || "Không tải được thông tin người gửi.";
        senderModalNote.hidden = false;
      }
    }
  }

  document.getElementById("btn-sender-modal-close")?.addEventListener("click", closeSenderInfoModal);
  senderInfoOverlay?.addEventListener("click", (e) => {
    if (e.target === senderInfoOverlay) closeSenderInfoModal();
  });
  document.getElementById("btn-sender-modal-msg")?.addEventListener("click", async () => {
    if (!activeSenderInfo || !activeSenderInfo.id) {
      if (senderModalNote) {
        senderModalNote.textContent = "Chưa có hội thoại, hãy tìm trong Danh bạ";
        senderModalNote.hidden = false;
      }
      return;
    }
    const existing = cachedDialogs.find((d) => d.id === activeSenderInfo.id);
    if (existing) {
      closeSenderInfoModal();
      await openDialog(existing);
    } else {
      if (senderModalNote) {
        senderModalNote.textContent = "Chưa có hội thoại, hãy tìm trong Danh bạ";
        senderModalNote.hidden = false;
      }
      toast("Chưa có hội thoại, hãy tìm trong Danh bạ");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && senderInfoOverlay && !senderInfoOverlay.hidden) closeSenderInfoModal();
  });

  // ===== FULL-SCREEN MEDIA LIGHTBOX (blob tạm trong RAM, tự revoke khi đóng) =====
  const lightboxOverlay = document.getElementById("media-lightbox-overlay");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxStage = document.getElementById("lightbox-stage");
  const lightboxDownload = document.getElementById("lightbox-download");
  const VIEWABLE_MEDIA = new Set(["[Ảnh]", "[Video]", "[GIF]", "[Sticker]", "[Tin nhắn thoại]", "[Tệp]"]);
  let currentLightboxBlobUrl = null;
  let lightboxAbortCtrl = null;

  function formatBytes(n) {
    if (!n || n <= 0) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function closeMediaLightbox() {
    if (lightboxAbortCtrl) {
      lightboxAbortCtrl.abort();
      lightboxAbortCtrl = null;
    }
    if (lightboxStage) {
      lightboxStage.querySelectorAll("img, video, audio").forEach((el) => {
        el.removeAttribute("src");
        if (typeof el.load === "function") el.load();
      });
      lightboxStage.innerHTML = "";
    }
    if (currentLightboxBlobUrl) {
      URL.revokeObjectURL(currentLightboxBlobUrl);
      currentLightboxBlobUrl = null;
    }
    if (lightboxDownload) {
      lightboxDownload.removeAttribute("href");
      lightboxDownload.hidden = true;
    }
    if (lightboxOverlay) lightboxOverlay.hidden = true;
  }

  async function openMediaLightbox(aid, chatId, msg) {
    if (!lightboxOverlay || !lightboxStage) return;
    closeMediaLightbox();
    const label = msg.file_name || msg.media_label || "Đa phương tiện";
    if (lightboxTitle) lightboxTitle.textContent = label;
    lightboxStage.innerHTML = '<div class="tg-lightbox-status">Đang tải tạm thời...</div>';
    lightboxOverlay.hidden = false;

    const controller = new AbortController();
    lightboxAbortCtrl = controller;
    try {
      const resp = await fetch(
        `/api/accounts/${aid}/dialogs/${chatId}/messages/${msg.id}/media`,
        { signal: controller.signal }
      );
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || "Không thể tải đa phương tiện.");
      }
      const blob = await resp.blob();
      if (controller.signal.aborted) return;
      const mime = blob.type || msg.media_mime || "application/octet-stream";
      const blobUrl = URL.createObjectURL(blob);
      currentLightboxBlobUrl = blobUrl;

      if (lightboxDownload) {
        lightboxDownload.href = blobUrl;
        lightboxDownload.download = msg.file_name || `tg_msg_${msg.id}`;
        lightboxDownload.hidden = false;
      }

      lightboxStage.innerHTML = "";
      if (mime.startsWith("image/") || msg.media_label === "[Ảnh]" || msg.media_label === "[Sticker]") {
        const img = document.createElement("img");
        img.src = blobUrl;
        img.alt = label;
        lightboxStage.appendChild(img);
      } else if (mime.startsWith("video/") || msg.media_label === "[Video]" || msg.media_label === "[GIF]") {
        const vid = document.createElement("video");
        vid.src = blobUrl;
        vid.controls = true;
        vid.autoplay = true;
        vid.playsInline = true;
        if (msg.media_label === "[GIF]") {
          vid.loop = true;
          vid.muted = true;
        }
        lightboxStage.appendChild(vid);
      } else if (mime.startsWith("audio/") || msg.media_label === "[Tin nhắn thoại]") {
        const aud = document.createElement("audio");
        aud.src = blobUrl;
        aud.controls = true;
        aud.autoplay = true;
        lightboxStage.appendChild(aud);
      } else {
        const box = document.createElement("div");
        box.className = "tg-lightbox-file-box";
        const p = document.createElement("div");
        p.style.fontWeight = "700";
        p.style.marginBottom = "8px";
        p.textContent = label;
        const sub = document.createElement("div");
        sub.style.fontSize = "13px";
        sub.style.opacity = "0.8";
        sub.textContent = `${mime}${msg.media_size ? " · " + formatBytes(msg.media_size) : ""} — Bấm "Tải xuống" ở góc trên để lưu.`;
        box.append(p, sub);
        lightboxStage.appendChild(box);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      lightboxStage.innerHTML = "";
      const st = document.createElement("div");
      st.className = "tg-lightbox-status";
      st.textContent = err.message || "Không thể mở tệp.";
      lightboxStage.appendChild(st);
    } finally {
      if (lightboxAbortCtrl === controller) lightboxAbortCtrl = null;
    }
  }

  function renderMessageBubbleMedia(bubble, aid, chatId, m) {
    if (!m.media_label || !VIEWABLE_MEDIA.has(m.media_label)) return;
    if (m.media_label === "[Tệp]") {
      const card = document.createElement("div");
      card.className = "tg-file-card is-clickable";
      const ico = document.createElement("div");
      ico.className = "tg-file-ico";
      ico.textContent = "📄";
      const info = document.createElement("div");
      const fname = document.createElement("div");
      fname.className = "tg-file-name";
      fname.textContent = m.file_name || "Tệp đính kèm";
      const fsub = document.createElement("div");
      fsub.className = "tg-file-sub";
      fsub.textContent = `${m.media_size ? formatBytes(m.media_size) + " · " : ""}Nhấn để xem / tải tạm`;
      info.append(fname, fsub);
      card.append(ico, info);
      card.onclick = (e) => {
        e.stopPropagation();
        openMediaLightbox(aid, chatId, m);
      };
      bubble.appendChild(card);
      return;
    }
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "tg-media-chip";
    const icons = {
      "[Ảnh]": "🖼",
      "[Video]": "🎬",
      "[GIF]": "🎞",
      "[Sticker]": "😊",
      "[Tin nhắn thoại]": "🎙",
    };
    const sizeText = m.media_size ? ` · ${formatBytes(m.media_size)}` : "";
    chip.textContent = `${icons[m.media_label] || "📎"} ${m.media_label.replace(/[\[\]]/g, "")}${sizeText} · Nhấn để xem`;
    chip.onclick = (e) => {
      e.stopPropagation();
      openMediaLightbox(aid, chatId, m);
    };
    bubble.appendChild(chip);
  }

  document.getElementById("btn-close-lightbox")?.addEventListener("click", closeMediaLightbox);
  lightboxOverlay?.addEventListener("click", (e) => {
    if (e.target === lightboxOverlay || e.target === lightboxStage) closeMediaLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && lightboxOverlay && !lightboxOverlay.hidden) closeMediaLightbox();
  });
  window.addEventListener("beforeunload", closeMediaLightbox);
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
  const chatSearchBar = document.getElementById("chat-search-bar");
  const chatSearchInput = document.getElementById("chat-search-input");
  const botCmdPopup = document.getElementById("bot-cmd-popup");

  let showArchived = false;
  let currentDialog = null;
  let replyToMsgId = null;

  let activeFolder = null;
  let loadedFolders = [];

  function dialogMatchesFolder(d, f) {
    if (!f) return true;
    const pinned = f.pinned_peer_ids || [];
    const included = f.include_peer_ids || [];
    const excluded = f.exclude_peer_ids || [];
    if (pinned.includes(d.id) || included.includes(d.id)) return true;
    if (excluded.includes(d.id)) return false;
    if (f.exclude_muted && d.muted) return false;
    if (f.exclude_read && !d.unread_count) return false;
    if (f.exclude_archived && d.archived) return false;
    const hasCategory = f.contacts || f.non_contacts || f.groups || f.broadcasts || f.bots;
    if (!hasCategory) return false;
    if (d.type === "channel") return Boolean(f.broadcasts);
    if (d.type === "group") return Boolean(f.groups);
    if (d.is_bot) return Boolean(f.bots);
    if (d.is_contact) return Boolean(f.contacts);
    return Boolean(f.non_contacts);
  }

  function setActiveFolderPill(activeEl) {
    foldersBarEl?.querySelectorAll(".tg-folder-pill").forEach((el) => {
      el.classList.toggle("active", el === activeEl);
    });
  }

  pillInbox?.addEventListener("click", () => {
    showArchived = false;
    activeFolder = null;
    setActiveFolderPill(pillInbox);
    loadDialogs();
  });
  pillArchived?.addEventListener("click", () => {
    showArchived = true;
    activeFolder = null;
    setActiveFolderPill(pillArchived);
    loadDialogs();
  });
  document.getElementById("btn-back-dialogs")?.addEventListener("click", () => {
    closeMediaLightbox();
    chatLayout?.classList.remove("in-chat");
    tgAppRoot?.classList.remove("in-chat");
  });
  document.getElementById("btn-toggle-attach")?.addEventListener("click", () => {
    if (attachPanel) attachPanel.hidden = !attachPanel.hidden;
  });

  function formatDateSep(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((today - msgDay) / 86400000);
    if (diffDays === 0) return "Hôm nay";
    if (diffDays === 1) return "Hôm qua";
    return d.toLocaleDateString("vi-VN", { day: "numeric", month: "short", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  }

  async function loadFolders() {
    const aid = getActiveId();
    if (!aid || !foldersBarEl) return;
    foldersBarEl.querySelectorAll(".js-dyn-folder").forEach((el) => el.remove());
    try {
      const data = await apiRequest(`/api/accounts/${aid}/folders`);
      loadedFolders = data.folders || [];
      loadedFolders.forEach((f) => {
        const p = document.createElement("button");
        p.type = "button";
        p.className = `tg-folder-pill js-dyn-folder${activeFolder && activeFolder.id === f.id ? " active" : ""}`;
        p.textContent = f.emoticon ? `${f.emoticon} ${f.title}` : f.title;
        p.onclick = () => {
          activeFolder = f;
          showArchived = false;
          setActiveFolderPill(p);
          loadDialogs(true);
        };
        foldersBarEl.appendChild(p);
      });
    } catch (_) {}
  }

  const searchRecentBar = document.getElementById("search-recent-bar");
  const searchTabsBar = document.getElementById("search-tabs-bar");
  const searchHistoryBar = document.getElementById("search-history-bar");
  const btnClearSearch = document.getElementById("btn-clear-search");
  let cachedDialogs = [];
  let activeSearchTab = "chat";
  let searchFocused = false;
  let searchDebounceTimer = null;
  let searchReqSeq = 0;

  function searchHistoryKey(aid) { return `tgm_search_history_${aid}`; }
  function getSearchHistory(aid) {
    if (!aid) return [];
    try {
      const raw = JSON.parse(localStorage.getItem(searchHistoryKey(aid)) || "[]");
      return Array.isArray(raw) ? raw.filter((s) => typeof s === "string" && s.trim()).slice(0, 10) : [];
    } catch (_) {
      return [];
    }
  }
  function saveSearchHistory(aid, list) {
    if (!aid) return;
    localStorage.setItem(searchHistoryKey(aid), JSON.stringify(list.slice(0, 10)));
  }
  function addSearchHistory(query) {
    const aid = getActiveId();
    const q = String(query || "").trim();
    if (!aid || q.length < 2) return;
    const prev = getSearchHistory(aid).filter((item) => item.toLowerCase() !== q.toLowerCase());
    prev.unshift(q);
    saveSearchHistory(aid, prev);
  }
  function removeSearchHistoryItem(query) {
    const aid = getActiveId();
    if (!aid) return;
    saveSearchHistory(aid, getSearchHistory(aid).filter((item) => item !== query));
    renderSearchHistory();
  }
  function clearSearchHistory() {
    const aid = getActiveId();
    if (!aid) return;
    localStorage.removeItem(searchHistoryKey(aid));
    renderSearchHistory();
  }

  function appendHighlightedText(el, text, query) {
    const src = String(text || "");
    const q = String(query || "").trim();
    if (!q) {
      el.textContent = src;
      return;
    }
    const lowerSrc = src.toLowerCase();
    const lowerQ = q.toLowerCase();
    let start = 0;
    let idx = lowerSrc.indexOf(lowerQ, start);
    if (idx === -1) {
      el.textContent = src;
      return;
    }
    while (idx !== -1) {
      if (idx > start) {
        el.appendChild(document.createTextNode(src.slice(start, idx)));
      }
      const mark = document.createElement("mark");
      mark.className = "tg-search-match";
      mark.textContent = src.slice(idx, idx + q.length);
      el.appendChild(mark);
      start = idx + q.length;
      idx = lowerSrc.indexOf(lowerQ, start);
    }
    if (start < src.length) {
      el.appendChild(document.createTextNode(src.slice(start)));
    }
  }

  function formatMemberCount(n) {
    if (!n || n <= 0) return "";
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K TV`;
    return `${n} TV`;
  }

  function createSearchSectionBar(label, actionText, actionFn) {
    const bar = document.createElement("div");
    bar.className = "tg-search-section-bar";
    const span = document.createElement("span");
    span.textContent = label;
    bar.appendChild(span);
    if (actionText && actionFn) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tg-search-section-action";
      btn.textContent = actionText;
      btn.onclick = actionFn;
      bar.appendChild(btn);
    }
    return bar;
  }

  function renderDialogRow(aid, d, query, isSearchMode, onOpenExtra) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `tg-dialog-row${currentDialog && currentDialog.id === d.id ? " is-selected" : ""}`;
    row.onclick = () => {
      if (onOpenExtra) onOpenExtra();
      openDialog(d);
    };

    const av = document.createElement("div");
    populateAvatar(av, aid, d.id, d.title, "");

    const main = document.createElement("div");
    main.className = "tg-dialog-main";

    const top = document.createElement("div");
    top.className = "tg-dialog-top";
    const title = document.createElement("div");
    title.className = "tg-dialog-title";
    if (d.muted) title.appendChild(document.createTextNode("🔕 "));
    appendHighlightedText(title, d.title, isSearchMode ? query : "");
    if (d.verified) {
      const ver = document.createElement("span");
      ver.className = "tg-verified-dot";
      ver.title = "Đã xác minh";
      ver.textContent = "✓";
      title.appendChild(ver);
    }
    const time = document.createElement("div");
    time.className = "tg-dialog-time";
    time.textContent = isSearchMode && d.members_count
      ? formatMemberCount(d.members_count)
      : shortTime(d.last_date);
    top.append(title, time);

    const bottom = document.createElement("div");
    bottom.className = "tg-dialog-bottom";
    const prev = document.createElement("div");
    prev.className = "tg-dialog-preview";
    if (isSearchMode && d.username) {
      prev.classList.add("is-username");
      appendHighlightedText(prev, `@${d.username}`, query.replace(/^@+/, ""));
      if (d.is_bot) prev.appendChild(document.createTextNode(" · bot"));
    } else if (isSearchMode && d.type === "channel") {
      prev.textContent = "Kênh công khai";
    } else if (isSearchMode && d.type === "group") {
      prev.textContent = "Nhóm";
    } else {
      prev.textContent = d.last_message || "(trống)";
    }
    bottom.appendChild(prev);
    if (!isSearchMode && d.unread_count > 0) {
      const u = document.createElement("span");
      u.className = `tg-unread${d.muted ? " is-muted" : ""}`;
      u.textContent = String(d.unread_count);
      bottom.appendChild(u);
    }

    main.append(top, bottom);
    row.append(av, main);
    return row;
  }

  function renderGlobalMessageRow(aid, item, query) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tg-dialog-row";
    row.onclick = () => {
      if (query) addSearchHistory(query);
      openDialog(
        {
          id: item.chat_id,
          title: item.chat_title || "Hội thoại",
          type: item.chat_type || "user",
          username: item.chat_username || "",
          muted: false,
          archived: false,
        },
        item.id
      );
    };

    const av = document.createElement("div");
    populateAvatar(av, aid, item.chat_id, item.chat_title || "Hội thoại", "");

    const main = document.createElement("div");
    main.className = "tg-dialog-main";

    const top = document.createElement("div");
    top.className = "tg-dialog-top";
    const title = document.createElement("div");
    title.className = "tg-dialog-title";
    title.textContent = item.chat_title || "Hội thoại";
    const time = document.createElement("div");
    time.className = "tg-dialog-time";
    time.textContent = formatDateSep(item.date) === "Hôm nay" ? shortTime(item.date) : formatDateSep(item.date);
    top.append(title, time);

    const snip = document.createElement("div");
    snip.className = "tg-search-msg-snippet";
    const prefix = item.sender_name && item.chat_type === "group" ? `${item.sender_name}: ` : "";
    const raw = `${prefix}${item.media_label ? item.media_label + " " : ""}${item.text || ""}`.trim();
    appendHighlightedText(snip, raw || "(trống)", query.replace(/^#+/, ""));

    main.append(top, snip);
    row.append(av, main);
    return row;
  }

  function renderMediaSearchGrid(aid, items, query) {
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "tg-search-status";
      p.textContent = "Không tìm thấy kết quả.";
      dialogsListEl.appendChild(p);
      return;
    }
    const grid = document.createElement("div");
    grid.className = "tg-media-grid";
    items.forEach((item) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "tg-media-tile";
      tile.title = `${item.chat_title || "Media"} · ${shortTime(item.date)}`;
      tile.onclick = () => {
        if (query) addSearchHistory(query);
        openMediaLightbox(aid, item.chat_id, item);
      };
      const fallback = document.createElement("div");
      fallback.className = "tg-media-tile-fallback";
      fallback.textContent = item.media_kind === "video" ? "🎬" : "🖼";
      tile.appendChild(fallback);

      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.onload = () => { fallback.hidden = true; };
      img.onerror = () => img.remove();
      img.src = `/api/accounts/${aid}/dialogs/${item.chat_id}/messages/${item.id}/thumb`;
      tile.appendChild(img);

      if (item.chat_title) {
        const ct = document.createElement("span");
        ct.className = "tg-media-tile-chat";
        ct.textContent = item.chat_title;
        tile.appendChild(ct);
      }
      if (item.media_kind === "video") {
        const badge = document.createElement("span");
        badge.className = "tg-media-tile-badge";
        badge.textContent = "▶ Video";
        tile.appendChild(badge);
      }
      grid.appendChild(tile);
    });
    dialogsListEl.appendChild(grid);
  }

  function renderRecentAvatars() {
    const aid = getActiveId();
    if (!searchRecentBar) return;
    searchRecentBar.innerHTML = "";
    const recent = cachedDialogs.slice(0, 10);
    if (!aid || !recent.length) {
      searchRecentBar.hidden = true;
      return;
    }
    recent.forEach((d) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "tg-recent-chip";
      chip.onclick = () => openDialog(d);
      const av = document.createElement("div");
      populateAvatar(av, aid, d.id, d.title, "");
      const lbl = document.createElement("span");
      lbl.className = "tg-recent-name";
      lbl.textContent = d.title;
      chip.append(av, lbl);
      searchRecentBar.appendChild(chip);
    });
  }

  function renderSearchHistory() {
    if (!searchHistoryBar) return;
    const aid = getActiveId();
    const query = (dialogSearchEl?.value || "").trim();
    const history = getSearchHistory(aid);
    searchHistoryBar.innerHTML = "";
    if (!searchFocused || query || !history.length || activeSearchTab === "media" || activeSearchTab === "app") {
      searchHistoryBar.hidden = true;
      return;
    }
    searchHistoryBar.appendChild(createSearchSectionBar("Tìm kiếm gần đây", "Xoá tất cả", clearSearchHistory));
    history.forEach((q) => {
      const row = document.createElement("div");
      row.className = "tg-search-history-row";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tg-search-history-btn";
      btn.textContent = `🕘 ${q}`;
      btn.onclick = () => {
        if (!dialogSearchEl) return;
        dialogSearchEl.value = q;
        searchFocused = true;
        updateSearchUI(true);
      };
      const del = document.createElement("button");
      del.type = "button";
      del.className = "tg-search-history-del";
      del.title = "Xoá mục này";
      del.textContent = "✕";
      del.onclick = () => removeSearchHistoryItem(q);
      row.append(btn, del);
      searchHistoryBar.appendChild(row);
    });
    searchHistoryBar.hidden = false;
  }

  function renderAppTabNotice() {
    if (!dialogsListEl) return;
    dialogsListEl.innerHTML = "";
    const card = document.createElement("div");
    card.className = "tg-search-note-card";
    const t = document.createElement("div");
    t.className = "tg-search-note-title";
    t.textContent = "Tìm kiếm Ứng dụng (Mini App) chưa khả dụng qua Telethon";
    const body = document.createElement("div");
    body.textContent = "Telethon 1.38.1 không cung cấp API tìm Mini App công khai theo từ khoá (bots.GetPopularAppBotsRequest chỉ có offset/limit để liệt kê bot phổ biến, không có tham số q; messages.GetBotAppRequest yêu cầu biết trước username bot và short_name). Bạn vẫn có thể tìm tên bot trực tiếp ở tab Chat.";
    card.append(t, body);
    dialogsListEl.appendChild(card);
  }

  function runRemoteSearch(aid, query, tab, seq) {
    if (!dialogsListEl) return;
    if (tab === "chat") {
      if (query.length < 2) return;
      const globalWrap = document.createElement("div");
      const msgWrap = document.createElement("div");
      globalWrap.appendChild(createSearchSectionBar("Toàn cầu"));
      const gLoad = document.createElement("p");
      gLoad.className = "tg-search-status";
      gLoad.textContent = "Đang tìm kiếm toàn cầu...";
      globalWrap.appendChild(gLoad);

      msgWrap.appendChild(createSearchSectionBar("Tin nhắn"));
      const mLoad = document.createElement("p");
      mLoad.className = "tg-search-status";
      mLoad.textContent = "Đang tìm nội dung tin nhắn...";
      msgWrap.appendChild(mLoad);

      dialogsListEl.append(globalWrap, msgWrap);
      const localIds = new Set(cachedDialogs.map((d) => d.id));

      apiRequest(`/api/accounts/${aid}/search/global?q=${encodeURIComponent(query)}&limit=20`)
        .then((res) => {
          if (seq !== searchReqSeq) return;
          globalWrap.innerHTML = "";
          globalWrap.appendChild(createSearchSectionBar("Toàn cầu"));
          const items = (res.chats || []).filter((c) => !localIds.has(c.id));
          if (!items.length) {
            const p = document.createElement("p");
            p.className = "tg-search-status";
            p.textContent = "Không tìm thấy kết quả toàn cầu.";
            globalWrap.appendChild(p);
            return;
          }
          items.forEach((c) =>
            globalWrap.appendChild(renderDialogRow(aid, c, query, true, () => addSearchHistory(query)))
          );
        })
        .catch((err) => {
          if (seq !== searchReqSeq) return;
          globalWrap.innerHTML = "";
          globalWrap.appendChild(createSearchSectionBar("Toàn cầu"));
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = err.message || "Không thể tìm kiếm toàn cầu.";
          globalWrap.appendChild(p);
        });

      apiRequest(`/api/accounts/${aid}/search/messages?q=${encodeURIComponent(query)}&limit=25`)
        .then((res) => {
          if (seq !== searchReqSeq) return;
          msgWrap.innerHTML = "";
          msgWrap.appendChild(createSearchSectionBar("Tin nhắn"));
          const items = res.messages || [];
          if (!items.length) {
            const p = document.createElement("p");
            p.className = "tg-search-status";
            p.textContent = "Không tìm thấy tin nhắn khớp.";
            msgWrap.appendChild(p);
            return;
          }
          items.forEach((m) => msgWrap.appendChild(renderGlobalMessageRow(aid, m, query)));
        })
        .catch((err) => {
          if (seq !== searchReqSeq) return;
          msgWrap.innerHTML = "";
          msgWrap.appendChild(createSearchSectionBar("Tin nhắn"));
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = err.message || "Không thể tìm tin nhắn.";
          msgWrap.appendChild(p);
        });
      return;
    }

    if (tab === "channel") {
      const globalWrap = document.createElement("div");
      globalWrap.appendChild(createSearchSectionBar("Kênh toàn cầu"));
      const load = document.createElement("p");
      load.className = "tg-search-status";
      load.textContent = "Đang tìm kênh công khai...";
      globalWrap.appendChild(load);
      dialogsListEl.appendChild(globalWrap);
      const localIds = new Set(cachedDialogs.map((d) => d.id));
      apiRequest(`/api/accounts/${aid}/search/global?q=${encodeURIComponent(query)}&limit=25`)
        .then((res) => {
          if (seq !== searchReqSeq) return;
          globalWrap.innerHTML = "";
          globalWrap.appendChild(createSearchSectionBar("Kênh toàn cầu"));
          const items = (res.chats || []).filter((c) => c.type === "channel" && !localIds.has(c.id));
          if (!items.length) {
            const p = document.createElement("p");
            p.className = "tg-search-status";
            p.textContent = "Không tìm thấy kênh phù hợp.";
            globalWrap.appendChild(p);
            return;
          }
          items.forEach((c) =>
            globalWrap.appendChild(renderDialogRow(aid, c, query, true, () => addSearchHistory(query)))
          );
        })
        .catch((err) => {
          if (seq !== searchReqSeq) return;
          globalWrap.innerHTML = "";
          globalWrap.appendChild(createSearchSectionBar("Kênh toàn cầu"));
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = err.message || "Không thể tìm kênh.";
          globalWrap.appendChild(p);
        });
      return;
    }

    if (tab === "post") {
      dialogsListEl.innerHTML = '<p class="tg-search-status">Đang tìm bài viết trong kênh...</p>';
      apiRequest(`/api/accounts/${aid}/search/posts?q=${encodeURIComponent(query)}&limit=25`)
        .then((res) => {
          if (seq !== searchReqSeq) return;
          dialogsListEl.innerHTML = "";
          const items = res.messages || [];
          if (!items.length) {
            dialogsListEl.innerHTML = '<p class="tg-search-status">Không tìm thấy bài viết khớp.</p>';
            return;
          }
          dialogsListEl.appendChild(createSearchSectionBar(query.startsWith("#") ? `Bài viết ${query}` : "Bài viết kênh"));
          items.forEach((m) => dialogsListEl.appendChild(renderGlobalMessageRow(aid, m, query)));
        })
        .catch((err) => {
          if (seq !== searchReqSeq) return;
          dialogsListEl.innerHTML = "";
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = err.message || "Không thể tìm bài viết kênh.";
          dialogsListEl.appendChild(p);
        });
      return;
    }

    if (tab === "media") {
      dialogsListEl.innerHTML = '<p class="tg-search-status">Đang tải ảnh/video...</p>';
      apiRequest(`/api/accounts/${aid}/search/media?q=${encodeURIComponent(query)}&limit=36`)
        .then((res) => {
          if (seq !== searchReqSeq) return;
          dialogsListEl.innerHTML = "";
          renderMediaSearchGrid(aid, res.items || [], query);
        })
        .catch((err) => {
          if (seq !== searchReqSeq) return;
          dialogsListEl.innerHTML = "";
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = err.message || "Không thể tải media.";
          dialogsListEl.appendChild(p);
        });
    }
  }

  function updateSearchUI(immediate) {
    const aid = getActiveId();
    const query = (dialogSearchEl?.value || "").trim();
    clearTimeout(searchDebounceTimer);
    searchReqSeq += 1;
    const seq = searchReqSeq;

    if (btnClearSearch) btnClearSearch.hidden = !query && !searchFocused;
    const inSearch = searchFocused || Boolean(query);

    if (inSearch) {
      if (searchTabsBar) searchTabsBar.hidden = false;
      if (foldersBarEl) foldersBarEl.hidden = true;
    } else {
      if (searchTabsBar) searchTabsBar.hidden = true;
      if (foldersBarEl) foldersBarEl.hidden = false;
    }

    if (searchFocused && !query && activeSearchTab !== "media" && activeSearchTab !== "app" && cachedDialogs.length) {
      renderRecentAvatars();
      if (searchRecentBar) searchRecentBar.hidden = false;
    } else if (searchRecentBar) {
      searchRecentBar.hidden = true;
    }
    renderSearchHistory();

    if (!dialogsListEl) return;

    if (inSearch && activeSearchTab === "app") {
      renderAppTabNotice();
      return;
    }

    if (inSearch && activeSearchTab === "media") {
      if (!aid) {
        dialogsListEl.innerHTML = '<p class="tg-search-status">Chưa chọn tài khoản Telegram.</p>';
        return;
      }
      const delay = immediate ? 0 : 350;
      dialogsListEl.innerHTML = '<p class="tg-search-status">Đang tải ảnh/video...</p>';
      searchDebounceTimer = setTimeout(() => runRemoteSearch(aid, query, "media", seq), delay);
      return;
    }

    if (query) {
      dialogsListEl.innerHTML = "";
      const lower = query.toLowerCase();
      const userNeedle = lower.replace(/^@+/, "");

      if (activeSearchTab === "chat" || activeSearchTab === "channel") {
        const localSource = activeSearchTab === "channel"
          ? cachedDialogs.filter((d) => d.type === "channel")
          : cachedDialogs;
        const matches = localSource.filter((d) =>
          (d.title || "").toLowerCase().includes(lower) ||
          (userNeedle && (d.username || "").toLowerCase().includes(userNeedle))
        ).sort((a, b) => {
          const aPre = (a.title || "").toLowerCase().startsWith(lower) ? 0 : 1;
          const bPre = (b.title || "").toLowerCase().startsWith(lower) ? 0 : 1;
          return aPre - bPre;
        });

        dialogsListEl.appendChild(
          createSearchSectionBar(activeSearchTab === "channel" ? "Kênh của bạn" : "Hội thoại của bạn")
        );
        if (!matches.length) {
          const p = document.createElement("p");
          p.className = "tg-search-status";
          p.textContent = "Không có kết quả trong danh sách hiện tại.";
          dialogsListEl.appendChild(p);
        } else {
          matches.forEach((d) =>
            dialogsListEl.appendChild(renderDialogRow(aid, d, query, true, () => addSearchHistory(query)))
          );
        }
        if (aid && query.length >= 2) {
          const delay = immediate ? 0 : 350;
          searchDebounceTimer = setTimeout(() => {
            if (seq === searchReqSeq) runRemoteSearch(aid, query, activeSearchTab, seq);
          }, delay);
        }
        return;
      }

      if (activeSearchTab === "post") {
        if (!aid) return;
        const delay = immediate ? 0 : 350;
        dialogsListEl.innerHTML = '<p class="tg-search-status">Đang tìm bài viết trong kênh...</p>';
        searchDebounceTimer = setTimeout(() => runRemoteSearch(aid, query, "post", seq), delay);
        return;
      }
      return;
    }

    if (inSearch && activeSearchTab === "post") {
      dialogsListEl.innerHTML = '<p class="tg-search-status">Nhập từ khoá hoặc #hashtag để tìm bài viết trong kênh.</p>';
      return;
    }

    dialogsListEl.innerHTML = "";
    let filteredList = cachedDialogs;
    if (activeSearchTab === "channel" && inSearch) {
      filteredList = cachedDialogs.filter((d) => d.type === "channel");
    } else if (!inSearch && activeFolder) {
      filteredList = cachedDialogs.filter((d) => dialogMatchesFolder(d, activeFolder));
    }
    if (!filteredList.length) {
      dialogsListEl.innerHTML = `<p class="muted" style="padding:14px;margin:0;">${activeFolder ? "Không có hội thoại trong thư mục này." : "Không có hội thoại nào."}</p>`;
      return;
    }
    filteredList.forEach((d) => dialogsListEl.appendChild(renderDialogRow(aid, d, "", false)));
  }

  async function loadDialogs(forFolder) {
    const aid = getActiveId();
    if (!dialogsListEl) return;
    hideAlert(chatAlert);
    if (!aid) {
      cachedDialogs = [];
      dialogsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Vào mục <strong>Hồ sơ</strong> để thêm/chọn tài khoản Telegram.</p>';
      return;
    }
    try {
      const lim = forFolder || activeFolder ? 100 : 40;
      const data = await apiRequest(`/api/accounts/${aid}/dialogs?archived=${showArchived}&limit=${lim}`);
      cachedDialogs = data.dialogs || [];
      updateSearchUI();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  }

  async function openDialog(d, focusMsgId) {
    currentDialog = d;
    replyToMsgId = null;
    if (replyBanner) replyBanner.hidden = true;
    if (chatSearchBar) chatSearchBar.hidden = true;
    if (chatSearchInput) chatSearchInput.value = "";
    if (botCmdPopup) botCmdPopup.hidden = true;
    const btnBotMenuEl = document.getElementById("btn-bot-menu");
    if (btnBotMenuEl) btnBotMenuEl.hidden = true;
    const pinnedBannerWrapEl = document.getElementById("pinned-banner-wrap");
    if (pinnedBannerWrapEl) pinnedBannerWrapEl.hidden = true;
    const botMenuOverlayEl = document.getElementById("bot-menu-overlay");
    if (botMenuOverlayEl) botMenuOverlayEl.hidden = true;
    botCommandsCache = [];
    botCommandsFetchedFor = null;
    botMenuState = { type: "default", text: "", url: "" };
    chatLayout?.classList.add("in-chat");
    tgAppRoot?.classList.add("in-chat");
    if (activeChatTitle) activeChatTitle.textContent = d.title;
    if (activeChatAvatar) {
      populateAvatar(activeChatAvatar, getActiveId(), d.id, d.title, "");
      activeChatAvatar.style.width = "38px";
      activeChatAvatar.style.height = "38px";
      activeChatAvatar.style.fontSize = "14px";
    }
    if (activeChatMeta) activeChatMeta.textContent = `${d.type === "channel" ? "Kênh" : d.type === "group" ? "Nhóm" : "Trực tuyến"}${d.muted ? " · Đã tắt TB" : ""}`;
    const aid = getActiveId();
    if (aid && d.is_bot) {
      loadBotMenuConfig(aid, d.id);
    }
    await loadMessages("", focusMsgId || 0);
  }

  // ===== REUSABLE CONFIRM MODAL (bulk/destructive actions) =====
  const confirmOverlay = document.getElementById("confirm-modal-overlay");
  const confirmTitleEl = document.getElementById("confirm-modal-title");
  const confirmTextEl = document.getElementById("confirm-modal-text");
  const btnConfirmOk = document.getElementById("btn-confirm-ok");
  const btnConfirmCancel = document.getElementById("btn-confirm-cancel");
  let confirmResolver = null;

  function showConfirmModal(opts) {
    return new Promise((resolve) => {
      if (!confirmOverlay) return resolve(window.confirm(opts.text || opts.title || "Xác nhận?"));
      confirmResolver = resolve;
      if (confirmTitleEl) confirmTitleEl.textContent = opts.title || "Xác nhận";
      if (confirmTextEl) confirmTextEl.textContent = opts.text || "";
      if (btnConfirmOk) {
        btnConfirmOk.textContent = opts.okText || "Xác nhận";
        btnConfirmOk.className = opts.danger === false ? "" : "is-danger";
      }
      confirmOverlay.hidden = false;
    });
  }
  function closeConfirmModal(result) {
    if (confirmOverlay) confirmOverlay.hidden = true;
    const fn = confirmResolver;
    confirmResolver = null;
    if (fn) fn(Boolean(result));
  }
  btnConfirmOk?.addEventListener("click", () => closeConfirmModal(true));
  btnConfirmCancel?.addEventListener("click", () => closeConfirmModal(false));
  confirmOverlay?.addEventListener("click", (e) => {
    if (e.target === confirmOverlay) closeConfirmModal(false);
  });

  // ===== MULTI-PIN BANNER & BOTTOM SHEET =====
  const pinnedBannerWrap = document.getElementById("pinned-banner-wrap");
  const pinnedBanner = document.getElementById("pinned-banner");
  const pinnedBannerLabel = document.getElementById("pinned-banner-label");
  const pinnedBannerText = document.getElementById("pinned-banner-text");
  const pinnedSheetOverlay = document.getElementById("pinned-sheet-overlay");
  const pinnedSheetList = document.getElementById("pinned-sheet-list");
  const btnUnpinAll = document.getElementById("btn-unpin-all");
  let activePinnedMsgId = null;
  let activePinnedCount = 0;

  function scrollToMessageId(msgId) {
    if (!messagesListEl || !msgId) return;
    const target = messagesListEl.querySelector(`[data-msg-id="${msgId}"]`);
    if (!target) {
      toast("Tin nhắn nằm ngoài danh sách đang tải.");
      return;
    }
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.remove("is-jump-highlight");
    void target.offsetWidth;
    target.classList.add("is-jump-highlight");
  }

  pinnedBanner?.addEventListener("click", () => {
    if (activePinnedMsgId) scrollToMessageId(activePinnedMsgId);
  });

  function updatePinnedBanner(msgs) {
    if (!pinnedBannerWrap || !pinnedBannerText) return;
    const pinnedMsgs = msgs.filter((m) => m.pinned);
    if (!pinnedMsgs.length) {
      activePinnedMsgId = null;
      activePinnedCount = 0;
      pinnedBannerWrap.hidden = true;
      return;
    }
    const latestPinned = pinnedMsgs[pinnedMsgs.length - 1];
    activePinnedMsgId = latestPinned.id;
    activePinnedCount = pinnedMsgs.length;
    if (pinnedBannerLabel) {
      pinnedBannerLabel.textContent = pinnedMsgs.length > 1
        ? `Tin nhắn đã ghim (${pinnedMsgs.length}+ trong đoạn này)`
        : "Tin nhắn đã ghim";
    }
    const preview = (latestPinned.text || latestPinned.media_label || (latestPinned.poll ? `📊 ${latestPinned.poll.question}` : "Tin nhắn đã ghim"))
      .replace(/\s+/g, " ")
      .trim();
    pinnedBannerText.textContent = preview.slice(0, 90);
    pinnedBannerWrap.hidden = false;
  }

  async function openPinnedSheet() {
    const aid = getActiveId();
    if (!aid || !currentDialog || !pinnedSheetOverlay || !pinnedSheetList) return;
    pinnedSheetList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Đang tải tin đã ghim...</p>';
    if (btnUnpinAll) btnUnpinAll.hidden = true;
    pinnedSheetOverlay.hidden = false;
    try {
      const data = await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/pinned?limit=50`);
      const items = data.messages || [];
      activePinnedCount = items.length;
      pinnedSheetList.innerHTML = "";
      if (!items.length) {
        pinnedSheetList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Chưa có tin nhắn nào được ghim.</p>';
        return;
      }
      if (btnUnpinAll) btnUnpinAll.hidden = false;
      items.forEach((m) => {
        const row = document.createElement("div");
        row.className = "tg-sheet-item";
        const top = document.createElement("div");
        top.className = "tg-sheet-item-top";
        const main = document.createElement("div");
        main.className = "tg-sheet-item-main";
        main.onclick = async () => {
          pinnedSheetOverlay.hidden = true;
          await loadMessages("", m.id);
        };
        const title = document.createElement("div");
        title.className = "tg-sheet-item-title";
        title.textContent = (m.text || m.media_label || (m.poll ? `📊 ${m.poll.question}` : "(trống)")).replace(/\s+/g, " ").slice(0, 140);
        const sub = document.createElement("div");
        sub.className = "tg-sheet-item-sub";
        sub.textContent = `${m.sender_name || (m.out ? "Bạn" : "Tin nhắn")} · #${m.id} · ${shortTime(m.date)}`;
        main.append(title, sub);
        const unpinBtn = document.createElement("button");
        unpinBtn.type = "button";
        unpinBtn.className = "btn btn-sm btn-secondary";
        unpinBtn.textContent = "Bỏ ghim";
        unpinBtn.onclick = async (e) => {
          e.stopPropagation();
          try {
            await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages/${m.id}/pin`, {
              method: "POST", body: { unpin: true },
            });
            await openPinnedSheet();
            await loadMessages();
          } catch (err) {
            showAlert(chatAlert, err.message, true);
          }
        };
        top.append(main, unpinBtn);
        row.appendChild(top);
        pinnedSheetList.appendChild(row);
      });
    } catch (err) {
      pinnedSheetList.innerHTML = "";
      const p = document.createElement("p");
      p.className = "muted";
      p.style.cssText = "padding:16px;margin:0;text-align:center;";
      p.textContent = err.message || "Không tải được tin đã ghim.";
      pinnedSheetList.appendChild(p);
    }
  }
  document.getElementById("btn-open-pinned-list")?.addEventListener("click", openPinnedSheet);
  document.getElementById("btn-open-pinned-menu")?.addEventListener("click", openPinnedSheet);
  document.getElementById("btn-close-pinned-sheet")?.addEventListener("click", () => {
    if (pinnedSheetOverlay) pinnedSheetOverlay.hidden = true;
  });
  pinnedSheetOverlay?.addEventListener("click", (e) => {
    if (e.target === pinnedSheetOverlay) pinnedSheetOverlay.hidden = true;
  });
  btnUnpinAll?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const ok = await showConfirmModal({
      title: "Bỏ ghim tất cả?",
      text: `Bạn sắp bỏ ghim toàn bộ ${activePinnedCount || "tất cả"} tin nhắn trong "${currentDialog.title}".`,
      okText: "Bỏ ghim tất cả",
      danger: true,
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/unpin-all`, { method: "POST" });
      if (pinnedSheetOverlay) pinnedSheetOverlay.hidden = true;
      toast("Đã bỏ ghim tất cả tin nhắn.");
      await loadMessages();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  // ===== INTERACTIVE POLL CARD =====
  function renderPollCard(bubble, aid, chatId, m) {
    const poll = m.poll;
    if (!poll) return false;
    const card = document.createElement("div");
    card.className = "tg-poll-card";
    const q = document.createElement("div");
    q.className = "tg-poll-q";
    q.textContent = poll.question || "Bình chọn";
    const sub = document.createElement("div");
    sub.className = "tg-poll-sub";
    const tags = [];
    if (poll.closed) tags.push("Đã đóng");
    tags.push(poll.public_voters ? "Công khai" : "Ẩn danh");
    if (poll.quiz) tags.push("Trắc nghiệm");
    else if (poll.multiple_choice) tags.push("Chọn nhiều");
    sub.textContent = tags.join(" · ");
    card.append(q, sub);

    const optsWrap = document.createElement("div");
    optsWrap.className = "tg-poll-opts";
    const selected = new Set();
    let submitBtn = null;

    async function doVote(optionsB64) {
      try {
        const res = await apiRequest(`/api/accounts/${aid}/dialogs/${chatId}/messages/${m.id}/vote`, {
          method: "POST", body: { options: optionsB64 },
        });
        if (res && res.poll) m.poll = res.poll;
        await loadMessages();
      } catch (err) {
        showAlert(chatAlert, err.message, true);
      }
    }

    (poll.options || []).forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tg-poll-opt";
      if (opt.chosen) btn.classList.add("is-picked");
      if (poll.show_results && opt.correct) btn.classList.add("is-correct");
      btn.disabled = Boolean(poll.closed || poll.has_voted);

      if (poll.show_results) {
        const bar = document.createElement("span");
        bar.className = "tg-poll-bar";
        bar.style.width = `${Math.max(0, Math.min(100, opt.percent || 0))}%`;
        btn.appendChild(bar);
      }

      const lbl = document.createElement("span");
      lbl.className = "tg-poll-opt-label";
      const mark = opt.chosen ? "✓ " : (poll.show_results && opt.correct ? "★ " : "");
      lbl.textContent = `${mark}${opt.text}`;
      btn.appendChild(lbl);

      if (poll.show_results) {
        const pct = document.createElement("span");
        pct.className = "tg-poll-opt-pct";
        pct.textContent = `${opt.percent}%`;
        btn.appendChild(pct);
      } else {
        btn.onclick = (e) => {
          e.stopPropagation();
          if (poll.multiple_choice) {
            if (selected.has(opt.option_b64)) selected.delete(opt.option_b64);
            else selected.add(opt.option_b64);
            btn.classList.toggle("is-picked", selected.has(opt.option_b64));
            if (submitBtn) submitBtn.hidden = selected.size === 0;
          } else {
            doVote([opt.option_b64]);
          }
        };
      }
      optsWrap.appendChild(btn);
    });
    card.appendChild(optsWrap);

    if (poll.multiple_choice && !poll.show_results) {
      submitBtn = document.createElement("button");
      submitBtn.type = "button";
      submitBtn.className = "btn btn-sm btn-primary btn-full";
      submitBtn.style.marginTop = "8px";
      submitBtn.textContent = "Gửi phiếu";
      submitBtn.hidden = true;
      submitBtn.onclick = (e) => {
        e.stopPropagation();
        if (selected.size) doVote([...selected]);
      };
      card.appendChild(submitBtn);
    }

    if (poll.show_results && poll.solution) {
      const sol = document.createElement("div");
      sol.className = "tg-poll-solution";
      sol.textContent = `Giải thích: ${poll.solution}`;
      card.appendChild(sol);
    }

    const footer = document.createElement("div");
    footer.className = "tg-poll-footer";
    footer.textContent = `${poll.total_voters || 0} lượt bình chọn`;
    card.appendChild(footer);

    bubble.appendChild(card);
    return true;
  }

  // ===== SCHEDULED MESSAGES SHEET & MODAL =====
  const scheduledSheetOverlay = document.getElementById("scheduled-sheet-overlay");
  const scheduledSheetList = document.getElementById("scheduled-sheet-list");
  const scheduleModalOverlay = document.getElementById("schedule-modal-overlay");
  const scheduleModalTitle = document.getElementById("schedule-modal-title");
  const schedTextEl = document.getElementById("sched-text");
  const schedDtEl = document.getElementById("sched-dt");
  let editingScheduledId = null;

  function toDatetimeLocalValue(iso) {
    const d = iso ? new Date(iso) : new Date(Date.now() + 3600 * 1000);
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openScheduleModal(existingMsg) {
    if (!scheduleModalOverlay) return;
    editingScheduledId = existingMsg ? existingMsg.id : null;
    if (scheduleModalTitle) {
      scheduleModalTitle.textContent = existingMsg ? "Sửa tin nhắn đã lên lịch" : "Lên lịch gửi tin nhắn";
    }
    if (schedTextEl) schedTextEl.value = existingMsg ? (existingMsg.text || "") : (msgInput?.value.trim() || "");
    if (schedDtEl) schedDtEl.value = toDatetimeLocalValue(existingMsg?.date || null);
    scheduleModalOverlay.hidden = false;
  }
  document.getElementById("btn-sched-cancel")?.addEventListener("click", () => {
    if (scheduleModalOverlay) scheduleModalOverlay.hidden = true;
  });
  document.getElementById("btn-sched-save")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    const text = (schedTextEl?.value || "").trim();
    const dtVal = schedDtEl?.value || "";
    if (!text) return toast("Vui lòng nhập nội dung tin nhắn.");
    if (!dtVal) return toast("Vui lòng chọn thời gian gửi.");
    const iso = new Date(dtVal).toISOString();
    try {
      if (editingScheduledId) {
        await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/scheduled/${editingScheduledId}`, {
          method: "PATCH", body: { text, schedule_iso: iso },
        });
        toast("Đã cập nhật tin nhắn đã lên lịch.");
      } else {
        await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
          method: "POST", body: { text, reply_to: replyToMsgId, schedule_iso: iso },
        });
        if (msgInput) msgInput.value = "";
        replyToMsgId = null;
        if (replyBanner) replyBanner.hidden = true;
        toast("Đã lên lịch gửi tin nhắn.");
      }
      if (scheduleModalOverlay) scheduleModalOverlay.hidden = true;
      if (scheduledSheetOverlay && !scheduledSheetOverlay.hidden) await openScheduledSheet();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  async function openScheduledSheet() {
    const aid = getActiveId();
    if (!aid || !currentDialog || !scheduledSheetOverlay || !scheduledSheetList) return;
    scheduledSheetList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Đang tải...</p>';
    scheduledSheetOverlay.hidden = false;
    try {
      const data = await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/scheduled`);
      const items = data.messages || [];
      scheduledSheetList.innerHTML = "";
      if (!items.length) {
        scheduledSheetList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Chưa có tin nhắn nào được lên lịch.</p>';
        return;
      }
      items.forEach((m) => {
        const row = document.createElement("div");
        row.className = "tg-sheet-item";
        const title = document.createElement("div");
        title.className = "tg-sheet-item-title";
        title.textContent = m.text || m.media_label || "(trống)";
        const sub = document.createElement("div");
        sub.className = "tg-sheet-item-sub";
        const dt = m.date ? new Date(m.date).toLocaleString("vi-VN") : "";
        sub.textContent = `Gửi lúc: ${dt}`;
        const acts = document.createElement("div");
        acts.className = "tg-sheet-item-acts";

        const bNow = document.createElement("button");
        bNow.type = "button"; bNow.className = "btn btn-sm btn-primary"; bNow.textContent = "Gửi ngay";
        bNow.onclick = async () => {
          try {
            await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/scheduled/${m.id}/send-now`, { method: "POST" });
            toast("Đã gửi tin nhắn ngay.");
            await openScheduledSheet();
            await loadMessages();
          } catch (err) { showAlert(chatAlert, err.message, true); }
        };
        const bEdit = document.createElement("button");
        bEdit.type = "button"; bEdit.className = "btn btn-sm btn-secondary"; bEdit.textContent = "Sửa";
        bEdit.onclick = () => openScheduleModal(m);

        const bDel = document.createElement("button");
        bDel.type = "button"; bDel.className = "btn btn-sm btn-danger"; bDel.textContent = "Xoá";
        bDel.onclick = async () => {
          const ok = await showConfirmModal({
            title: "Xoá tin nhắn đã lên lịch?",
            text: `Tin nhắn sẽ không được gửi vào lúc ${dt}.`,
            okText: "Xoá",
            danger: true,
          });
          if (!ok) return;
          try {
            await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/scheduled/${m.id}`, { method: "DELETE" });
            await openScheduledSheet();
          } catch (err) { showAlert(chatAlert, err.message, true); }
        };
        acts.append(bNow, bEdit, bDel);
        row.append(title, sub, acts);
        scheduledSheetList.appendChild(row);
      });
    } catch (err) {
      scheduledSheetList.innerHTML = "";
      const p = document.createElement("p");
      p.className = "muted"; p.style.cssText = "padding:16px;margin:0;text-align:center;";
      p.textContent = err.message || "Không tải được tin nhắn đã lên lịch.";
      scheduledSheetList.appendChild(p);
    }
  }
  document.getElementById("btn-open-scheduled")?.addEventListener("click", openScheduledSheet);
  document.getElementById("btn-new-scheduled")?.addEventListener("click", () => openScheduleModal(null));
  document.getElementById("btn-close-scheduled-sheet")?.addEventListener("click", () => {
    if (scheduledSheetOverlay) scheduledSheetOverlay.hidden = true;
  });
  scheduledSheetOverlay?.addEventListener("click", (e) => {
    if (e.target === scheduledSheetOverlay) scheduledSheetOverlay.hidden = true;
  });

  // Tokenize text safely into DOM nodes (links, @username, #hashtag) without innerHTML.
  const MSG_ENTITY_RE = /(https?:\/\/[^\s<]+)|(?<![A-Za-z0-9_])@([A-Za-z][A-Za-z0-9_]{3,31})|(?<![\p{L}\p{N}_])#([\p{L}\p{N}_]+)/gu;
  function appendFormattedMessageText(container, text) {
    const src = String(text || "");
    if (!src) return;
    MSG_ENTITY_RE.lastIndex = 0;
    let lastIdx = 0;
    let match;
    while ((match = MSG_ENTITY_RE.exec(src)) !== null) {
      if (match.index > lastIdx) {
        container.appendChild(document.createTextNode(src.slice(lastIdx, match.index)));
      }
      if (match[1]) {
        let url = match[1];
        let trailing = "";
        const trailMatch = url.match(/[.,)!?;:]+$/);
        if (trailMatch) {
          trailing = trailMatch[0];
          url = url.slice(0, -trailing.length);
        }
        const a = document.createElement("a");
        a.className = "tg-msg-link";
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = url;
        a.onclick = (e) => e.stopPropagation();
        container.appendChild(a);
        if (trailing) container.appendChild(document.createTextNode(trailing));
      } else if (match[2]) {
        const uname = match[2];
        const a = document.createElement("a");
        a.className = "tg-msg-mention";
        a.href = "#";
        a.textContent = `@${uname}`;
        a.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const lower = uname.toLowerCase();
          const found = cachedDialogs.find((d) => (d.username || "").toLowerCase() === lower);
          if (found) {
            await openDialog(found);
          } else {
            toast(`Chưa có hội thoại với @${uname} trong danh sách.`);
          }
        };
        container.appendChild(a);
      } else if (match[3]) {
        const span = document.createElement("span");
        span.className = "tg-msg-hashtag";
        span.textContent = `#${match[3]}`;
        container.appendChild(span);
      }
      lastIdx = MSG_ENTITY_RE.lastIndex;
    }
    if (lastIdx < src.length) {
      container.appendChild(document.createTextNode(src.slice(lastIdx)));
    }
  }

  async function loadMessages(search, aroundId) {
    const aid = getActiveId();
    if (!aid || !currentDialog || !messagesListEl) return;
    hideAlert(chatAlert);
    try {
      const q = search ? `&search=${encodeURIComponent(search)}` : "";
      const ar = aroundId ? `&around_id=${encodeURIComponent(aroundId)}` : "";
      const data = await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages?limit=35${q}${ar}`);
      messagesListEl.innerHTML = "";
      const msgs = data.messages || [];
      updatePinnedBanner(msgs);
      if (!msgs.length) {
        messagesListEl.innerHTML = '<div class="tg-empty-chat-pill">Chưa có tin nhắn nào</div>';
        renderBotKeyboard(null);
        return;
      }
      const msgMap = new Map(msgs.map((item) => [item.id, item]));
      const isGroupChat = Boolean(currentDialog.type && currentDialog.type !== "user");
      let lastIncomingKeyboard = null;
      let lastDateLabel = "";
      msgs.forEach((m) => {
        const dLabel = formatDateSep(m.date);
        if (dLabel && dLabel !== lastDateLabel) {
          lastDateLabel = dLabel;
          const sep = document.createElement("div");
          sep.className = "tg-date-sep";
          sep.textContent = dLabel;
          messagesListEl.appendChild(sep);
        }
        const showGroupSender = isGroupChat && !m.out;
        const senderDisplay = m.sender_name || (currentDialog.type === "channel" ? currentDialog.title : "Thành viên");
        const bubble = document.createElement("div");
        bubble.className = `tg-bubble${m.out ? " is-out" : ""}`;
        bubble.dataset.msgId = String(m.id);

        if (showGroupSender) {
          const senderEl = document.createElement("div");
          senderEl.className = `tg-sender-name ${avatarPalette(senderDisplay)}`;
          senderEl.textContent = senderDisplay;
          senderEl.onclick = (e) => {
            e.stopPropagation();
            openSenderInfoModal(aid, currentDialog.id, m);
          };
          bubble.appendChild(senderEl);
        }

        if (m.forwarded_from) {
          const fwdEl = document.createElement("div");
          fwdEl.className = "tg-fwd-label";
          fwdEl.textContent = `Chuyển tiếp từ ${m.forwarded_from}`;
          bubble.appendChild(fwdEl);
        }

        // Chỉ hiện quote nếu tin được trả lời nằm trong batch 35 tin đang tải (tránh gọi API thừa).
        if (m.reply_to_id && msgMap.has(m.reply_to_id)) {
          const quoted = msgMap.get(m.reply_to_id);
          const quoteEl = document.createElement("div");
          quoteEl.className = "tg-reply-quote";
          const qSender = document.createElement("div");
          qSender.className = "tg-reply-quote-sender";
          qSender.textContent = quoted.out ? "Bạn" : (quoted.sender_name || currentDialog.title || "Tin nhắn");
          const qText = document.createElement("div");
          qText.className = "tg-reply-quote-text";
          qText.textContent = (quoted.text || quoted.media_label || "(tin nhắn trống)").replace(/\s+/g, " ").trim();
          quoteEl.append(qSender, qText);
          quoteEl.onclick = (e) => {
            e.stopPropagation();
            scrollToMessageId(m.reply_to_id);
          };
          bubble.appendChild(quoteEl);
        }

        renderMessageBubbleMedia(bubble, aid, currentDialog.id, m);
        const hasPollCard = renderPollCard(bubble, aid, currentDialog.id, m);

        const textDiv = document.createElement("div");
        textDiv.className = "tg-msg-text";
        const prefix = m.pinned ? "📌 " : "";
        const unviewableMedia = !hasPollCard && m.media_label && !VIEWABLE_MEDIA.has(m.media_label) ? `${m.media_label} ` : "";
        const bodyText = `${prefix}${unviewableMedia}${m.text || ""}`.trim();
        if (bodyText) {
          appendFormattedMessageText(textDiv, bodyText);
          bubble.appendChild(textDiv);
        } else if (!m.media_label && !hasPollCard) {
          textDiv.textContent = "(tin nhắn trống)";
          bubble.appendChild(textDiv);
        }

        // ReplyKeyboardMarkup là bàn phím thường trực: chỉ thay thế khi có keyboard mới
        // hoặc xoá khi gặp keyboard_remove=true (KHÔNG xoá khi gặp tin nhắn OUT).
        if (m.keyboard && m.keyboard.length) {
          lastIncomingKeyboard = m.keyboard;
        } else if (m.keyboard_remove) {
          lastIncomingKeyboard = null;
        }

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
        if (m.edited) {
          const ed = document.createElement("span");
          ed.className = "tg-edited-label";
          ed.textContent = "Đã chỉnh sửa";
          meta.appendChild(ed);
        }
        const t = document.createElement("span");
        t.textContent = shortTime(m.date);
        meta.appendChild(t);
        if (m.out) {
          // Giới hạn API: Telethon không cung cấp trạng thái "đối phương đã đọc"
          // theo thời gian thực một cách đơn giản ở luồng tải lịch sử thường,
          // nên chỉ hiện 1 dấu tick xám (đã gửi thành công), không giả lập tick kép.
          const chk = document.createElement("span");
          chk.className = "tg-bubble-checks";
          chk.title = "Đã gửi";
          chk.textContent = "✓";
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

        const inlineEl = buildInlineKeyboard(aid, currentDialog.id, m);
        let msgNode = bubble;
        if (inlineEl) {
          const col = document.createElement("div");
          col.className = `tg-msg-col${m.out ? " is-out" : ""}`;
          col.append(bubble, inlineEl);
          msgNode = col;
        }

        if (showGroupSender) {
          const row = document.createElement("div");
          row.className = "tg-msg-row";
          const av = document.createElement("div");
          populateSenderAvatar(av, aid, currentDialog.id, m.id, senderDisplay, "tg-msg-avatar");
          av.title = senderDisplay;
          av.onclick = (e) => {
            e.stopPropagation();
            openSenderInfoModal(aid, currentDialog.id, m);
          };
          row.append(av, msgNode);
          messagesListEl.appendChild(row);
        } else {
          messagesListEl.appendChild(msgNode);
        }
      });
      if (aroundId) {
        scrollToMessageId(aroundId);
      } else {
        messagesListEl.scrollTop = messagesListEl.scrollHeight;
      }
      renderBotKeyboard(lastIncomingKeyboard);
    } catch (err) {
      showAlert(chatAlert, err.message, true);
      if (messagesListEl) {
        messagesListEl.innerHTML = "";
        const pill = document.createElement("div");
        pill.className = "tg-empty-chat-pill";
        pill.textContent = err.message || "Không tải được tin nhắn.";
        messagesListEl.appendChild(pill);
      }
      renderBotKeyboard(null);
    }
  }

  // InlineKeyboardMarkup (nút gắn liền dưới từng tin nhắn cụ thể)
  function buildInlineKeyboard(aid, chatId, m) {
    const rows = m.inline_keyboard;
    if (!Array.isArray(rows) || !rows.length) return null;
    const wrap = document.createElement("div");
    wrap.className = "tg-inline-kb";
    rows.forEach((row) => {
      if (!Array.isArray(row) || !row.length) return;
      const rowEl = document.createElement("div");
      rowEl.className = "tg-inline-kb-row";
      rowEl.style.gridTemplateColumns = `repeat(${row.length}, minmax(0, 1fr))`;
      row.forEach((btn) => {
        if (!btn || !btn.text) return;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tg-inline-kb-btn";
        b.textContent = btn.text;
        b.title = btn.text;
        if (btn.type === "url") {
          const ext = document.createElement("span");
          ext.className = "tg-inline-kb-ext";
          ext.textContent = "↗";
          b.appendChild(ext);
          b.onclick = (e) => {
            e.stopPropagation();
            if (btn.url && /^https?:\/\//i.test(btn.url)) {
              window.open(btn.url, "_blank", "noopener,noreferrer");
            } else {
              toast("Liên kết không hợp lệ.");
            }
          };
        } else if (btn.type === "callback") {
          b.onclick = async (e) => {
            e.stopPropagation();
            b.disabled = true;
            try {
              const res = await apiRequest(
                `/api/accounts/${aid}/dialogs/${chatId}/messages/${m.id}/callback`,
                { method: "POST", body: { data: btn.data || "" } }
              );
              if (res && res.message) toast(res.message);
              await loadMessages();
            } catch (err) {
              showAlert(chatAlert, err.message, true);
            } finally {
              b.disabled = false;
            }
          };
        } else {
          b.onclick = (e) => {
            e.stopPropagation();
            toast("Chưa hỗ trợ trong phiên bản web");
          };
        }
        rowEl.appendChild(b);
      });
      if (rowEl.childElementCount) wrap.appendChild(rowEl);
    });
    return wrap.childElementCount ? wrap : null;
  }

  // Custom ReplyKeyboardMarkup GRID (giữ nguyên cấu trúc hàng/cột gốc từ bot)
  const botInlineActionEl = document.getElementById("bot-inline-action");
  function renderBotKeyboard(rawRows) {
    if (!botInlineActionEl) return;
    botInlineActionEl.innerHTML = "";
    if (!rawRows || !rawRows.length) {
      botInlineActionEl.hidden = true;
      return;
    }
    // Hỗ trợ cả mảng 2 chiều list[list[str]] (chuẩn mới) lẫn mảng phẳng cũ
    const rows = Array.isArray(rawRows[0]) ? rawRows : [rawRows];
    const gridWrap = document.createElement("div");
    gridWrap.className = "tg-kb-grid";

    rows.forEach((row) => {
      if (!Array.isArray(row) || !row.length) return;
      const cols = Math.min(Math.max(row.length, 1), 3);
      const rowEl = document.createElement("div");
      rowEl.className = "tg-kb-row";
      rowEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

      row.forEach((label) => {
        const text = String(label || "");
        if (!text) return;
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tg-kb-btn";
        b.textContent = text;
        b.title = text;
        b.onclick = async () => {
          const aid = getActiveId();
          if (!aid || !currentDialog) return;
          await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/messages`, {
            method: "POST", body: { text, reply_to: null },
          });
          await loadMessages();
        };
        rowEl.appendChild(b);
      });
      gridWrap.appendChild(rowEl);
    });

    if (!gridWrap.childElementCount) {
      botInlineActionEl.hidden = true;
      return;
    }
    botInlineActionEl.appendChild(gridWrap);
    botInlineActionEl.hidden = false;
  }

  document.getElementById("btn-refresh-dialogs")?.addEventListener("click", loadDialogs);
  dialogSearchEl?.addEventListener("focus", () => {
    searchFocused = true;
    updateSearchUI();
  });
  dialogSearchEl?.addEventListener("input", () => {
    searchFocused = true;
    updateSearchUI();
  });
  dialogSearchEl?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      btnClearSearch?.click();
      dialogSearchEl.blur();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const q = (dialogSearchEl.value || "").trim();
      if (q) addSearchHistory(q);
      searchFocused = true;
      updateSearchUI(true);
    }
  });
  btnClearSearch?.addEventListener("click", () => {
    clearTimeout(searchDebounceTimer);
    searchReqSeq += 1;
    if (dialogSearchEl) dialogSearchEl.value = "";
    searchFocused = false;
    activeSearchTab = "chat";
    searchTabsBar?.querySelectorAll("[data-search-tab]").forEach((t) => {
      t.classList.toggle("active", t.dataset.searchTab === "chat");
    });
    updateSearchUI();
  });
  searchTabsBar?.querySelectorAll("[data-search-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeSearchTab = tab.dataset.searchTab || "chat";
      searchTabsBar.querySelectorAll("[data-search-tab]").forEach((t) => {
        t.classList.toggle("active", t === tab);
      });
      updateSearchUI(true);
    });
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
      msgInput.style.height = "auto";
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
  document.getElementById("btn-schedule-msg")?.addEventListener("click", () => {
    if (!getActiveId() || !currentDialog) return;
    if (attachPanel) attachPanel.hidden = true;
    openScheduleModal(null);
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
      if (profileBigAvatar) {
        populateAvatar(profileBigAvatar, aid, "me", profileBigName?.textContent || "TG", "tg-profile-avatar", Date.now());
      }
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

  // ===== DROPDOWN MENUS (header overflow + per-chat overflow) =====
  function closeAllDropdowns() {
    document.querySelectorAll(".tg-dropdown").forEach((d) => { d.hidden = true; });
  }
  function wireDropdown(btnId, dropdownId) {
    const btn = document.getElementById(btnId);
    const dd = document.getElementById(dropdownId);
    if (!btn || !dd) return;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = dd.hidden;
      closeAllDropdowns();
      dd.hidden = !willOpen;
    });
  }
  wireDropdown("btn-header-menu", "header-dropdown");
  wireDropdown("btn-chat-menu", "chat-dropdown");
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".tg-menu-wrap")) closeAllDropdowns();
  });
  // Auto-close the dropdown after any item inside it is clicked.
  document.querySelectorAll(".tg-dropdown").forEach((dd) => {
    dd.addEventListener("click", (e) => {
      if (e.target.closest(".tg-dropdown-item")) setTimeout(closeAllDropdowns, 0);
    });
  });

  function toast(msg) {
    showAlert(chatAlert, msg, false);
    setTimeout(() => hideAlert(chatAlert), 2500);
  }

  document.getElementById("btn-goto-contacts")?.addEventListener("click", () => switchView("groups"));
  document.getElementById("btn-call-toast")?.addEventListener("click", () => toast("Tính năng gọi thoại/video chưa được hỗ trợ."));
  document.getElementById("btn-money-toast")?.addEventListener("click", () => toast("Ví Telegram Tiền chưa được hỗ trợ."));
  document.getElementById("btn-new-group")?.addEventListener("click", () => {
    switchView("settings");
    const row = document.querySelector('[data-panel="panel-groups-admin"]');
    row?.click();
    setTimeout(() => document.getElementById("new-chat-title")?.focus(), 150);
  });
  document.getElementById("btn-saved-messages")?.addEventListener("click", async () => {
    if (!myProfileId) await loadProfile();
    if (!myProfileId) return toast("Chưa thể xác định tài khoản của bạn.");
    switchView("chats");
    await openDialog({ id: myProfileId, title: "Tin nhắn đã lưu", muted: false, archived: false });
  });

  // ===== CHAT OVERFLOW: search / report / clear history / leave =====
  document.getElementById("btn-search-chat")?.addEventListener("click", () => {
    if (!chatSearchBar) return;
    chatSearchBar.hidden = !chatSearchBar.hidden;
    if (!chatSearchBar.hidden) chatSearchInput?.focus();
  });
  chatSearchInput?.addEventListener("input", () => {
    clearTimeout(window._chatSearchTimer);
    window._chatSearchTimer = setTimeout(() => loadMessages(chatSearchInput.value.trim()), 300);
  });
  document.getElementById("btn-report-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    if (!confirm(`Báo cáo "${currentDialog.title}" vì spam?`)) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/report`, { method: "POST", body: { reason: "spam" } });
      toast("Đã gửi báo cáo.");
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });
  document.getElementById("btn-clear-history")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    if (!confirm(`Xóa toàn bộ lịch sử với "${currentDialog.title}"? Không thể hoàn tác.`)) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/clear-history`, { method: "POST", body: {} });
      await loadMessages();
      toast("Đã xóa lịch sử.");
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });
  document.getElementById("btn-leave-chat")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !currentDialog) return;
    if (!confirm(`Rời khỏi "${currentDialog.title}"?`)) return;
    try {
      await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/leave`, { method: "POST", body: {} });
      chatLayout?.classList.remove("in-chat");
      tgAppRoot?.classList.remove("in-chat");
      currentDialog = null;
      await loadDialogs();
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    }
  });

  // ===== BOT COMMAND AUTOCOMPLETE ("/") & MENU BUTTON / BOTTOM SHEET =====
  const botMenuBtn = document.getElementById("btn-bot-menu");
  const botMenuOverlay = document.getElementById("bot-menu-overlay");
  const botMenuList = document.getElementById("bot-menu-list");
  const botMenuTitle = document.getElementById("bot-menu-title");
  let botCommandsCache = [];
  let botCommandsFetchedFor = null;
  let botMenuState = { type: "default", text: "", url: "" };

  function renderBotMenuButton() {
    if (!botMenuBtn) return;
    if (botMenuState.type === "web_app" && botMenuState.url) {
      botMenuBtn.textContent = botMenuState.text || "Mở App";
      botMenuBtn.title = botMenuState.text || "Mở Web App";
      botMenuBtn.hidden = false;
      return;
    }
    if (botMenuState.type === "commands" && botCommandsCache.length > 0) {
      botMenuBtn.textContent = botMenuState.text || "Menu";
      botMenuBtn.title = "Menu lệnh bot";
      botMenuBtn.hidden = false;
      return;
    }
    botMenuBtn.hidden = true;
  }

  async function loadBotMenuConfig(aid, chatId) {
    try {
      const [menuRes, cmdRes] = await Promise.all([
        apiRequest(`/api/accounts/${aid}/dialogs/${chatId}/menu-button`).catch(() => ({ type: "default", text: "", url: "" })),
        apiRequest(`/api/accounts/${aid}/dialogs/${chatId}/bot-commands`).catch(() => ({ commands: [] })),
      ]);
      if (!currentDialog || currentDialog.id !== chatId) return;
      botCommandsCache = cmdRes.commands || [];
      botCommandsFetchedFor = chatId;
      botMenuState = {
        type: menuRes.type || "default",
        text: menuRes.text || "",
        url: menuRes.url || "",
      };
      renderBotMenuButton();
    } catch (_) {
      if (!currentDialog || currentDialog.id !== chatId) return;
      botMenuState = { type: "default", text: "", url: "" };
      renderBotMenuButton();
    }
  }

  function selectBotCommand(command) {
    if (!msgInput) return;
    msgInput.value = `/${command} `;
    if (botCmdPopup) botCmdPopup.hidden = true;
    if (botMenuOverlay) botMenuOverlay.hidden = true;
    msgInput.focus();
  }

  async function ensureBotCommands() {
    const aid = getActiveId();
    if (!aid || !currentDialog) return [];
    if (botCommandsFetchedFor === currentDialog.id) return botCommandsCache;
    try {
      const data = await apiRequest(`/api/accounts/${aid}/dialogs/${currentDialog.id}/bot-commands`);
      botCommandsCache = data.commands || [];
      botCommandsFetchedFor = currentDialog.id;
    } catch (_) {
      botCommandsCache = [];
    }
    return botCommandsCache;
  }

  botMenuBtn?.addEventListener("click", async () => {
    if (!currentDialog) return;
    // Giải pháp đơn giản hoá thay vì nhúng Telegram Mini App WebView SDK đầy đủ:
    // mở URL của Web App trong tab trình duyệt mới.
    if (botMenuState.type === "web_app" && botMenuState.url) {
      if (/^https?:\/\//i.test(botMenuState.url)) {
        window.open(botMenuState.url, "_blank", "noopener,noreferrer");
      } else {
        toast("URL Web App không hợp lệ.");
      }
      return;
    }
    if (botMenuState.type !== "commands" || !botMenuOverlay || !botMenuList) return;
    if (botMenuTitle) botMenuTitle.textContent = currentDialog.title || "Menu lệnh bot";
    botMenuList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Đang tải lệnh...</p>';
    botMenuOverlay.hidden = false;
    const cmds = await ensureBotCommands();
    botMenuList.innerHTML = "";
    if (!cmds.length) {
      botMenuList.innerHTML = '<p class="muted" style="padding:16px;margin:0;text-align:center;">Bot này chưa khai báo danh sách lệnh.</p>';
      return;
    }
    cmds.forEach((c) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tg-bot-cmd-row";
      const nameSpan = document.createElement("span");
      nameSpan.className = "tg-bot-cmd-name";
      nameSpan.textContent = `/${c.command}`;
      const descSpan = document.createElement("span");
      descSpan.className = "tg-bot-cmd-desc";
      descSpan.textContent = c.description || "";
      row.append(nameSpan, descSpan);
      row.onclick = () => selectBotCommand(c.command);
      botMenuList.appendChild(row);
    });
  });
  document.getElementById("btn-close-bot-menu")?.addEventListener("click", () => {
    if (botMenuOverlay) botMenuOverlay.hidden = true;
  });
  botMenuOverlay?.addEventListener("click", (e) => {
    if (e.target === botMenuOverlay) botMenuOverlay.hidden = true;
  });

  msgInput?.addEventListener("input", async () => {
    msgInput.style.height = "auto";
    msgInput.style.height = Math.min(msgInput.scrollHeight, 110) + "px";
    const v = msgInput.value;
    if (!botCmdPopup) return;
    if (!v.startsWith("/")) { botCmdPopup.hidden = true; return; }
    const cmds = await ensureBotCommands();
    if (!cmds.length) { botCmdPopup.hidden = true; return; }
    const needle = v.slice(1).toLowerCase();
    const matches = cmds.filter((c) => c.command.toLowerCase().startsWith(needle));
    if (!matches.length) { botCmdPopup.hidden = true; return; }
    botCmdPopup.innerHTML = "";
    matches.forEach((c) => {
      const row = document.createElement("div");
      row.className = "tg-cmd-item";
      const cmdSpan = document.createElement("span");
      cmdSpan.className = "cmd";
      cmdSpan.textContent = `/${c.command}`;
      const descSpan = document.createElement("span");
      descSpan.className = "desc";
      descSpan.textContent = c.description || "";
      row.append(cmdSpan, descSpan);
      row.onclick = () => selectBotCommand(c.command);
      botCmdPopup.appendChild(row);
    });
    botCmdPopup.hidden = false;
  });
  msgInput?.addEventListener("blur", () => {
    setTimeout(() => { if (botCmdPopup) botCmdPopup.hidden = true; }, 150);
  });

  // ===== DANH BẠ (Contacts) =====
  const contactsListEl = document.getElementById("contacts-list");
  const contactsAlert = document.getElementById("contacts-alert");
  const contactsSearchEl = document.getElementById("contacts-search");
  let allContacts = [];

  function renderContacts(list) {
    if (!contactsListEl) return;
    contactsListEl.innerHTML = "";
    if (!list.length) {
      contactsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Không có liên hệ nào.</p>';
      return;
    }
    list.forEach((c) => {
      const row = document.createElement("div");
      row.className = "tg-contact-row";
      row.onclick = async () => {
        if (!c.id) return;
        switchView("chats");
        await openDialog({ id: c.id, title: c.name, type: "user", muted: false, archived: false });
      };
      const av = document.createElement("div");
      populateAvatar(av, getActiveId(), c.id, c.name, "");
      av.style.width = "44px";
      av.style.height = "44px";
      av.style.fontSize = "15px";
      const main = document.createElement("div");
      main.className = "tg-contact-main";
      const name = document.createElement("div");
      name.className = "tg-dialog-title";
      name.textContent = c.name;
      const sub = document.createElement("div");
      sub.className = "tg-contact-sub";
      sub.style.color = c.is_online ? "var(--tg-blue)" : "";
      sub.textContent = c.username ? `@${c.username} · ${c.status_label}` : c.status_label;
      main.append(name, sub);
      row.append(av, main);
      contactsListEl.appendChild(row);
    });
  }

  async function loadContacts() {
    const aid = getActiveId();
    if (!contactsListEl) return;
    hideAlert(contactsAlert);
    if (!aid) {
      contactsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Vào mục <strong>Hồ sơ</strong> để thêm/chọn tài khoản Telegram.</p>';
      return;
    }
    contactsListEl.innerHTML = '<p class="muted" style="padding:14px;margin:0;">Đang tải danh bạ...</p>';
    try {
      const data = await apiRequest(`/api/accounts/${aid}/contacts`);
      allContacts = data.contacts || [];
      renderContacts(allContacts);
    } catch (err) {
      showAlert(contactsAlert, err.message, true);
      contactsListEl.innerHTML = "";
    }
  }
  contactsSearchEl?.addEventListener("input", () => {
    const needle = contactsSearchEl.value.trim().toLowerCase();
    if (!needle) return renderContacts(allContacts);
    renderContacts(allContacts.filter((c) => c.name.toLowerCase().includes(needle) || c.username.toLowerCase().includes(needle)));
  });
  document.getElementById("btn-contacts-invite")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid) return;
    const phone = prompt("Số điện thoại người bạn muốn mời (kèm mã quốc gia):");
    if (!phone) return;
    const name = prompt("Tên hiển thị:", phone) || phone;
    try {
      await apiRequest(`/api/accounts/${aid}/contacts`, { method: "POST", body: { phone, first_name: name } });
      showAlert(contactsAlert, "Đã thêm vào danh bạ.", false);
      await loadContacts();
    } catch (err) {
      showAlert(contactsAlert, err.message, true);
    }
  });
  document.getElementById("btn-contacts-calls")?.addEventListener("click", () => {
    showAlert(contactsAlert, "Lịch sử cuộc gọi chưa được hỗ trợ (Telegram API không cung cấp qua Telethon).", true);
  });

  // ===== NESTED SETTINGS LIST (expand/collapse) =====
  document.querySelectorAll(".tg-settings-row[data-panel]").forEach((row) => {
    row.addEventListener("click", () => {
      const panel = document.getElementById(row.dataset.panel);
      if (!panel) return;
      const willOpen = panel.hidden;
      document.querySelectorAll(".tg-settings-panel").forEach((p) => { p.hidden = true; });
      panel.hidden = !willOpen;
      if (!panel.hidden) {
        if (row.dataset.panel === "panel-groups-admin") loadManagedChats();
        if (row.dataset.panel === "panel-privacy") loadSessions();
      }
    });
  });

  // ===== SECURITY BANNER (new-login detection) & BIRTHDAY BANNER =====
  const securityBanner = document.getElementById("security-banner");
  const securityBannerText = document.getElementById("security-banner-text");
  const birthdayBanner = document.getElementById("birthday-banner");
  let pendingNewSessionHash = null;

  function knownSessionsKey(aid) { return `tgm_known_sessions_${aid}`; }
  async function checkNewSessions() {
    const aid = getActiveId();
    if (!aid || !securityBanner) return;
    try {
      const data = await apiRequest(`/api/accounts/${aid}/settings/sessions`);
      const sessions = data.sessions || [];
      const knownRaw = localStorage.getItem(knownSessionsKey(aid));
      if (knownRaw === null) {
        // Lần đầu: ghi nhận toàn bộ phiên hiện có là "đã biết", không cảnh báo hồi tố.
        localStorage.setItem(knownSessionsKey(aid), JSON.stringify(sessions.map((s) => s.hash)));
        return;
      }
      const known = new Set(JSON.parse(knownRaw));
      const unknown = sessions.find((s) => !s.current && !known.has(s.hash));
      if (unknown) {
        pendingNewSessionHash = unknown.hash;
        securityBannerText.textContent = `Chúng tôi phát hiện đăng nhập mới từ ${unknown.device_model || "thiết bị lạ"}${unknown.country ? ", " + unknown.country : ""}. Có phải bạn không?`;
        securityBanner.hidden = false;
      }
    } catch (_) {}
  }
  document.getElementById("btn-security-yes")?.addEventListener("click", () => {
    const aid = getActiveId();
    if (aid && pendingNewSessionHash) {
      const known = new Set(JSON.parse(localStorage.getItem(knownSessionsKey(aid)) || "[]"));
      known.add(pendingNewSessionHash);
      localStorage.setItem(knownSessionsKey(aid), JSON.stringify([...known]));
    }
    pendingNewSessionHash = null;
    securityBanner.hidden = true;
  });
  document.getElementById("btn-security-no")?.addEventListener("click", async () => {
    const aid = getActiveId();
    if (!aid || !pendingNewSessionHash) { securityBanner.hidden = true; return; }
    try {
      await apiRequest(`/api/accounts/${aid}/settings/sessions/${pendingNewSessionHash}`, { method: "DELETE" });
      const known = new Set(JSON.parse(localStorage.getItem(knownSessionsKey(aid)) || "[]"));
      known.add(pendingNewSessionHash);
      localStorage.setItem(knownSessionsKey(aid), JSON.stringify([...known]));
      toast("Đã ngắt phiên lạ. Hãy đổi mật khẩu 2FA nếu nghi ngờ bị lộ tài khoản.");
    } catch (err) {
      showAlert(chatAlert, err.message, true);
    } finally {
      pendingNewSessionHash = null;
      securityBanner.hidden = true;
    }
  });
  document.getElementById("btn-close-birthday")?.addEventListener("click", () => {
    localStorage.setItem("tgm_birthday_dismissed", "1");
    if (birthdayBanner) birthdayBanner.hidden = true;
  });
  if (birthdayBanner && !localStorage.getItem("tgm_birthday_dismissed")) birthdayBanner.hidden = false;

  // ===== PHONE RECONFIRM MODAL ("+84... vẫn là số của bạn?") =====
  const phoneReconfirmOverlay = document.getElementById("phone-reconfirm-overlay");
  const phoneReconfirmTitle = document.getElementById("phone-reconfirm-title");
  function phoneReconfirmKey(aid) { return `tgm_phone_confirmed_${aid}`; }
  async function maybeShowPhoneReconfirm() {
    const aid = getActiveId();
    if (!aid || !phoneReconfirmOverlay) return;
    if (localStorage.getItem(phoneReconfirmKey(aid))) return;
    try {
      const data = await apiRequest("/api/accounts");
      const acc = (data.accounts || []).find((a) => a.id === aid);
      if (!acc) return;
      phoneReconfirmTitle.textContent = `${acc.phone_masked} vẫn là số của bạn?`;
      phoneReconfirmOverlay.hidden = false;
    } catch (_) {}
  }
  document.getElementById("btn-phone-yes")?.addEventListener("click", () => {
    const aid = getActiveId();
    if (aid) localStorage.setItem(phoneReconfirmKey(aid), "1");
    phoneReconfirmOverlay.hidden = true;
  });
  document.getElementById("btn-phone-no")?.addEventListener("click", () => {
    const aid = getActiveId();
    if (aid) localStorage.setItem(phoneReconfirmKey(aid), "1");
    phoneReconfirmOverlay.hidden = true;
    switchView("settings");
    document.querySelector('[data-panel="panel-privacy"]')?.click();
  });

  // ===== PROFILE HEAD (Hồ sơ) + "my" tg_user_id cho Tin nhắn đã lưu =====
  let myProfileId = null;
  const profileBigAvatar = document.getElementById("profile-big-avatar");
  const profileBigName = document.getElementById("profile-big-name");
  document.getElementById("btn-quick-photo")?.addEventListener("click", () => {
    switchView("settings");
    document.querySelector('[data-panel="panel-account"]')?.click();
    setTimeout(() => document.getElementById("avatar-file")?.focus(), 150);
  });
  document.getElementById("btn-quick-edit")?.addEventListener("click", () => {
    switchView("settings");
    document.querySelector('[data-panel="panel-account"]')?.click();
    setTimeout(() => document.getElementById("pf-first")?.focus(), 150);
  });
  document.getElementById("btn-quick-settings")?.addEventListener("click", () => switchView("settings"));

  loadProfile = async function patchedLoadProfile() {
    const aid = getActiveId();
    if (!aid) return;
    try {
      const p = await apiRequest(`/api/accounts/${aid}/settings/profile`);
      myProfileId = p.id || myProfileId;
      document.getElementById("pf-first").value = p.first_name || "";
      document.getElementById("pf-last").value = p.last_name || "";
      document.getElementById("pf-about").value = p.about || "";
      const uEl = document.getElementById("pf-username");
      if (uEl) uEl.value = p.username || "";
      const fullName = `${p.first_name || ""} ${p.last_name || ""}`.trim() || "Tài khoản Telegram";
      if (profileBigName) profileBigName.textContent = fullName;
      if (profileBigAvatar) {
        populateAvatar(profileBigAvatar, aid, "me", fullName, "tg-profile-avatar");
      }
      checkNewSessions();
    } catch (_) {}
  };

  // Init
  loadAccounts().then((accounts) => {
    loadDialogs();
    loadFolders();
    if (accounts.length) loadProfile();
  });
})();
