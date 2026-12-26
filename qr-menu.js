(function () {
  const esc = (s) => {
    const d = document.createElement("div");
    d.textContent = String(s ?? "");
    return d.innerHTML;
  };

  const urlParams = new URLSearchParams(window.location.search);
  const paramRest = urlParams.get("r") || urlParams.get("slug") || "";
  const paramTableId = urlParams.get("t") || urlParams.get("table_id") || "";
  const paramCode = urlParams.get("code") || urlParams.get("token") || "";

  let state = {
    restaurant: null,
    table: null,
    categories: [],
    items: [],
    activeCat: "all",
    activeDiet: "all",
    search: "",
    cart: new Map(), // key: `${id}_${variant}` -> { dish, variant, price, qty, notes }
    trackedOrder: null,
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

  // Light / Dark theme synced across Landing, QR Menu & Admin
  (function initMenuTheme() {
    const btn = document.getElementById("menuThemeBtn");
    const saved = localStorage.getItem("ipos_theme") || "dark";
    function apply(t) {
      document.documentElement.setAttribute("data-theme", t);
      localStorage.setItem("ipos_theme", t);
      if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙";
    }
    apply(saved);
    btn?.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      apply(cur === "dark" ? "light" : "dark");
    });
  })();

  async function initMenu() {
    const qs = new URLSearchParams({ action: "public-menu" });
    if (paramRest) qs.set("r", paramRest);
    if (paramTableId) qs.set("t", paramTableId);
    if (paramCode) qs.set("code", paramCode);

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
        startTrackingOrder();
      } else {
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
          customer_name: document.getElementById("custNameInp").value.trim(),
          customer_phone: document.getElementById("custPhoneInp").value.trim(),
          notes: document.getElementById("custNotesInp").value.trim(),
          items: itemsPayload
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Order submission failed");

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
      startTrackingOrder();
    } catch (err) {
      errBox.textContent = "❌ " + err.message;
      errBox.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = `✅ Place Order for Table ${state.table.table_code}`;
    }
  });

  async function refreshTrackedOrder() {
    if (!state.trackedOrder) return;
    const box = document.getElementById("liveTrackerBox");
    try {
      const qs = new URLSearchParams({
        action: "public-order-status",
        order_id: state.trackedOrder.id,
        tracking_token: state.trackedOrder.tracking_token
      });
      const res = await fetch(`/api/orders?${qs.toString()}`);
      const data = await res.json();
      if (!data.success || !data.order) return;

      const o = data.order;
      const items = data.items || [];
      const kots = data.kots || [];

      if (o.status === "completed" || o.payment_status === "paid") {
        box.innerHTML = `
          <div class="tracker-card">
            <strong>✅ Order ${esc(o.order_number)} Settled &amp; Paid (₹${Number(o.grand_total).toFixed(2)})</strong>
            <div style="font-size:12.5px;color:var(--text2);margin-top:4px;">Thank you for dining with us! Visit again.</div>
          </div>
        `;
        box.style.display = "block";
        clearInterval(state.pollTimer);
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
        clearInterval(state.pollTimer);
        return;
      }

      let stageLabel = "⏳ Awaiting Cashier / Waiter Review";
      if (o.review_status === "approved") {
        const latestKot = kots[0];
        if (latestKot?.status === "served") stageLabel = "🍽️ Served to Table";
        else if (latestKot?.status === "ready") stageLabel = "🔔 Ready for Serving!";
        else if (latestKot?.status === "preparing") stageLabel = `🔥 Preparing in Kitchen (${latestKot.kot_number})`;
        else if (latestKot) stageLabel = `✅ Sent to Kitchen (${latestKot.kot_number})`;
        else stageLabel = "✅ Approved";
      }

      box.innerHTML = `
        <div class="tracker-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <div>
              <strong>Live Order ${esc(o.order_number)}</strong>
              <span style="font-size:12px;color:var(--text3);"> • Table ${esc(o.table_code || "")}</span>
            </div>
            <span class="status-badge">${stageLabel}</span>
          </div>
          <div style="font-size:12.5px;color:var(--text2);margin-top:8px;">
            ${items.filter((i) => i.review_state !== "rejected").map((i) => `${esc(i.item_name)} ×${i.quantity}`).join(", ")}
          </div>
          <div style="font-size:13px;font-weight:700;color:var(--gold);margin-top:6px;">
            Running Total (incl. GST): ₹${Number(o.grand_total).toFixed(2)} • You can add more items anytime below.
          </div>
        </div>
      `;
      box.style.display = "block";
    } catch (_) {}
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
