(function () {
  const esc = (s) => {
    const d = document.createElement("div");
    d.textContent = String(s ?? "");
    return d.innerHTML;
  };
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

  const urlParams = new URLSearchParams(window.location.search);
  const paramRest = urlParams.get("r") || urlParams.get("slug") || "";
  const paramTableId = urlParams.get("t") || urlParams.get("table_id") || "";
  const paramCode = urlParams.get("code") || urlParams.get("token") || "";
  const paramTab = urlParams.get("tab") || "menu";

  function loadStoredGuest() {
    try {
      const g = JSON.parse(localStorage.getItem("ipos_guest_session") || "null");
      if (g && g.name && g.phone) return g;
    } catch {}
    return null;
  }
  function saveStoredGuest(g) {
    try { localStorage.setItem("ipos_guest_session", JSON.stringify(g)); } catch {}
  }
  function loadStoredCard() {
    try { return JSON.parse(localStorage.getItem("ipos_my_loyalty_card") || "null"); } catch { return null; }
  }

  let state = {
    restaurant: null,
    table: null,
    categories: [],
    items: [],
    activeCat: "all",
    activeDiet: "all",
    activeTab: ["menu", "track", "rewards", "account"].includes(paramTab) ? paramTab : "menu",
    search: "",
    cart: new Map(), // key: `${id}_${variant}` -> { dish, variant, price, qty }
    guest: loadStoredGuest(),
    signedOut: sessionStorage.getItem("ipos_guest_signed_out") === "1",
    trackedOrder: null,
    liveOrderData: null,
    tableHistory: [],
    loyaltyProgram: null,
    loyaltyCard: loadStoredCard(),
    loyaltyDetails: null,
    pollTimer: null
  };

  function dietIcon(ft) {
    if (ft === "veg") return "🟢";
    if (ft === "egg") return "🟡";
    return "🔺";
  }

  function catEmoji(catName) {
    const s = String(catName || "").toLowerCase();
    if (s.includes("soup")) return "🥣";
    if (s.includes("biryani")) return "🍚";
    if (s.includes("fried rice")) return "🥡";
    if (s.includes("bread")) return "🫓";
    if (s.includes("tandoori")) return "🔥";
    if (s.includes("curry") || s.includes("curries")) return "🍛";
    if (s.includes("starter")) return "🍗";
    return "🍽️";
  }

  function buildTrackUrl(extra = {}) {
    const qs = new URLSearchParams();
    if (state.restaurant?.id || paramRest) qs.set("r", String(state.restaurant?.id || paramRest));
    if (state.table?.id || paramTableId) qs.set("t", String(state.table?.id || paramTableId));
    if (paramCode) qs.set("code", paramCode);
    if (state.trackedOrder?.id && state.trackedOrder?.tracking_token) {
      qs.set("order_id", String(state.trackedOrder.id));
      qs.set("tracking_token", String(state.trackedOrder.tracking_token));
    } else if (state.guest?.phone) {
      qs.set("phone", state.guest.phone);
    }
    for (const [k, v] of Object.entries(extra)) {
      if (v) qs.set(k, String(v));
    }
    return `/track.html?${qs.toString()}`;
  }

  function buildCardUrl() {
    const lc = state.loyaltyDetails?.card || state.loyaltyCard;
    if (lc?.card_code && lc?.card_token) {
      return `/card.html?c=${encodeURIComponent(lc.card_code)}&t=${encodeURIComponent(lc.card_token)}`;
    }
    if (lc?.c && lc?.t) {
      return `/card.html?c=${encodeURIComponent(lc.c)}&t=${encodeURIComponent(lc.t)}`;
    }
    return `/card.html${state.restaurant?.id ? `?r=${encodeURIComponent(state.restaurant.id)}` : ""}`;
  }

  // Light / Dark theme synced across Landing, QR Menu, Track & Card
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("ipos_theme", t);
    const btn = document.getElementById("menuThemeBtn");
    if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙";
  }
  applyTheme(localStorage.getItem("ipos_theme") || "dark");
  document.getElementById("menuThemeBtn")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur === "dark" ? "light" : "dark");
    if (state.activeTab === "account") renderAccountTab();
  });

  function updateSessionChrome() {
    const pill = document.getElementById("guestSessionPill");
    const accLbl = document.getElementById("navAccountLabel");
    const trackLink = document.getElementById("topTrackLink");
    if (trackLink) trackLink.href = buildTrackUrl();

    if (state.guest && !state.signedOut) {
      const firstName = String(state.guest.name || "Guest").split(" ")[0];
      if (pill) pill.textContent = `👤 ${firstName}`;
      if (accLbl) accLbl.textContent = firstName.slice(0, 10);
    } else {
      if (pill) pill.textContent = "👤 Sign In";
      if (accLbl) accLbl.textContent = "Sign In";
    }

    const rewBadge = document.getElementById("navRewardsBadge");
    if (rewBadge) {
      const lc = state.loyaltyDetails?.card || state.loyaltyCard;
      const req = Number(state.loyaltyProgram?.stamps_required || 6);
      if (lc && lc.stamps_count != null) {
        rewBadge.textContent = `${lc.stamps_count}/${req}`;
        rewBadge.style.display = "inline-flex";
      } else {
        rewBadge.style.display = "none";
      }
    }

    const trkBadge = document.getElementById("navTrackBadge");
    if (trkBadge) {
      const rounds = state.liveOrderData?.rounds || [];
      const openRounds = rounds.filter((r) => r.stage_step > 0 && r.stage_step < 5).length;
      if (openRounds > 0) {
        trkBadge.textContent = String(openRounds);
        trkBadge.style.display = "inline-flex";
      } else if (state.liveOrderData?.order?.status === "open") {
        trkBadge.textContent = String(Math.max(1, rounds.length));
        trkBadge.style.display = "inline-flex";
      } else {
        trkBadge.style.display = "none";
      }
    }
  }

  function switchAppTab(tabName) {
    state.activeTab = tabName;
    const views = {
      menu: "tabMenuView",
      track: "tabTrackView",
      rewards: "tabRewardsView",
      account: "tabAccountView"
    };
    for (const [k, id] of Object.entries(views)) {
      const el = document.getElementById(id);
      if (el) el.style.display = k === tabName ? "block" : "none";
    }
    document.querySelectorAll(".bnav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });
    if (tabName === "track") renderTrackTab();
    else if (tabName === "rewards") renderRewardsTab();
    else if (tabName === "account") renderAccountTab();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  document.querySelectorAll(".bnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchAppTab(btn.dataset.tab));
  });

  function openGuestLoginModal(reasonMsg = "") {
    const modal = document.getElementById("guestLoginModal");
    const err = document.getElementById("glErrBox");
    if (reasonMsg) {
      err.textContent = reasonMsg;
      err.style.display = "block";
    } else {
      err.style.display = "none";
    }
    if (state.guest?.name) document.getElementById("glNameInp").value = state.guest.name;
    if (state.guest?.phone) document.getElementById("glPhoneInp").value = state.guest.phone;
    modal.style.display = "flex";
  }

  document.getElementById("guestSessionPill")?.addEventListener("click", () => {
    if (state.guest && !state.signedOut) switchAppTab("account");
    else openGuestLoginModal();
  });
  document.getElementById("closeGuestLoginModal")?.addEventListener("click", () => {
    document.getElementById("guestLoginModal").style.display = "none";
  });
  document.getElementById("guestLoginModal")?.addEventListener("click", (e) => {
    if (e.target.id === "guestLoginModal") e.target.style.display = "none";
  });

  async function performGuestLogin(nameVal, phoneVal) {
    const res = await fetch("/api/orders?action=public-guest-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        restaurant_id: state.restaurant?.id || Number(paramRest || 1),
        table_id: state.table?.id || (paramTableId ? Number(paramTableId) : null),
        qr_token: paramCode || null,
        customer_name: nameVal,
        customer_phone: phoneVal
      })
    });
    const d = await res.json();
    if (!res.ok || !d.success) throw new Error(d.error || "Sign in failed");

    sessionStorage.removeItem("ipos_guest_signed_out");
    state.signedOut = false;
    state.guest = {
      id: d.guest.id,
      name: d.guest.name,
      phone: d.guest.phone,
      restaurant_id: state.restaurant?.id || Number(paramRest || 1),
      table_id: state.table?.id || (paramTableId ? Number(paramTableId) : null),
      code: paramCode || null,
      updated_at: Date.now()
    };
    saveStoredGuest(state.guest);

    if (d.loyalty_program) state.loyaltyProgram = d.loyalty_program;
    if (d.loyalty_card) {
      state.loyaltyCard = d.loyalty_card;
      localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: d.loyalty_card.card_code, t: d.loyalty_card.card_token }));
      fetchFullLoyaltyDetails();
    }
    if (d.table_history) state.tableHistory = d.table_history;
    if (d.active_order?.id && d.active_order?.tracking_token) {
      state.trackedOrder = { id: d.active_order.id, tracking_token: d.active_order.tracking_token };
      state.liveOrderData = {
        order: d.active_order,
        items: d.active_order.items || [],
        kots: d.active_order.kots || [],
        rounds: d.active_order.rounds || [],
        table_history: d.table_history || []
      };
      if (state.table?.id) {
        try { localStorage.setItem(`ipos_qr_track_${state.table.id}`, JSON.stringify(state.trackedOrder)); } catch {}
      }
      startTrackingOrder();
    }
    updateSessionChrome();
    return d;
  }

  document.getElementById("guestLoginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("glErrBox");
    const btn = document.getElementById("glSubmitBtn");
    const nameVal = document.getElementById("glNameInp").value.trim();
    const phoneVal = document.getElementById("glPhoneInp").value.trim();
    err.style.display = "none";
    btn.disabled = true;
    btn.textContent = "Connecting session...";
    try {
      await performGuestLogin(nameVal, phoneVal);
      document.getElementById("guestLoginModal").style.display = "none";
      if (state.activeTab === "track") renderTrackTab();
      if (state.activeTab === "rewards") renderRewardsTab();
      if (state.activeTab === "account") renderAccountTab();
    } catch (ex) {
      err.textContent = "❌ " + ex.message;
      err.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = "🔓 Continue to Dining Session";
    }
  });

  async function fetchFullLoyaltyDetails() {
    const c = state.loyaltyCard?.card_code || state.loyaltyCard?.c;
    const t = state.loyaltyCard?.card_token || state.loyaltyCard?.t;
    if (!c || !t) return;
    try {
      const res = await fetch(`/api/pos?action=public-loyalty-card&c=${encodeURIComponent(c)}&t=${encodeURIComponent(t)}`);
      const d = await res.json();
      if (res.ok && d.success) {
        state.loyaltyDetails = d;
        updateSessionChrome();
        if (state.activeTab === "rewards") renderRewardsTab();
      }
    } catch {}
  }

  async function initMenu() {
    const qs = new URLSearchParams({ action: "public-menu" });
    if (paramRest) qs.set("r", paramRest);
    if (paramTableId) qs.set("t", paramTableId);
    if (paramCode) qs.set("code", paramCode);
    if (state.guest?.phone && !state.signedOut) qs.set("phone", state.guest.phone);

    try {
      const res = await fetch(`/api/orders?${qs.toString()}`);
      const data = await res.json();
      if (!data.success || !data.restaurant) {
        document.getElementById("qrDishList").innerHTML = "Menu not available yet.";
        return;
      }

      state.restaurant = data.restaurant;
      state.table = data.table;
      state.categories = data.categories || [];
      state.items = data.items || [];
      if (data.loyalty_program) state.loyaltyProgram = data.loyalty_program;
      if (data.loyalty_card && !state.signedOut) {
        state.loyaltyCard = data.loyalty_card;
        localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: data.loyalty_card.card_code, t: data.loyalty_card.card_token }));
        fetchFullLoyaltyDetails();
      } else if (state.loyaltyCard && !state.signedOut) {
        fetchFullLoyaltyDetails();
      }

      document.getElementById("qrRestName").textContent = data.restaurant.name;
      document.getElementById("qrRestSub").textContent = data.restaurant.tagline || "Every Order Takes 15mins";

      const badge = document.getElementById("qrTableBadge");
      if (state.table && state.table.token_verified) {
        badge.textContent = `📍 Table ${state.table.table_code} • ${state.table.floor_name || ""}`;
      } else {
        badge.textContent = "📖 Menu Preview (Scan Table QR to Order)";
      }

      if (data.active_order && data.active_order.tracking_token) {
        state.trackedOrder = {
          id: data.active_order.id,
          tracking_token: data.active_order.tracking_token
        };
        state.liveOrderData = {
          order: data.active_order,
          items: data.active_order.items || [],
          kots: data.active_order.kots || [],
          rounds: data.active_order.rounds || [],
          table_history: data.active_order.table_history || []
        };
        state.tableHistory = data.active_order.table_history || [];
        // Maintain guest session across reloads while table order is open unless explicitly signed out
        if (!state.signedOut && !state.guest && data.active_order.customer_phone) {
          state.guest = {
            name: data.active_order.customer_name || "Guest",
            phone: data.active_order.customer_phone,
            restaurant_id: data.restaurant.id,
            table_id: state.table?.id || null,
            code: paramCode || null
          };
          saveStoredGuest(state.guest);
        }
        startTrackingOrder();
      } else if (!state.signedOut) {
        try {
          const saved = JSON.parse(localStorage.getItem(`ipos_qr_track_${paramTableId || "demo"}`) || "null");
          if (saved && saved.id && saved.tracking_token) {
            state.trackedOrder = saved;
            startTrackingOrder();
          }
        } catch (_) {}
      }

      renderCategories();
      renderDishes();
      updateCartBar();
      updateSessionChrome();
      if (state.activeTab !== "menu") switchAppTab(state.activeTab);
    } catch (_) {
      document.getElementById("qrDishList").innerHTML = "Failed to load menu.";
    }
  }

  function renderCategories() {
    const el = document.getElementById("qrCats");
    const tabs = [{ id: "all", name: "All", icon: "🍽️" }, ...state.categories];
    el.innerHTML = tabs.map((c) => `
      <button type="button" class="cat-chip ${String(state.activeCat) === String(c.id) ? "active" : ""}" data-cat="${c.id}">
        ${esc(c.icon || "")} ${esc(c.name)}
      </button>
    `).join("");
    el.querySelectorAll(".cat-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeCat = btn.dataset.cat;
        renderCategories();
        renderDishes();
      });
    });
  }

  function getQty(dishId, variant = "Regular") {
    return state.cart.get(`${dishId}_${variant}`)?.qty || 0;
  }

  function changeQty(dishId, variant, delta) {
    const dish = state.items.find((x) => x.id === dishId);
    if (!dish || !dish.is_available) return;
    const key = `${dishId}_${variant}`;
    const cur = state.cart.get(key);
    const nextQty = (cur?.qty || 0) + delta;
    if (nextQty <= 0) {
      state.cart.delete(key);
    } else {
      const price = variant === "Half" && dish.half_price !== null ? Number(dish.half_price) : Number(dish.price);
      state.cart.set(key, { dish, variant, price, qty: nextQty });
    }
    renderDishes();
    updateCartBar();
  }

  function renderDishes() {
    const listEl = document.getElementById("qrDishList");
    const q = state.search.trim().toLowerCase();
    const filtered = state.items.filter((d) => {
      if (state.activeCat !== "all" && String(d.category_id) !== String(state.activeCat)) return false;
      if (state.activeDiet !== "all" && d.food_type !== state.activeDiet) return false;
      if (q && !`${d.name} ${d.category_name || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = `<div style="padding:28px;text-align:center;color:var(--text3);">No dishes found.</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((d) => {
      const qtyReg = getQty(d.id, "Regular");
      return `
        <div class="dish-row">
          ${d.image_url
            ? `<img class="dish-thumb" src="${esc(d.image_url)}" alt="${esc(d.name)}" loading="lazy">`
            : `<div class="dish-thumb">${catEmoji(d.category_name)}</div>`}
          <div class="dish-info">
            <div class="dish-meta">${dietIcon(d.food_type)} ${esc(d.category_name || "Special")} • ⏱️ ${d.prep_time_mins || 15}m</div>
            <div class="dish-name">${esc(d.name)}</div>
            <div class="dish-price">₹${Number(d.price).toFixed(0)}</div>
          </div>
          <div class="qty-box">
            ${!d.is_available
              ? `<span style="font-size:11px;color:var(--danger);font-weight:700;">Out</span>`
              : qtyReg === 0
                ? `<button type="button" class="add-btn" data-add="${d.id}">+ ADD</button>`
                : `<button type="button" class="step-btn" data-dec="${d.id}">-</button>
                   <strong>${qtyReg}</strong>
                   <button type="button" class="step-btn" data-inc="${d.id}">+</button>`}
          </div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => changeQty(parseInt(b.dataset.add, 10), "Regular", 1)));
    listEl.querySelectorAll("[data-inc]").forEach((b) => b.addEventListener("click", () => changeQty(parseInt(b.dataset.inc, 10), "Regular", 1)));
    listEl.querySelectorAll("[data-dec]").forEach((b) => b.addEventListener("click", () => changeQty(parseInt(b.dataset.dec, 10), "Regular", -1)));
  }

  function updateCartBar() {
    const bar = document.getElementById("cartBar");
    let count = 0;
    let total = 0;
    for (const entry of state.cart.values()) {
      count += entry.qty;
      total += entry.price * entry.qty;
    }
    if (count === 0) {
      bar.style.display = "none";
      return;
    }
    bar.style.display = "block";
    document.getElementById("cartBarSummary").textContent = `${count} Item${count > 1 ? "s" : ""} • ₹${total.toFixed(0)}`;
  }

  function openCartModal() {
    const modal = document.getElementById("cartModal");
    const itemsBox = document.getElementById("cartItemsList");
    const totalsBox = document.getElementById("cartTotalsBox");
    const errBox = document.getElementById("cartErrorBox");
    errBox.style.display = "none";

    // Pre-fill mandatory Name + Mobile Number from active guest session
    if (state.guest && !state.signedOut) {
      const nInp = document.getElementById("custNameInp");
      const pInp = document.getElementById("custPhoneInp");
      if (nInp && !nInp.value) nInp.value = state.guest.name || "";
      if (pInp && !pInp.value) pInp.value = state.guest.phone || "";
    }

    let subtotal = 0;
    let tax = 0;
    const rowsHtml = [];
    for (const entry of state.cart.values()) {
      const line = entry.price * entry.qty;
      const gst = Number(entry.dish.gst_rate ?? state.restaurant?.gst_rate_default ?? 5);
      subtotal += line;
      tax += (line * gst) / 100;
      rowsHtml.push(`
        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);">
          <div>
            <strong>${esc(entry.dish.name)}</strong> × ${entry.qty}
            <div style="font-size:11.5px;color:var(--text3);">₹${entry.price.toFixed(0)} each</div>
          </div>
          <strong>₹${line.toFixed(0)}</strong>
        </div>
      `);
    }
    itemsBox.innerHTML = rowsHtml.join("");
    totalsBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;"><span>Items Subtotal:</span><strong>₹${subtotal.toFixed(2)}</strong></div>
      <div style="display:flex;justify-content:space-between;"><span>Estimated GST:</span><strong>₹${tax.toFixed(2)}</strong></div>
      <div style="display:flex;justify-content:space-between;font-size:15px;color:var(--gold);margin-top:4px;"><span>Estimated Total:</span><strong>₹${(subtotal + tax).toFixed(2)}</strong></div>
    `;

    const placeBtn = document.getElementById("placeOrderBtn");
    if (!state.table || !state.table.token_verified) {
      placeBtn.textContent = "📷 Scan Table QR on Your Table to Place Order";
    } else {
      placeBtn.textContent = `✅ Place Order for Table ${state.table.table_code}`;
    }
    modal.style.display = "flex";
  }

  document.getElementById("openCartBtn")?.addEventListener("click", openCartModal);
  document.getElementById("cartModal")?.addEventListener("click", (e) => {
    if (e.target.id === "cartModal") document.getElementById("cartModal").style.display = "none";
  });
  document.getElementById("closeCartModal")?.addEventListener("click", () => {
    document.getElementById("cartModal").style.display = "none";
  });

  document.getElementById("placeOrderBtn")?.addEventListener("click", async () => {
    const errBox = document.getElementById("cartErrorBox");
    if (!state.table || !state.table.token_verified) {
      errBox.textContent = "You are in menu browse mode. Please scan the QR code sticker on your dining table to place an order.";
      errBox.style.display = "block";
      return;
    }

    const custName = document.getElementById("custNameInp").value.trim();
    const custPhone = document.getElementById("custPhoneInp").value.trim();
    const digits = custPhone.replace(/\D/g, "");
    if (custName.length < 2 || digits.length < 7) {
      errBox.textContent = "Name and valid 10-digit Mobile Number are mandatory to place a table order.";
      errBox.style.display = "block";
      return;
    }

    const btn = document.getElementById("placeOrderBtn");
    btn.disabled = true;
    btn.textContent = "⏳ Sending Order...";
    errBox.style.display = "none";

    const itemsPayload = Array.from(state.cart.values()).map((e) => ({
      menu_item_id: e.dish.id,
      variant: e.variant,
      quantity: e.qty
    }));

    try {
      const res = await fetch("/api/orders?action=public-qr-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          table_id: state.table.id,
          qr_token: paramCode,
          customer_name: custName,
          customer_phone: custPhone,
          notes: document.getElementById("custNotesInp").value.trim(),
          items: itemsPayload
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Order submission failed");

      // Persist guest session until billing
      sessionStorage.removeItem("ipos_guest_signed_out");
      state.signedOut = false;
      state.guest = {
        name: custName,
        phone: custPhone,
        restaurant_id: state.restaurant?.id || Number(paramRest || 1),
        table_id: state.table.id,
        code: paramCode || null,
        updated_at: Date.now()
      };
      saveStoredGuest(state.guest);

      if (data.loyalty_card?.card_code && data.loyalty_card?.card_token) {
        state.loyaltyCard = data.loyalty_card;
        localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: data.loyalty_card.card_code, t: data.loyalty_card.card_token }));
        fetchFullLoyaltyDetails();
      }

      state.cart.clear();
      updateCartBar();
      renderDishes();
      document.getElementById("cartModal").style.display = "none";

      state.trackedOrder = {
        id: data.order.id,
        tracking_token: data.order.tracking_token
      };
      try {
        localStorage.setItem(`ipos_qr_track_${state.table.id}`, JSON.stringify(state.trackedOrder));
      } catch (_) {}
      await refreshTrackedOrder();
      startTrackingOrder();
      updateSessionChrome();
    } catch (err) {
      errBox.textContent = "❌ " + err.message;
      errBox.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = `✅ Place Order for Table ${state.table.table_code}`;
    }
  });

  async function refreshTrackedOrder() {
    if (!state.trackedOrder && !(state.guest?.phone && !state.signedOut)) return;
    try {
      const qs = new URLSearchParams({ action: "public-order-status" });
      if (state.trackedOrder?.id && state.trackedOrder?.tracking_token) {
        qs.set("order_id", state.trackedOrder.id);
        qs.set("tracking_token", state.trackedOrder.tracking_token);
      }
      if (state.table?.id && paramCode) {
        qs.set("t", state.table.id);
        qs.set("code", paramCode);
      }
      if (state.guest?.phone && !state.signedOut) qs.set("phone", state.guest.phone);
      if (state.restaurant?.id || paramRest) qs.set("r", state.restaurant?.id || paramRest);

      const res = await fetch(`/api/orders?${qs.toString()}`);
      const data = await res.json();
      if (!data.success) return;

      state.liveOrderData = data;
      state.tableHistory = data.table_history || [];
      renderLiveMenuBanner(data);
      updateSessionChrome();
      if (state.activeTab === "track") renderTrackTab();
      if (state.activeTab === "account") renderAccountTab();

      if (data.order && (data.order.status === "completed" || data.order.payment_status === "paid" || data.order.status === "cancelled")) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    } catch (_) {}
  }

  function renderLiveMenuBanner(data) {
    const box = document.getElementById("liveTrackerBox");
    if (!box) return;
    const o = data.order;
    if (!o) {
      box.style.display = "none";
      return;
    }
    const rounds = data.rounds || [];
    const items = data.items || [];

    if (o.status === "completed" || o.payment_status === "paid") {
      box.innerHTML = `
        <div class="tracker-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>✅ Order ${esc(o.order_number)} Bill Settled (${inr(o.grand_total)})</strong>
            <a href="${esc(buildTrackUrl())}" style="color:var(--gold);font-size:12.5px;font-weight:700;text-decoration:none;">View History →</a>
          </div>
          <div style="font-size:12.5px;color:var(--text2);margin-top:4px;">Thank you for dining with us! You can start a new order anytime below.</div>
        </div>
      `;
      box.style.display = "block";
      return;
    }

    if (o.status === "cancelled") {
      box.innerHTML = `
        <div class="tracker-card" style="border-color:rgba(239,68,68,0.4);background:rgba(239,68,68,0.1);">
          <strong>❌ Order ${esc(o.order_number)} Cancelled</strong>
          <div style="font-size:12.5px;color:var(--text2);margin-top:4px;">${esc(o.rejection_reason || "")}</div>
        </div>
      `;
      box.style.display = "block";
      return;
    }

    const latestRound = rounds[rounds.length - 1];
    const stageLabel = latestRound?.stage_label || (o.review_status === "approved" ? "✅ Approved" : "⏳ Awaiting Staff Review");

    box.innerHTML = `
      <div class="tracker-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <div>
            <strong>Live Order ${esc(o.order_number)}</strong>
            <span style="font-size:12px;color:var(--text3);"> • ${rounds.length || 1} Round${rounds.length > 1 ? "s" : ""}${o.table_code ? ` • Table ${esc(o.table_code)}` : ""}</span>
          </div>
          <span class="status-badge">${esc(stageLabel)}</span>
        </div>
        <div style="font-size:12.5px;color:var(--text2);margin-top:7px;">
          ${items.filter((i) => i.review_state !== "rejected").map((i) => `${esc(i.item_name)} ×${i.quantity}`).join(", ")}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-top:8px;">
          <div style="font-size:12.5px;font-weight:700;color:var(--gold);">
            Session Total: ${inr(o.grand_total)} · Active until billing
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" id="bannerViewRoundsBtn" class="home-link" style="font-size:11.5px;cursor:pointer;">📦 All Rounds</button>
            <a href="${esc(buildTrackUrl())}" class="home-link" style="font-size:11.5px;">Full Tracker ↗</a>
          </div>
        </div>
      </div>
    `;
    box.style.display = "block";
    document.getElementById("bannerViewRoundsBtn")?.addEventListener("click", () => switchAppTab("track"));
  }

  function renderTrackTab() {
    const root = document.getElementById("tabTrackView");
    if (!root) return;

    if (!state.liveOrderData?.order && (!state.guest || state.signedOut)) {
      root.innerHTML = `
        <div class="app-panel">
          <h3 style="font-family:'Outfit',sans-serif;font-size:18px;">📦 Track Your Table &amp; Past Orders</h3>
          <p style="font-size:13px;color:var(--text2);margin-top:6px;line-height:1.45;">
            Sign in with your <strong>Name</strong> and <strong>Mobile Number (Mandatory)</strong> to track live kitchen rounds and view full table bill history.
          </p>
          <button type="button" id="trkOpenSignInBtn" class="cart-btn" style="width:100%;margin-top:12px;">👤 Sign In with Name &amp; Mobile Number</button>
        </div>
      `;
      document.getElementById("trkOpenSignInBtn")?.addEventListener("click", () => openGuestLoginModal());
      return;
    }

    const o = state.liveOrderData?.order;
    const rounds = state.liveOrderData?.rounds || [];
    const history = state.tableHistory || state.liveOrderData?.table_history || [];
    const stepNames = ["Ordered", "Reviewed", "Cooking", "Ready", "Served"];

    root.innerHTML = `
      <div class="app-panel" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div>
          <h3 style="font-family:'Outfit',sans-serif;font-size:18px;">
            ${o ? `${esc(o.order_number)} · Running Total ${inr(o.grand_total)}` : "Order Status & History"}
          </h3>
          <div style="font-size:12px;color:var(--text3);margin-top:2px;">
            ${o?.status === "open" ? "🟢 Table session active until billing · Every added round tracks separately" : "View past & current table orders"}
          </div>
        </div>
        <a href="${esc(buildTrackUrl())}" class="home-link">Open Dedicated Tracker ↗</a>
      </div>

      ${rounds.length ? rounds.map((rnd) => {
        const st = Number(rnd.stage_step || 0);
        return `
          <div class="app-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <strong>Order Round #${rnd.round_no || 1}</strong>
                ${rnd.kot_number ? `<span class="status-badge" style="margin-left:6px;">${esc(rnd.kot_number)}</span>` : ""}
                <div style="font-size:11.5px;color:var(--text3);margin-top:2px;">${rnd.created_at ? `Placed ${fmtTime(rnd.created_at)}` : ""}</div>
              </div>
              <span class="status-badge">${esc(rnd.stage_label || "Processing")}</span>
            </div>
            ${st > 0 ? `
              <div class="steps-track">
                ${stepNames.map((lbl, i) => {
                  const n = i + 1;
                  const cls = n < st ? "done" : n === st ? (st === 5 ? "done" : "active") : "";
                  return `<div class="step-cell ${cls}"><div class="step-bar"></div><div class="step-lbl">${lbl}</div></div>`;
                }).join("")}
              </div>
            ` : ""}
            <div style="margin-top:6px;">
              ${(rnd.items || []).map((it) => `
                <div style="display:flex;justify-content:space-between;padding:5px 0;border-top:1px dashed var(--border);font-size:13px;">
                  <span>${esc(it.item_name)} × ${it.quantity}</span>
                  <strong>${it.review_state === "rejected" ? "Cancelled" : inr(it.line_total)}</strong>
                </div>
              `).join("")}
            </div>
          </div>
        `;
      }).join("") : `
        <div class="app-panel" style="text-align:center;">
          <p style="font-size:13px;color:var(--text3);">No active rounds right now. Add dishes from the Menu tab!</p>
        </div>
      `}

      <div class="app-panel">
        <h3 style="font-family:'Outfit',sans-serif;font-size:16px;margin-bottom:8px;">📜 Table &amp; Guest Order History (${history.length})</h3>
        ${history.length ? history.map((h) => `
          <div style="border:1px solid var(--border);border-radius:12px;padding:10px;margin-bottom:8px;background:var(--bg);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${esc(h.order_number)} ${h.table_code ? `· Table ${esc(h.table_code)}` : ""}</strong>
              <span class="status-badge">${h.status === "completed" || h.payment_status === "paid" ? `Paid${h.bill_number ? ` (${esc(h.bill_number)})` : ""}` : h.status === "cancelled" ? "Cancelled" : "Active Session"}</span>
            </div>
            <div style="font-size:12px;color:var(--text2);margin-top:4px;">${esc(h.items_summary || "Pending review")}</div>
            <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text3);margin-top:4px;">
              <span>${fmtDate(h.created_at)}</span>
              <strong style="color:var(--text1);">${inr(h.grand_total)}</strong>
            </div>
          </div>
        `).join("") : `<p style="font-size:12.5px;color:var(--text3);">Past and current orders for this table will appear here.</p>`}
      </div>
    `;
  }

  function renderRewardsTab() {
    const root = document.getElementById("tabRewardsView");
    if (!root) return;
    const p = state.loyaltyProgram || { program_name: "Royal Biryani Club", stamps_required: 6, reward_item_name: "Free Signature Biryani" };
    const full = state.loyaltyDetails;
    const c = full?.card || state.loyaltyCard;

    if (!c || state.signedOut) {
      root.innerHTML = `
        <div class="app-panel" style="background:linear-gradient(145deg,#7f1d1d,#991b1b 60%,#b45309);color:#fff;">
          <h3 style="font-family:'Outfit',sans-serif;font-size:19px;">🎁 ${esc(p.program_name)}</h3>
          <p style="font-size:13px;opacity:0.9;margin-top:4px;">
            Collect ${p.stamps_required || 6} stamps for a <strong>${esc(p.reward_item_name)}</strong>. Save straight to Apple Wallet, Google Wallet or Samsung Wallet!
          </p>
        </div>
        <div class="app-panel">
          <h3 style="font-family:'Outfit',sans-serif;font-size:16px;">📱 Activate Your Loyalty Wallet Card</h3>
          <p style="font-size:13px;color:var(--text2);margin-top:4px;margin-bottom:10px;">
            Sign in with your Name &amp; mandatory Mobile Number to load your stamps &amp; wallet card.
          </p>
          <button type="button" id="rewSignInBtn" class="cart-btn" style="width:100%;">👤 Sign In with Name &amp; Mobile Number</button>
          <a href="${esc(buildCardUrl())}" class="home-link" style="display:block;text-align:center;margin-top:10px;padding:10px;">Open Standalone Loyalty Card Page ↗</a>
        </div>
      `;
      document.getElementById("rewSignInBtn")?.addEventListener("click", () => openGuestLoginModal());
      return;
    }

    const req = Number(p.stamps_required || 6);
    const stamps = Number(c.stamps_count || 0);
    const caps = full?.wallet_capabilities || {};

    root.innerHTML = `
      <div class="app-panel" style="background:linear-gradient(145deg,#7f1d1d,#991b1b 60%,#b45309);color:#fff;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <div style="font-family:'Outfit',sans-serif;font-weight:800;font-size:18px;">${esc(p.program_name)}</div>
            <div style="font-size:12px;opacity:0.88;">Guest: ${esc(c.customer_name || state.guest?.name || "VIP")} · ${esc(c.card_code)}</div>
          </div>
          <span style="padding:4px 10px;border-radius:999px;background:rgba(255,255,255,0.18);font-weight:800;font-size:12px;">${stamps}/${req} Stamps</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:14px;">
          ${Array.from({ length: req }).map((_, i) => `
            <div style="aspect-ratio:1;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:18px;background:${i < stamps ? "rgba(245,158,11,0.92)" : "rgba(0,0,0,0.22)"};border:1px ${i < stamps ? "solid #fde68a" : "dashed rgba(255,255,255,0.4)"};">
              ${i < stamps ? "🍚" : "○"}
            </div>
          `).join("")}
        </div>
        <div style="margin-top:12px;font-size:12.5px;font-weight:700;text-align:center;">
          ${c.rewards_available > 0 ? `🎉 ${c.rewards_available}× ${esc(p.reward_item_name)} Ready to Redeem!` : `${Math.max(0, req - stamps)} more stamp(s) to unlock ${esc(p.reward_item_name)}`}
          ${p.reward_description ? `<div style="font-size:11.5px;font-weight:500;opacity:0.9;margin-top:4px;">${esc(p.reward_description)}</div>` : ""}
        </div>
      </div>

      <div class="app-panel">
        <h3 style="font-family:'Outfit',sans-serif;font-size:16px;">📲 Add Loyalty Card to Phone Wallet</h3>
        <div class="wallet-mini-grid">
          <a href="${esc(buildCardUrl())}" class="wallet-mini-btn">🍎 Apple Wallet</a>
          ${caps.google_wallet_save_url
            ? `<a href="${esc(caps.google_wallet_save_url)}" target="_blank" class="wallet-mini-btn google">🤖 Google Wallet</a>`
            : `<a href="${esc(buildCardUrl())}" class="wallet-mini-btn google">🤖 Google Wallet</a>`}
          ${caps.samsung_wallet_save_url
            ? `<a href="${esc(caps.samsung_wallet_save_url)}" target="_blank" class="wallet-mini-btn samsung">🌌 Samsung Wallet</a>`
            : `<a href="${esc(buildCardUrl())}" class="wallet-mini-btn samsung">🌌 Samsung Wallet</a>`}
        </div>
        <a href="${esc(buildCardUrl())}" class="cart-btn" style="display:block;text-align:center;text-decoration:none;width:100%;margin-top:12px;">🎁 Open Full Loyalty Pass, Reviews &amp; Invite Link ↗</a>
      </div>
    `;
  }

  function renderAccountTab() {
    const root = document.getElementById("tabAccountView");
    if (!root) return;
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const isSignedIn = Boolean(state.guest && !state.signedOut);
    const hasOpenOrder = state.liveOrderData?.order?.status === "open";

    root.innerHTML = `
      <div class="app-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <h3 style="font-family:'Outfit',sans-serif;font-size:18px;">
              ${isSignedIn ? `👋 ${esc(state.guest.name)}` : "👤 Sign In with Name & Number"}
            </h3>
            <div style="font-size:12.5px;color:var(--text3);margin-top:3px;">
              ${isSignedIn ? `📱 ${esc(state.guest.phone)}` : "Session logged out or not started yet"}
            </div>
          </div>
          <span class="status-badge">
            ${hasOpenOrder ? "🟢 Active Session Until Billing" : isSignedIn ? "✓ Verified Guest" : "Logged Out"}
          </span>
        </div>

        ${isSignedIn ? `
          <p style="font-size:12.5px;color:var(--text2);margin-top:10px;line-height:1.45;">
            Your table orders, kitchen rounds, and loyalty stamps stay linked to <strong>${esc(state.guest.phone)}</strong> until billing. If you sign out, you can sign back in anytime using your Name &amp; Mobile Number.
          </p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px;">
            <button type="button" id="accSwitchBtn" class="home-link" style="padding:10px;cursor:pointer;">🔄 Switch Profile</button>
            <button type="button" id="accLogoutBtn" class="home-link" style="padding:10px;cursor:pointer;color:var(--danger);border-color:rgba(239,68,68,0.4);">🚪 Sign Out</button>
          </div>
        ` : `
          <p style="font-size:13px;color:var(--text2);margin-top:8px;">
            Enter your Full Name and Mandatory Mobile Number to restore your active table orders, history, and loyalty card.
          </p>
          <button type="button" id="accSignInBtn" class="cart-btn" style="width:100%;margin-top:10px;">🔓 Log In with Name &amp; Mobile Number</button>
        `}
      </div>

      <div class="app-panel" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <strong>🎨 Appearance Theme</strong>
          <div style="font-size:12px;color:var(--text3);">Currently using ${isLight ? "Light Mode" : "Dark Mode"}</div>
        </div>
        <button type="button" id="accThemeToggle" class="home-link" style="padding:8px 12px;cursor:pointer;">
          ${isLight ? "🌙 Switch to Dark" : "☀️ Switch to Light"}
        </button>
      </div>

      <div class="app-panel" style="display:grid;gap:8px;">
        <a href="${esc(buildTrackUrl())}" class="home-link" style="padding:10px 12px;text-align:center;">📦 Open Standalone Order Tracking Page ↗</a>
        <a href="${esc(buildCardUrl())}" class="home-link" style="padding:10px 12px;text-align:center;">🎁 Open Apple / Google / Samsung Wallet Card ↗</a>
      </div>
    `;

    document.getElementById("accSignInBtn")?.addEventListener("click", () => openGuestLoginModal());
    document.getElementById("accSwitchBtn")?.addEventListener("click", () => openGuestLoginModal());
    document.getElementById("accLogoutBtn")?.addEventListener("click", () => {
      sessionStorage.setItem("ipos_guest_signed_out", "1");
      localStorage.removeItem("ipos_guest_session");
      state.signedOut = true;
      state.guest = null;
      updateSessionChrome();
      renderAccountTab();
    });
    document.getElementById("accThemeToggle")?.addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      renderAccountTab();
    });
  }

  function startTrackingOrder() {
    refreshTrackedOrder();
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(refreshTrackedOrder, 5000);
  }

  document.getElementById("qrSearch")?.addEventListener("input", (e) => {
    state.search = e.target.value || "";
    renderDishes();
  });
  document.querySelectorAll(".diet-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.activeDiet = b.dataset.diet;
      document.querySelectorAll(".diet-btn").forEach((x) => x.classList.toggle("active", x === b));
      renderDishes();
    });
  });

  initMenu();
})();
