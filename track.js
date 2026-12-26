(() => {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const inr = (v) => `₹${Number(v || 0).toFixed(2)}`;
  const fmtTime = (dt) => {
    if (!dt) return "";
    try { return new Date(dt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }); }
    catch { return ""; }
  };
  const fmtDate = (dt) => {
    if (!dt) return "";
    try { return new Date(dt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); }
    catch { return ""; }
  };

  const params = new URLSearchParams(window.location.search);
  let restId = params.get("r") || "";
  let tableId = params.get("t") || "";
  let qrCode = params.get("code") || "";
  let orderId = params.get("order_id") || "";
  let trackingToken = params.get("tracking_token") || "";
  let phone = params.get("phone") || "";

  function loadGuestSession() {
    try { return JSON.parse(localStorage.getItem("ipos_guest_session") || "null"); } catch { return null; }
  }
  function saveGuestSession(sess) {
    try { localStorage.setItem("ipos_guest_session", JSON.stringify(sess)); } catch {}
  }
  function loadLoyaltyLink() {
    try { return JSON.parse(localStorage.getItem("ipos_my_loyalty_card") || "null"); } catch { return null; }
  }

  let guest = loadGuestSession();
  if (!restId && guest?.restaurant_id) restId = String(guest.restaurant_id);
  if (!tableId && guest?.table_id) tableId = String(guest.table_id);
  if (!qrCode && guest?.code) qrCode = String(guest.code);
  if (!phone && guest?.phone) phone = String(guest.phone);

  if (!orderId && tableId) {
    try {
      const savedOrder = JSON.parse(localStorage.getItem(`ipos_order_${tableId}`) || "null");
      if (savedOrder?.order_id && savedOrder?.tracking_token) {
        orderId = String(savedOrder.order_id);
        trackingToken = String(savedOrder.tracking_token);
      }
    } catch {}
  }

  // Theme setup synced with menu & card
  const savedTheme = localStorage.getItem("ipos_theme") === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", savedTheme);
  const themeBtn = document.getElementById("trackThemeBtn");
  const syncThemeIcon = () => {
    const cur = document.documentElement.getAttribute("data-theme");
    if (themeBtn) themeBtn.textContent = cur === "dark" ? "☀️" : "🌙";
  };
  syncThemeIcon();
  themeBtn?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("ipos_theme", next);
    syncThemeIcon();
  });

  function updateBottomLinks() {
    const menuQs = new URLSearchParams();
    if (restId) menuQs.set("r", restId);
    if (tableId) menuQs.set("t", tableId);
    if (qrCode) menuQs.set("code", qrCode);
    const qsStr = menuQs.toString();
    const menuEl = document.getElementById("navMenuLink");
    if (menuEl) menuEl.href = qsStr ? `/menu.html?${qsStr}` : "/menu.html";

    const card = loadLoyaltyLink();
    const rewEl = document.getElementById("navRewardsLink");
    if (rewEl) {
      if (card?.c && card?.t) {
        rewEl.href = `/card.html?c=${encodeURIComponent(card.c)}&t=${encodeURIComponent(card.t)}`;
      } else {
        rewEl.href = `/card.html${restId ? `?r=${encodeURIComponent(restId)}` : ""}`;
      }
    }
    const accLbl = document.getElementById("navAccountLbl");
    if (accLbl) accLbl.textContent = guest?.name ? guest.name.split(" ")[0].slice(0, 10) : "Sign In";
  }
  updateBottomLinks();

  let pollTimer = null;
  let lastPayload = null;
  let showAccountModal = false;

  function renderGuestSignIn(root, reasonMsg = "") {
    root.innerHTML = `
      <div class="card">
        <h2 style="font-family:'Outfit',sans-serif;font-size:19px;">👤 Sign In to Track Your Orders</h2>
        <p style="font-size:13px;color:var(--text2);margin-top:6px;line-height:1.45;">
          Enter your <strong>Name</strong> and <strong>Mobile Number (Mandatory)</strong> to view live kitchen progress, add items to your running table session, or see your full bill &amp; order history.
        </p>
        ${reasonMsg ? `<div style="margin-top:10px;padding:9px 11px;border-radius:10px;background:rgba(220,38,38,0.1);color:var(--danger);font-size:12.5px;font-weight:600;">${esc(reasonMsg)}</div>` : ""}
        <form id="trackLoginForm" style="margin-top:8px;">
          <input type="text" id="tlName" class="inp" required minlength="2" placeholder="Full Name *" value="${esc(guest?.name || "")}">
          <input type="tel" id="tlPhone" class="inp" required minlength="7" placeholder="10-Digit Mobile Number *" value="${esc(phone || guest?.phone || "")}">
          <button type="submit" id="tlSubmit" class="cta-btn">🔍 View Live Orders &amp; History</button>
        </form>
        ${tableId && qrCode ? `<a href="/menu.html?${new URLSearchParams({ ...(restId ? { r: restId } : {}), t: tableId, code: qrCode }).toString()}" class="cta-btn sec" style="margin-top:8px;">🍲 Back to Table Menu</a>` : ""}
      </div>
    `;

    document.getElementById("trackLoginForm").onsubmit = async (e) => {
      e.preventDefault();
      const nameVal = document.getElementById("tlName").value.trim();
      const phoneVal = document.getElementById("tlPhone").value.trim();
      const btn = document.getElementById("tlSubmit");
      btn.disabled = true;
      btn.textContent = "Checking your session...";
      try {
        const res = await fetch("/api/orders?action=public-guest-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurant_id: Number(restId || 1),
            table_id: tableId ? Number(tableId) : null,
            qr_token: qrCode || null,
            customer_name: nameVal,
            customer_phone: phoneVal
          })
        });
        const d = await res.json();
        if (!res.ok || !d.success) throw new Error(d.error || "Sign in failed");

        guest = {
          id: d.guest.id,
          name: d.guest.name,
          phone: d.guest.phone,
          restaurant_id: Number(restId || 1),
          table_id: tableId ? Number(tableId) : null,
          code: qrCode || null,
          updated_at: Date.now()
        };
        saveGuestSession(guest);
        phone = guest.phone;
        if (d.loyalty_card?.card_code && d.loyalty_card?.card_token) {
          localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: d.loyalty_card.card_code, t: d.loyalty_card.card_token }));
        }
        if (d.active_order?.id && d.active_order?.tracking_token) {
          orderId = String(d.active_order.id);
          trackingToken = String(d.active_order.tracking_token);
        }
        showAccountModal = false;
        updateBottomLinks();
        await fetchAndRender();
      } catch (err) {
        renderGuestSignIn(root, err.message);
      }
    };
  }

  function renderTracker(data) {
    const root = document.getElementById("trackRoot");
    if (!root) return;
    lastPayload = data;

    const rest = data.restaurant;
    const ord = data.order;
    const rounds = Array.isArray(data.rounds) ? data.rounds : [];
    const history = Array.isArray(data.table_history) ? data.table_history : [];

    document.getElementById("trackRestName").textContent = rest?.name || "Live Order Tracker";
    const subParts = [];
    if (ord?.table_code || data.table?.table_code) subParts.push(`Table ${ord?.table_code || data.table?.table_code}`);
    if (guest?.name || ord?.customer_name) subParts.push(`${guest?.name || ord?.customer_name} (${guest?.phone || ord?.customer_phone || phone || ""})`);
    document.getElementById("trackSub").textContent = subParts.join(" · ") || "Every round & table bill history";

    const menuHref = (() => {
      const qs = new URLSearchParams();
      if (rest?.id || restId) qs.set("r", rest?.id || restId);
      if (tableId) qs.set("t", tableId);
      if (qrCode) qs.set("code", qrCode);
      return `/menu.html${qs.toString() ? `?${qs.toString()}` : ""}`;
    })();

    const isSettled = !ord || ord.status === "completed" || ord.payment_status === "paid" || ord.status === "cancelled";

    const stepNames = ["Ordered", "Reviewed", "Cooking", "Ready", "Served"];

    const roundsHtml = rounds.length
      ? rounds.map((rnd) => {
          const step = Number(rnd.stage_step || 0);
          return `
            <div class="round-card">
              <div class="round-head">
                <div>
                  <div class="round-title">
                    Order Round #${rnd.round_no || 1}
                    ${rnd.kot_number ? `<span class="badge muted" style="margin-left:4px;">${esc(rnd.kot_number)}</span>` : ""}
                  </div>
                  <div class="round-time">
                    ${rnd.created_at ? `Placed ${fmtTime(rnd.created_at)}` : ""}
                    ${rnd.ready_at ? ` · Ready ${fmtTime(rnd.ready_at)}` : ""}
                    ${rnd.served_at ? ` · Served ${fmtTime(rnd.served_at)}` : ""}
                  </div>
                </div>
                <span class="badge ${step >= 4 ? "done" : step === 0 ? "muted" : "live"}">
                  ${step >= 1 && step < 5 ? `<span class="live-dot"></span>` : ""}
                  ${esc(rnd.stage_label || "Processing")}
                </span>
              </div>

              ${step > 0 ? `
                <div class="steps-track">
                  ${stepNames.map((lbl, idx) => {
                    const sIdx = idx + 1;
                    const cls = sIdx < step ? "done" : sIdx === step ? (step === 5 ? "done" : "active") : "";
                    return `<div class="step-cell ${cls}"><div class="step-bar"></div><div class="step-lbl">${lbl}</div></div>`;
                  }).join("")}
                </div>
              ` : ""}

              <div>
                ${(rnd.items || []).map((it) => `
                  <div class="item-line">
                    <div>
                      <strong>${esc(it.item_name)}</strong>
                      <span style="color:var(--text3);"> × ${it.quantity}</span>
                      ${it.variant && it.variant !== "Regular" ? `<span style="color:var(--text3);font-size:11.5px;"> (${esc(it.variant)})</span>` : ""}
                      ${it.review_state === "rejected" ? `<div style="font-size:11px;color:var(--danger);">Declined / Unavailable</div>` : ""}
                    </div>
                    <strong style="color:${it.review_state === "rejected" ? "var(--danger)" : "var(--text1)"};">${it.review_state === "rejected" ? "Cancelled" : inr(it.line_total)}</strong>
                  </div>
                `).join("")}
              </div>

              ${Number(rnd.round_total || 0) > 0 ? `
                <div style="display:flex;justify-content:space-between;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12.5px;color:var(--text2);">
                  <span>Round Subtotal</span>
                  <strong>${inr(rnd.round_total)}</strong>
                </div>
              ` : ""}
            </div>
          `;
        }).join("")
      : `<div class="card" style="text-align:center;color:var(--text3);">No active dish rounds right now. Tap below to browse the menu!</div>`;

    const historyHtml = history.map((h) => {
      const activeFocus = ord && Number(h.id) === Number(ord.id);
      const badgeCls = h.status === "completed" || h.payment_status === "paid" ? "done" : h.status === "cancelled" ? "muted" : "live";
      const statusTxt = h.status === "completed" || h.payment_status === "paid"
        ? `Paid${h.bill_number ? ` · ${h.bill_number}` : ""}`
        : h.status === "cancelled" ? "Cancelled" : "Active Session";
      return `
        <div class="hist-item ${activeFocus ? "selected" : ""}" data-oid="${h.id}" data-otok="${esc(h.tracking_token || "")}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${esc(h.order_number)} ${h.table_code ? `· Table ${esc(h.table_code)}` : ""}</strong>
            <span class="badge ${badgeCls}">${esc(statusTxt)}</span>
          </div>
          <div style="font-size:12px;color:var(--text2);margin-top:4px;">
            ${esc(h.items_summary || "Dishes pending confirmation")}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;font-size:11.5px;color:var(--text3);">
            <span>${esc(h.customer_name || "")} · ${fmtDate(h.created_at)}</span>
            <strong style="color:var(--text1);">${inr(h.grand_total)}</strong>
          </div>
        </div>
      `;
    }).join("");

    root.innerHTML = `
      ${ord ? `
        <div class="card hero-card ${isSettled ? "settled" : ""}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:12px;font-weight:700;color:var(--text3);">
                ${isSettled ? "SESSION COMPLETED" : "ACTIVE TABLE SESSION UNTIL BILLING"}
              </div>
              <h2 style="font-family:'Outfit',sans-serif;font-size:21px;margin-top:2px;">
                ${esc(ord.order_number)} ${ord.table_code ? `· Table ${esc(ord.table_code)}` : ""}
              </h2>
            </div>
            <div style="text-align:right;">
              <div style="font-size:11.5px;color:var(--text3);">Running Total (incl. GST)</div>
              <div style="font-family:'Outfit',sans-serif;font-size:22px;font-weight:800;color:var(--gold);">${inr(ord.grand_total)}</div>
            </div>
          </div>
          <p style="font-size:12.5px;color:var(--text2);margin-top:8px;">
            ${isSettled
              ? "✅ Thank you for dining with us! This table bill is settled. Start a new round anytime from the menu."
              : "🍽️ Your dining session stays active until the cashier settles the bill. You can keep adding new rounds anytime — each round is tracked live below."}
          </p>
          <a href="${esc(menuHref)}" class="cta-btn ${isSettled ? "gold" : ""}">
            ${isSettled ? "🍲 Order Again from Menu" : "➕ Add More Dishes to This Table"}
          </a>
        </div>
      ` : `
        <div class="card" style="text-align:center;">
          <h2 style="font-family:'Outfit',sans-serif;font-size:19px;">👋 Ready to Order${guest?.name ? `, ${esc(guest.name.split(" ")[0])}` : ""}!</h2>
          <p style="font-size:13px;color:var(--text2);margin-top:6px;">You don't have an open dining session right now. Browse the menu to place your order.</p>
          <a href="${esc(menuHref)}" class="cta-btn">🍲 Open Menu</a>
        </div>
      `}

      ${roundsHtml}

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <h3 style="font-family:'Outfit',sans-serif;font-size:16px;">📜 Table &amp; Guest Order History (${history.length})</h3>
          <button type="button" id="switchGuestBtn" class="pill-btn" style="font-size:11px;">Switch Guest / Logout</button>
        </div>
        ${historyHtml || `<p style="font-size:12.5px;color:var(--text3);margin-top:8px;">No past or active orders found yet for this table/phone.</p>`}
      </div>
    `;

    root.querySelectorAll(".hist-item").forEach((el) => {
      el.addEventListener("click", () => {
        const nextOid = el.dataset.oid;
        const nextTok = el.dataset.otok;
        if (nextOid && nextTok) {
          orderId = nextOid;
          trackingToken = nextTok;
          fetchAndRender();
        }
      });
    });

    document.getElementById("switchGuestBtn")?.addEventListener("click", () => {
      localStorage.removeItem("ipos_guest_session");
      guest = null;
      orderId = "";
      trackingToken = "";
      phone = "";
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      updateBottomLinks();
      renderGuestSignIn(root);
    });
  }

  async function fetchAndRender() {
    const root = document.getElementById("trackRoot");
    if (!orderId && !(tableId && qrCode) && (!phone || phone.replace(/\D/g, "").length < 7)) {
      renderGuestSignIn(root);
      return;
    }

    try {
      const qs = new URLSearchParams({ action: "public-order-status" });
      if (orderId && trackingToken) {
        qs.set("order_id", orderId);
        qs.set("tracking_token", trackingToken);
      }
      if (tableId && qrCode) {
        qs.set("t", tableId);
        qs.set("code", qrCode);
      }
      if (phone) qs.set("phone", phone);
      if (restId) qs.set("r", restId);

      const res = await fetch(`/api/orders?${qs.toString()}`);
      const d = await res.json();
      if (!res.ok || !d.success) throw new Error(d.error || "Could not load order status");

      renderTracker(d);

      if (d.order && d.order.status === "open") {
        if (!pollTimer) pollTimer = setInterval(fetchAndRender, 5000);
      } else if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    } catch (err) {
      root.innerHTML = `<div class="card" style="text-align:center;color:var(--danger);">${esc(err.message)}</div>`;
      setTimeout(() => renderGuestSignIn(root, err.message), 800);
    }
  }

  document.getElementById("trackRefreshBtn")?.addEventListener("click", fetchAndRender);
  document.getElementById("navAccountBtn")?.addEventListener("click", () => {
    const root = document.getElementById("trackRoot");
    showAccountModal = !showAccountModal;
    if (showAccountModal) renderGuestSignIn(root);
    else fetchAndRender();
  });

  fetchAndRender();
})();
