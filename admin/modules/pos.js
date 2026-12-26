// ═══════════════════════════════════════════════════
// POS, QR ORDER REVIEW, KITCHEN KOT & BILLING MODULE
// ═══════════════════════════════════════════════════

window.renderPosModule = async function (tabKey, container) {
  const tabs = [
    { key: "pos_billing", label: "Quick Billing", icon: "🧾" },
    { key: "pos_qr_review", label: "QR Customer Orders", icon: "📲" },
    { key: "pos_kot", label: "Kitchen Screen (KOT)", icon: "🔥" },
    { key: "pos_bills", label: "Past Bills & Receipts", icon: "🖨️" },
    { key: "pos_aggregators", label: "Zomato & Swiggy", icon: "🛵" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="posSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("posSubContent");
  if (bar.activeKey === "pos_qr_review") return renderQrReviewQueue(sub);
  if (bar.activeKey === "pos_kot") return renderKotKds(sub);
  if (bar.activeKey === "pos_bills") return renderSettledBills(sub);
  if (bar.activeKey === "pos_aggregators") return renderAggregatorsUI(sub);
  return renderQuickPosBilling(sub);
};

window.registerModuleRoute(["pos_billing", "pos_qr_review", "pos_kot", "pos_bills", "pos_aggregators"], window.renderPosModule);

// 1. QUICK POS & BILLING (DINE-IN TABLE + TAKEAWAY + KOT + SETTLE & FREE TABLE)
async function renderQuickPosBilling(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  const [catRes, itemsRes, tblRes] = await Promise.all([
    fetch(`${API_BASE}/inventory?action=categories-list&restaurant_id=${targetRest}`, { headers: authHeaders() }),
    fetch(`${API_BASE}/inventory?action=items-list&restaurant_id=${targetRest}&available=true`, { headers: authHeaders() }),
    fetch(`${API_BASE}/tables?action=floor-map&restaurant_id=${targetRest}`, { headers: authHeaders() })
  ]);

  const categories = (await catRes.json()).categories || [];
  const allItems = (await itemsRes.json()).items || [];
  const tables = (await tblRes.json()).tables || [];

  const preselectTableId = window._posPreselectTableId || "";
  window._posPreselectTableId = null;

  let state = {
    selectedTableId: preselectTableId ? String(preselectTableId) : "",
    activeOrder: null,
    activeOrderItems: [],
    cart: [], // new items to KOT/order
    activeCat: "all",
    search: ""
  };

  sub.innerHTML = `
    <div class="pos-split">
      <!-- LEFT: MENU CATALOG -->
      <div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <input type="search" id="posDishSearch" class="form-input" style="flex:1;min-width:0;" placeholder="🔍 Search Biryani, Paneer, Chicken...">
          <select id="posCatFilter" class="form-select" style="width:auto;min-width:140px;">
            <option value="all">All Categories</option>
            ${categories.map((c) => `<option value="${c.id}">${esc(c.icon || "")} ${esc(c.name)}</option>`).join("")}
          </select>
        </div>
        <div id="posDishGrid" class="pos-dish-grid"></div>
      </div>

      <!-- RIGHT: TABLE, RUNNING ORDER, NEW CART & CHECKOUT -->
      <div class="card" style="background:var(--bg-primary);padding:14px;">
        <div class="form-group">
          <label class="form-label">Select Table or Takeaway</label>
          <select id="posTableSelect" class="form-select">
            <option value="">🛍️ Takeaway / Counter Parcel</option>
            ${tables.map((t) => `
              <option value="${t.id}" ${String(t.id) === state.selectedTableId ? "selected" : ""}>
                ${t.status === "occupied" ? "🔴" : t.status === "reserved" ? "🟣" : "🟢"} ${esc(t.table_code)} (${esc(t.floor_name || "")}) ${t.active_order ? `— Running ${formatCurrency(t.active_order.grand_total)}` : ""}
              </option>
            `).join("")}
          </select>
        </div>

        <div id="runningOrderBox" style="display:none;background:rgba(99,102,241,0.1);border:1px solid rgba(99,102,241,0.35);border-radius:10px;padding:10px;margin-bottom:10px;"></div>

        <div style="font-weight:700;font-size:13px;margin-bottom:6px;">🛒 New Items to Add / KOT</div>
        <div id="posCartList" style="max-height:210px;overflow-y:auto;margin-bottom:10px;"></div>

        <div class="form-grid" style="gap:8px;">
          <input id="posCustName" class="form-input" placeholder="Guest Name (optional)">
          <input id="posCustPhone" class="form-input" placeholder="Phone (optional)">
        </div>
        <input id="posNotes" class="form-input" style="margin-top:8px;" placeholder="Kitchen instructions (e.g. Less spicy)">

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
          <button type="button" class="btn btn-warning" id="posFireKotBtn" style="flex:1;">🔥 Send KOT to Kitchen</button>
          <button type="button" class="btn btn-success" id="posSettleBtn" style="flex:1;">💳 Settle Bill &amp; Free Table</button>
        </div>
      </div>
    </div>
  `;

  function renderMenuGrid() {
    const grid = document.getElementById("posDishGrid");
    const q = state.search.trim().toLowerCase();
    const list = allItems.filter((it) => {
      if (state.activeCat !== "all" && String(it.category_id) !== String(state.activeCat)) return false;
      if (q && !`${it.name} ${it.sku || ""} ${it.category_name || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
    grid.innerHTML = list.map((it) => `
      <div class="pos-dish-card" data-id="${it.id}">
        ${it.image_url ? `<img class="pos-dish-thumb" src="${esc(it.image_url)}" alt="${esc(it.name)}" loading="lazy">` : ""}
        <div style="font-size:11px;color:var(--text3);">${it.food_type === "veg" ? "🟢" : it.food_type === "egg" ? "🟡" : "🔺"} ${esc(it.category_name || "")}</div>
        <div style="font-weight:700;font-size:13px;">${esc(it.name)}</div>
        <div style="font-weight:800;color:var(--warning);font-size:14px;margin-top:auto;">₹${Number(it.price).toFixed(0)}</div>
      </div>
    `).join("") || `<div style="padding:20px;color:var(--text3);">No dishes found.</div>`;

    grid.querySelectorAll(".pos-dish-card").forEach((c) => {
      c.addEventListener("click", () => {
        const dish = allItems.find((x) => x.id == c.dataset.id);
        if (!dish) return;
        const found = state.cart.find((x) => x.menu_item_id === dish.id);
        if (found) found.quantity++;
        else state.cart.push({ menu_item_id: dish.id, item_name: dish.name, unit_price: Number(dish.price), gst_rate: Number(dish.gst_rate || 5), quantity: 1 });
        renderCart();
      });
    });
  }

  function renderCart() {
    const el = document.getElementById("posCartList");
    if (!state.cart.length) {
      el.innerHTML = `<div style="font-size:12px;color:var(--text3);padding:8px 0;">Click dishes on left to add to order.</div>`;
      return;
    }
    let total = 0;
    el.innerHTML = state.cart.map((c, idx) => {
      const line = c.unit_price * c.quantity;
      total += line;
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);font-size:12.5px;">
          <div><strong>${esc(c.item_name)}</strong><br><small style="color:var(--text3);">₹${c.unit_price}</small></div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="btn btn-xs btn-secondary cDec" data-idx="${idx}">-</button>
            <strong>${c.quantity}</strong>
            <button type="button" class="btn btn-xs btn-secondary cInc" data-idx="${idx}">+</button>
            <strong style="min-width:52px;text-align:right;">₹${line.toFixed(0)}</strong>
          </div>
        </div>
      `;
    }).join("") + `<div style="text-align:right;font-weight:800;margin-top:6px;">New Items Subtotal: ${formatCurrency(total)}</div>`;

    el.querySelectorAll(".cDec").forEach((b) => b.onclick = () => {
      const i = parseInt(b.dataset.idx, 10);
      state.cart[i].quantity--;
      if (state.cart[i].quantity <= 0) state.cart.splice(i, 1);
      renderCart();
    });
    el.querySelectorAll(".cInc").forEach((b) => b.onclick = () => {
      state.cart[parseInt(b.dataset.idx, 10)].quantity++;
      renderCart();
    });
  }

  async function loadSelectedTableOrder() {
    const tId = document.getElementById("posTableSelect").value;
    state.selectedTableId = tId;
    const box = document.getElementById("runningOrderBox");
    state.activeOrder = null;
    state.activeOrderItems = [];
    if (!tId) { box.style.display = "none"; return; }

    const tbl = tables.find((t) => String(t.id) === String(tId));
    if (!tbl || !tbl.current_order_id) { box.style.display = "none"; return; }

    const res = await fetch(`${API_BASE}/orders?action=get-details&id=${tbl.current_order_id}`, { headers: authHeaders() });
    const data = await res.json();
    if (!data.success || !data.order || data.order.status !== "open") { box.style.display = "none"; return; }

    state.activeOrder = data.order;
    state.activeOrderItems = data.items || [];
    box.style.display = "block";
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>Running Order ${esc(data.order.order_number)}</strong>
        <span class="badge ${data.order.review_status === "pending_review" ? "badge-warning" : "badge-success"}">${esc(data.order.review_status)}</span>
      </div>
      <div style="font-size:12px;color:var(--text2);margin-top:4px;">
        ${state.activeOrderItems.map((i) => `${esc(i.item_name)} ×${i.quantity} (₹${Number(i.line_total).toFixed(0)})`).join(" • ")}
      </div>
      <div style="font-weight:800;color:var(--warning);margin-top:6px;">Running Bill (incl. Tax): ${formatCurrency(data.order.grand_total)}</div>
    `;
  }

  document.getElementById("posDishSearch").addEventListener("input", (e) => { state.search = e.target.value; renderMenuGrid(); });
  document.getElementById("posCatFilter").addEventListener("change", (e) => { state.activeCat = e.target.value; renderMenuGrid(); });
  document.getElementById("posTableSelect").addEventListener("change", loadSelectedTableOrder);

  document.getElementById("posFireKotBtn").addEventListener("click", async () => {
    if (!state.cart.length) return showToast("Add at least one item to send KOT.", "warning");
    const res = await fetch(`${API_BASE}/orders?action=create-pos-order`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({
        restaurant_id: targetRest,
        table_id: state.selectedTableId || null,
        order_id: state.activeOrder?.id || null,
        customer_name: document.getElementById("posCustName").value.trim(),
        customer_phone: document.getElementById("posCustPhone").value.trim(),
        notes: document.getElementById("posNotes").value.trim(),
        items: state.cart,
        send_kot: true
      })
    });
    const d = await res.json();
    if (!d.success) return showToast(d.error || "Failed", "error");
    showToast(d.message, "success");
    state.cart = [];
    renderCart();
    if (d.kot) {
      window.ThermalPrinter.printThermalKOT({ kot: d.kot, items: d.kot_items || [], restaurant: d.restaurant });
    }
    await renderQuickPosBilling(sub);
  });

  document.getElementById("posSettleBtn").addEventListener("click", async () => {
    // If cart has unsent items, create order first, then settle!
    if (state.cart.length > 0) {
      const oRes = await fetch(`${API_BASE}/orders?action=create-pos-order`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          restaurant_id: targetRest,
          table_id: state.selectedTableId || null,
          order_id: state.activeOrder?.id || null,
          customer_name: document.getElementById("posCustName").value.trim(),
          customer_phone: document.getElementById("posCustPhone").value.trim(),
          notes: document.getElementById("posNotes").value.trim(),
          items: state.cart,
          send_kot: true
        })
      });
      const od = await oRes.json();
      if (!od.success) return showToast(od.error || "Order failed", "error");
      state.activeOrder = od.order;
      state.cart = [];
    }

    if (!state.activeOrder) return showToast("Select an occupied table or add dishes first.", "warning");
    openSettleBillModal(state.activeOrder, () => renderQuickPosBilling(sub));
  });

  renderMenuGrid();
  renderCart();
  loadSelectedTableOrder();
}

function openSettleBillModal(order, onSettled) {
  const ov = document.createElement("div");
  ov.className = "modal-overlay";
  const subTotal = Number(order.subtotal || 0);
  const baseTax = Number(order.tax_amount || 0);

  ov.innerHTML = `
    <div class="modal-box" style="max-width:520px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3>💳 Settle Bill — ${esc(order.order_number)}</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <div style="padding:10px;border-radius:8px;background:var(--bg-primary);margin-bottom:12px;font-size:13px;">
        <div>Subtotal: <strong>${formatCurrency(subTotal)}</strong> &nbsp;|&nbsp; Tax: <strong>${formatCurrency(baseTax)}</strong></div>
      </div>
      <div class="form-grid">
        <div class="form-group"><label class="form-label">Discount Type</label>
          <select id="sbDiscType" class="form-select"><option value="flat">Flat ₹</option><option value="percent">Percent %</option></select>
        </div>
        <div class="form-group"><label class="form-label">Discount Value</label><input type="number" step="0.01" id="sbDiscVal" class="form-input" value="0"></div>
        <div class="form-group"><label class="form-label">Payment Mode</label>
          <select id="sbMode" class="form-select"><option value="cash">Cash</option><option value="upi">UPI / GPay / PhonePe</option><option value="card">Card</option></select>
        </div>
        <div class="form-group"><label class="form-label">UPI / Card Ref</label><input id="sbRef" class="form-input" placeholder="Optional Ref"></div>
      </div>
      <div class="form-grid">
        <div class="form-group"><label class="form-label">Customer Phone (Auto-Lookup &amp; Loyalty)</label><input type="tel" id="sbPhone" class="form-input" value="${esc(order.customer_phone || "")}" placeholder="10-digit mobile for stamps &amp; pass"></div>
        <div class="form-group"><label class="form-label">Customer Name</label><input id="sbCust" class="form-input" value="${esc(order.customer_name || "")}" placeholder="Guest name"></div>
        <div class="form-group"><label class="form-label">Email (Optional)</label><input type="email" id="sbEmail" class="form-input" placeholder="Email for profile"></div>
        <div class="form-group"><label class="form-label">Notes / GSTIN</label><input id="sbNotes" class="form-input" placeholder="Preferences or GSTIN"></div>
      </div>
      <div id="sbLoyaltyBox" style="display:none;padding:9px 12px;border-radius:10px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.38);font-size:12.5px;margin-bottom:8px;"></div>
      <div id="sbLiveTotal" style="font-size:20px;font-weight:800;color:var(--success);text-align:center;margin:10px 0;">
        Payable Total: ${formatCurrency(Math.round(Number(order.grand_total || 0)))}
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary closeM">Cancel</button>
        <button type="button" class="btn btn-success" id="sbConfirmBtn">✅ Collect Payment, Print Receipt &amp; Free Table</button>
      </div>
    </div>
  `;
  document.body.appendChild(ov);
  ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());

  async function lookupCustomerByPhone() {
    const ph = ov.querySelector("#sbPhone").value.trim();
    const box = ov.querySelector("#sbLoyaltyBox");
    if (ph.length < 7) { box.style.display = "none"; return; }
    try {
      const lr = await fetch(`${API_BASE}/employees?action=customer-lookup&phone=${encodeURIComponent(ph)}&restaurant_id=${order.restaurant_id}`, { headers: authHeaders() });
      const ld = await lr.json();
      if (ld.customer) {
        const c = ld.customer;
        if (!ov.querySelector("#sbCust").value.trim()) ov.querySelector("#sbCust").value = c.name || "";
        if (!ov.querySelector("#sbEmail").value.trim() && c.email) ov.querySelector("#sbEmail").value = c.email;
        const req = c.stamps_required || 6;
        const rVal = Number(c.reward_value || 0);
        const rType = String(c.reward_type || "free_item");
        box.style.display = "block";
        box.innerHTML = `
          <div>💳 Returning Member <strong>${esc(c.name)}</strong> (${esc(c.card_code || "New Card")}) — <strong>${c.stamps_count || 0}/${req} Stamps</strong></div>
          ${Number(c.rewards_available || 0) > 0
            ? `<label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-weight:700;color:var(--success);cursor:pointer;">
                 <input type="checkbox" id="sbRedeemChk"> 🎁 Redeem 1× ${esc(c.reward_item_name || "Free Signature Biryani")} (${c.rewards_available} available!)
               </label>`
            : `<div style="font-size:11.5px;color:var(--text3);margin-top:2px;">Paying this bill automatically adds +1 stamp toward <strong>${esc(c.reward_item_name || "Free Reward")}</strong>!</div>`}
        `;
        const chk = ov.querySelector("#sbRedeemChk");
        if (chk) {
          chk.onchange = () => {
            if (chk.checked && rVal > 0 && (rType === "flat_discount" || rType === "percent_discount")) {
              ov.querySelector("#sbDiscType").value = rType === "percent_discount" ? "percent" : "flat";
              ov.querySelector("#sbDiscVal").value = rVal;
            } else if (!chk.checked && (rType === "flat_discount" || rType === "percent_discount")) {
              ov.querySelector("#sbDiscVal").value = 0;
            }
            recompute();
          };
        }
      } else {
        box.style.display = "block";
        box.innerHTML = `✨ New Guest — Settling this bill creates their <strong>Apple/Google Wallet Loyalty Pass</strong> &amp; grants Stamp #1!`;
      }
    } catch (_) {}
  }
  ov.querySelector("#sbPhone").addEventListener("input", lookupCustomerByPhone);
  lookupCustomerByPhone();

  function recompute() {
    const dt = ov.querySelector("#sbDiscType").value;
    const dv = Math.max(0, Number(ov.querySelector("#sbDiscVal").value || 0));
    const disc = dt === "percent" ? (subTotal * Math.min(100, dv)) / 100 : Math.min(subTotal, dv);
    const taxable = Math.max(0, subTotal - disc);
    const ratio = subTotal > 0 ? taxable / subTotal : 0;
    const finalAmt = Math.round(taxable + baseTax * ratio);
    ov.querySelector("#sbLiveTotal").textContent = `Payable Total: ${formatCurrency(finalAmt)}`;
    return finalAmt;
  }
  ov.querySelector("#sbDiscType").onchange = recompute;
  ov.querySelector("#sbDiscVal").oninput = recompute;

  ov.querySelector("#sbConfirmBtn").onclick = async () => {
    const btn = ov.querySelector("#sbConfirmBtn");
    btn.disabled = true;
    const payable = recompute();
    const res = await fetch(`${API_BASE}/pos?action=settle-bill`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({
        order_id: order.id,
        discount_type: ov.querySelector("#sbDiscType").value,
        discount_value: ov.querySelector("#sbDiscVal").value,
        payment_mode: ov.querySelector("#sbMode").value,
        transaction_ref: ov.querySelector("#sbRef").value.trim(),
        paid_amount: payable,
        customer_name: ov.querySelector("#sbCust").value.trim(),
        customer_phone: ov.querySelector("#sbPhone").value.trim(),
        customer_email: ov.querySelector("#sbEmail").value.trim() || null,
        customer_notes: ov.querySelector("#sbNotes").value.trim() || null,
        redeem_loyalty_reward: Boolean(ov.querySelector("#sbRedeemChk")?.checked)
      })
    });
    const d = await res.json();
    if (!d.success) { showToast(d.error || "Failed", "error"); btn.disabled = false; return; }
    showToast(d.message, "success");
    ov.remove();
    window.ThermalPrinter.printThermalReceipt({ bill: d.bill, items: d.items, payments: d.payments, restaurant: d.restaurant, loyalty: d.loyalty });
    if (d.loyalty?.card && window.generateQRCodeSVG) {
      const lc = d.loyalty.card;
      const lp = d.loyalty.program || {};
      const passUrl = `${window.location.origin}/card.html?c=${encodeURIComponent(lc.card_code)}&t=${encodeURIComponent(lc.card_token)}`;
      const cardPop = document.createElement("div");
      cardPop.className = "modal-overlay";
      cardPop.innerHTML = `
        <div class="modal-box" style="max-width:420px;text-align:center;">
          <h3>🎁 ${esc(lp.program_name || "Loyalty Card")} Updated!</h3>
          <p style="font-size:13px;color:var(--text2);margin:6px 0 12px;">
            Customer earned Stamp <strong>${lc.stamps_count}/${lp.stamps_required || 6}</strong>
            ${lc.rewards_available > 0 ? `<br><strong style="color:var(--success);">🎉 ${lc.rewards_available}× ${esc(lp.reward_item_name)} Unlocked!</strong>` : ""}
          </p>
          <div style="background:#fff;padding:12px;border-radius:12px;display:inline-block;margin-bottom:10px;">${window.generateQRCodeSVG(passUrl, 150)}</div>
          <div style="font-size:12px;color:var(--text3);margin-bottom:12px;">Guest scans QR to add card to Apple Wallet / Google Wallet &amp; invite friends (+1 free stamp each).</div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <a href="${esc(passUrl)}" target="_blank" class="btn btn-primary btn-sm">💳 Open Wallet Card</a>
            <button type="button" class="btn btn-secondary btn-sm copyPassBtn">Copy Link</button>
            <button type="button" class="btn btn-outline btn-sm closeCardPop">Done</button>
          </div>
        </div>
      `;
      document.body.appendChild(cardPop);
      cardPop.querySelector(".copyPassBtn").onclick = async () => { await navigator.clipboard?.writeText(passUrl); showToast("Loyalty card URL copied!", "success"); };
      cardPop.querySelector(".closeCardPop").onclick = () => cardPop.remove();
    }
    if (onSettled) onSettled();
  };
}
window.openSettleBillModal = openSettleBillModal;

// 2. QR ORDER REVIEW QUEUE (CASHIER / WAITER)
async function renderQrReviewQueue(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">📲 Incoming QR Table Orders (Review Before KOT)</h3>
        <p style="font-size:12.5px;color:var(--text3);">Verify quantities &amp; notes, then approve to print Thermal KOT to the kitchen.</p>
      </div>
      <button class="btn btn-secondary btn-sm" id="qrRefreshBtn">🔄 Refresh Queue</button>
    </div>
    <div id="qrQueueList">Loading queue...</div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/orders?action=pending-review-list&restaurant_id=${restId}`, { headers: authHeaders() });
    const data = await res.json();
    const orders = data.orders || [];
    const listEl = document.getElementById("qrQueueList");
    if (!listEl) return;

    if (!orders.length) {
      listEl.innerHTML = `<div style="padding:36px;text-align:center;color:var(--text3);">✅ No pending QR orders waiting review right now.</div>`;
      return;
    }

    listEl.innerHTML = orders.map((o) => `
      <div class="card" style="background:var(--bg-primary);margin-bottom:12px;border:2px solid rgba(245,158,11,0.5);">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <strong style="font-size:16px;">🪑 Table ${esc(o.table_code || "—")} (${esc(o.floor_name || "")})</strong>
            <span class="badge badge-warning" style="margin-left:8px;">${esc(o.order_number)}</span>
            <div style="font-size:12px;color:var(--text3);margin-top:2px;">Guest: ${esc(o.customer_name || "Guest")} ${o.customer_phone ? `• ${esc(o.customer_phone)}` : ""} • ${formatDateTime(o.created_at)}</div>
          </div>
          <div style="font-size:17px;font-weight:800;color:var(--warning);">${formatCurrency(o.grand_total)}</div>
        </div>
        <div class="table-container" style="margin-bottom:10px;">
          <table class="data-table">
            <thead><tr><th>Dish</th><th>Variant</th><th>Price</th><th>Qty (Editable)</th><th>Line Total</th></tr></thead>
            <tbody>
              ${(o.pending_items || []).map((it) => `
                <tr>
                  <td><strong>${esc(it.item_name)}</strong>${it.notes ? `<div style="font-size:11px;color:var(--text3);">Note: ${esc(it.notes)}</div>` : ""}</td>
                  <td>${esc(it.variant || "Regular")}</td>
                  <td>₹${Number(it.unit_price).toFixed(0)}</td>
                  <td><input type="number" min="0" max="50" value="${it.quantity}" class="form-input qrAdjQty" data-order="${o.id}" data-item="${it.id}" style="width:74px;"></td>
                  <td>₹${Number(it.line_total).toFixed(0)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input type="text" class="form-input qrNoteInp" data-order="${o.id}" value="${esc(o.notes || "")}" placeholder="Kitchen note..." style="flex:1;min-width:0;">
          <button class="btn btn-success qrApproveBtn" data-id="${o.id}">✅ Approve &amp; Print KOT</button>
          <button class="btn btn-danger qrRejectBtn" data-id="${o.id}">❌ Reject</button>
        </div>
      </div>
    `).join("");

    listEl.querySelectorAll(".qrApproveBtn").forEach((btn) => btn.addEventListener("click", async () => {
      const oid = btn.dataset.id;
      const adjustments = Array.from(listEl.querySelectorAll(`.qrAdjQty[data-order="${oid}"]`)).map((inp) => ({
        order_item_id: inp.dataset.item, quantity: parseInt(inp.value, 10) || 0
      }));
      const notes = listEl.querySelector(`.qrNoteInp[data-order="${oid}"]`)?.value.trim();
      const r = await fetch(`${API_BASE}/orders?action=review-qr-order`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ order_id: oid, decision: "approve", adjustments, notes })
      });
      const d = await r.json();
      if (!d.success) return showToast(d.error || "Failed", "error");
      showToast(d.message, "success");
      if (d.kot) window.ThermalPrinter.printThermalKOT({ kot: d.kot, items: d.kot_items, restaurant: d.restaurant });
      load();
    }));

    listEl.querySelectorAll(".qrRejectBtn").forEach((btn) => btn.addEventListener("click", async () => {
      const reason = prompt("Reason for rejecting QR order:", "Item unavailable / duplicate");
      if (reason === null) return;
      const r = await fetch(`${API_BASE}/orders?action=review-qr-order`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ order_id: btn.dataset.id, decision: "reject", rejection_reason: reason })
      });
      const d = await r.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      load();
    }));
  }

  on("qrRefreshBtn", "click", load);
  load();
}

// 3. KITCHEN DISPLAY SYSTEM (KOT & KDS)
async function renderKotKds(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🔥 Kitchen Order Tickets (KOT &amp; KDS)</h3>
        <p style="font-size:12.5px;color:var(--text3);">Live kitchen prep queue (15-min SLA indicator) &amp; Thermal KOT Printing</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <select id="kotFilterSel" class="form-select" style="width:auto;">
          <option value="active">Active KOTs</option>
          <option value="served">Served History</option>
          <option value="all">All KOTs</option>
        </select>
        <button class="btn btn-secondary btn-sm" id="kotConnectPrintBtn">🖨️ Connect Thermal Printer</button>
        <button class="btn btn-primary btn-sm" id="kotReloadBtn">🔄 Refresh</button>
      </div>
    </div>
    <div id="kotCardsGrid" class="kot-grid">Loading KOTs...</div>
  `;

  async function load() {
    const status = document.getElementById("kotFilterSel").value;
    const res = await fetch(`${API_BASE}/orders?action=kot-list&restaurant_id=${restId}&status=${status}`, { headers: authHeaders() });
    const data = await res.json();
    const kots = data.kots || [];
    const grid = document.getElementById("kotCardsGrid");
    if (!kots.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:36px;color:var(--text3);">No KOT tickets in this view.</div>`;
      return;
    }

    grid.innerHTML = kots.map((k) => {
      const mins = Math.max(0, Math.round((Date.now() - new Date(k.created_at).getTime()) / 60000));
      const sla = k.prep_sla_minutes || 15;
      const slaCls = k.status !== "served" && mins >= sla ? "sla-late" : k.status !== "served" && mins >= sla - 5 ? "sla-warn" : "";
      return `
        <div class="kot-card ${slaCls}">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <div>
              <strong style="font-size:15px;">${esc(k.kot_number)}</strong> <small>(Rd #${k.round_no})</small>
              ${k.source === "zomato" ? `<span class="badge" style="background:#e23744;color:#fff;margin-left:4px;">🔴 ZOMATO</span>` : k.source === "swiggy" ? `<span class="badge" style="background:#fc8019;color:#111827;margin-left:4px;">🟠 SWIGGY</span>` : ""}
              <div style="font-size:12px;color:var(--text3);">🪑 ${esc(k.table_code || "Counter")} • ${esc(k.floor_name || "")}</div>
            </div>
            <div style="text-align:right;">
              <span class="badge ${k.status === "ready" ? "badge-success" : k.status === "preparing" ? "badge-warning" : "badge-info"}">${esc(k.status).toUpperCase()}</span>
              <div style="font-size:11px;color:var(--text3);margin-top:2px;">⏱️ ${mins}m / ${sla}m</div>
            </div>
          </div>
          <div style="border-top:1px dashed var(--border);border-bottom:1px dashed var(--border);padding:8px 0;margin:8px 0;">
            ${(k.items || []).map((it) => `
              <div style="display:flex;justify-content:space-between;padding:2px 0;font-size:13px;">
                <span><strong>${it.quantity}×</strong> ${esc(it.item_name)}</span>
                ${it.notes ? `<small style="color:var(--warning);">${esc(it.notes)}</small>` : ""}
              </div>
            `).join("")}
          </div>
          ${k.notes ? `<div style="font-size:12px;color:var(--warning);margin-bottom:8px;">Note: ${esc(k.notes)}</div>` : ""}
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${k.status === "pending" ? `<button class="btn btn-xs btn-warning kotActBtn" data-id="${k.id}" data-st="preparing">🔥 Preparing</button>` : ""}
            ${k.status === "pending" || k.status === "preparing" ? `<button class="btn btn-xs btn-success kotActBtn" data-id="${k.id}" data-st="ready">🔔 Ready</button>` : ""}
            ${k.status !== "served" && k.status !== "cancelled" ? `<button class="btn btn-xs btn-primary kotActBtn" data-id="${k.id}" data-st="served">🍽️ Served</button>` : ""}
            <button class="btn btn-xs btn-outline kotPrintBtn" data-id="${k.id}">🖨️ Print KOT</button>
          </div>
        </div>
      `;
    }).join("");

    grid.querySelectorAll(".kotActBtn").forEach((b) => b.onclick = async () => {
      await fetch(`${API_BASE}/orders?action=kot-update-status`, {
        method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, status: b.dataset.st })
      });
      load();
    });
    grid.querySelectorAll(".kotPrintBtn").forEach((b) => b.onclick = async () => {
      const k = kots.find((x) => x.id == b.dataset.id);
      if (!k) return;
      await fetch(`${API_BASE}/orders?action=kot-mark-printed`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: k.id }) });
      window.ThermalPrinter.printThermalKOT({ kot: k, items: k.items, restaurant: { name: k.restaurant_name, kot_printer_width: k.kot_printer_width, prep_sla_minutes: k.prep_sla_minutes } });
    });
  }

  document.getElementById("kotFilterSel").onchange = load;
  document.getElementById("kotReloadBtn").onclick = load;
  document.getElementById("kotConnectPrintBtn").onclick = () => window.ThermalPrinter.connectSerial();
  load();
}

// 4. SETTLED BILLS HISTORY
async function renderSettledBills(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:10px;flex-wrap:wrap;">
      <h3>🖨️ Settled Bills &amp; Tax Receipts</h3>
      <input type="search" id="billSearchInp" class="form-input" style="max-width:260px;" placeholder="Search Bill #, Phone, Table...">
    </div>
    <div class="table-container">
      <table class="data-table"><thead><tr><th>Bill #</th><th>Date</th><th>Table</th><th>Guest</th><th>Total</th><th>Paid Mode</th><th>Cashier</th><th>Actions</th></tr></thead><tbody id="billsBody"></tbody></table>
    </div>
    <div class="pagination-bar"><div id="billsInfo"></div><div class="pagination-buttons" id="billsPag"></div></div>
  `;

  let billsCache = [];
  function openEditBillModal(b) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>✏️ Edit Bill ${esc(b.bill_number)}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="billEdForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Guest Name *</label><input id="blName" class="form-input" required value="${esc(b.customer_name || "")}"></div>
          <div class="form-group"><label class="form-label">Guest Mobile</label><input id="blPhone" class="form-input" value="${esc(b.customer_phone || "")}"></div>
          <div class="form-group"><label class="form-label">Customer GSTIN</label><input id="blGstin" class="form-input" value="${esc(b.customer_gstin || "")}"></div>
          <div class="form-group"><label class="form-label">Table Code</label><input id="blTable" class="form-input" value="${esc(b.table_code || "")}"></div>
          <div class="form-group"><label class="form-label">Payment Mode</label>
            <select id="blMode" class="form-select">
              ${["cash", "upi", "card", "split"].map((m) => `<option value="${m}" ${String(b.payment_mode || "").toLowerCase() === m ? "selected" : ""}>${m.toUpperCase()}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Update Bill</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((x) => x.onclick = () => ov.remove());
    ov.querySelector("#billEdForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/pos?action=bill-update`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: b.id,
          customer_name: ov.querySelector("#blName").value.trim(),
          customer_phone: ov.querySelector("#blPhone").value.trim() || null,
          customer_gstin: ov.querySelector("#blGstin").value.trim() || null,
          table_code: ov.querySelector("#blTable").value.trim() || "TAKEAWAY",
          payment_mode: ov.querySelector("#blMode").value
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); pager.reload();
    };
  }

  const canVoid = ["superadmin", "storeadmin"].includes(String(window.currentUser?.role || "").toLowerCase());
  const pager = window.createServerPagedTable({
    pageSize: 10,
    tbody: "billsBody",
    paginationContainer: "billsPag",
    infoContainer: "billsInfo",
    fetchPage: async (page, limit, signal) => {
      const q = encodeURIComponent(document.getElementById("billSearchInp")?.value.trim() || "");
      const res = await fetch(`${API_BASE}/pos?action=bills-list&restaurant_id=${restId}&page=${page}&limit=${limit}&search=${q}`, { headers: authHeaders(), signal });
      const d = await res.json();
      return { items: d.bills || [], total: d.pagination?.total ?? (d.bills || []).length };
    },
    renderRow: (b) => `
      <tr>
        <td><strong>${esc(b.bill_number)}</strong></td>
        <td>${formatDate(b.bill_date)}</td>
        <td>${esc(b.table_code)}</td>
        <td>${esc(b.customer_name)}<br><small style="color:var(--text3);">${esc(b.customer_phone || "")}</small></td>
        <td><strong>${formatCurrency(b.grand_total)}</strong></td>
        <td><span class="badge ${b.status === "void" ? "badge-danger" : "badge-success"}">${b.status === "void" ? "VOID" : esc(b.payment_mode).toUpperCase()}</span></td>
        <td>${esc(b.cashier_name || "—")}</td>
        <td>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editBillBtn" data-id="${b.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-outline reprintBillBtn" data-id="${b.id}">🖨️ Receipt</button>
            ${canVoid && b.status !== "void" ? `<button class="btn btn-xs btn-danger voidBillBtn" data-id="${b.id}">Void</button>` : ""}
          </div>
        </td>
      </tr>
    `,
    onRender: (items) => {
      billsCache = items;
      sub.querySelectorAll(".editBillBtn").forEach((btn) => btn.onclick = () => {
        const bill = billsCache.find((x) => x.id == btn.dataset.id);
        if (bill) openEditBillModal(bill);
      });
      sub.querySelectorAll(".reprintBillBtn").forEach((btn) => btn.onclick = async () => {
        const res = await fetch(`${API_BASE}/pos?action=get-bill-receipt&id=${btn.dataset.id}`, { headers: authHeaders() });
        const d = await res.json();
        if (d.success) window.ThermalPrinter.printThermalReceipt({ bill: d.bill, items: d.items, payments: d.payments, restaurant: d.restaurant });
      });
      sub.querySelectorAll(".voidBillBtn").forEach((btn) => btn.onclick = async () => {
        if (!(await confirmDialog("Void Paid Bill?", "Mark this bill as VOID?"))) return;
        const r = await fetch(`${API_BASE}/pos?action=void-bill`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: btn.dataset.id }) });
        const d = await r.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        pager.reload();
      });
    }
  });
  document.getElementById("billSearchInp").addEventListener("input", () => pager.reload(1));
  pager.reload(1);
}

// 5. ZOMATO & SWIGGY AGGREGATOR ORDERS & RESTAURANT WEBHOOK HUB
async function renderAggregatorsUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;
  let activePlat = "all";
  let lastOrders = [];
  let lastLogs = [];

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🛵 Zomato &amp; Swiggy Live Orders Hub</h3>
        <p style="font-size:12.5px;color:var(--text3);">Per-restaurant webhook sync, kitchen KOT firing, rider OTP &amp; pickup updates, and net payout tracking.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" id="aggLogsBtn">📡 Webhook Logs</button>
        <button class="btn btn-warning btn-sm" id="aggSimBtn">🧪 Test / Manual Order</button>
        <button class="btn btn-primary btn-sm" id="aggSetupBtn">⚙️ Restaurant Setup</button>
      </div>
    </div>

    <div class="stats-grid" id="aggStatsGrid">Loading...</div>

    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-xs btn-primary aggPlatBtn" data-p="all">All Platforms</button>
        <button type="button" class="btn btn-xs btn-secondary aggPlatBtn" data-p="zomato">🔴 Zomato</button>
        <button type="button" class="btn btn-xs btn-secondary aggPlatBtn" data-p="swiggy">🟠 Swiggy</button>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <select id="aggStatusSel" class="form-select" style="width:auto;">
          <option value="active">Active / Open Orders</option>
          <option value="placed">🔔 Awaiting Accept</option>
          <option value="accepted">✅ Accepted</option>
          <option value="preparing">🔥 Cooking Now</option>
          <option value="ready_for_pickup">📦 Ready for Rider</option>
          <option value="dispatched">🛵 Dispatched</option>
          <option value="delivered">✔️ Delivered &amp; Billed</option>
          <option value="cancelled">❌ Cancelled / Rejected</option>
          <option value="all">All History</option>
        </select>
        <button type="button" class="btn btn-xs btn-outline" id="aggRefreshBtn">🔄 Refresh</button>
      </div>
    </div>

    <div class="table-container">
      <table class="data-table">
        <thead>
          <tr>
            <th>Platform / Order #</th>
            <th>Customer &amp; Address</th>
            <th>Dishes &amp; KOT</th>
            <th>Total / Net Payout</th>
            <th>Rider &amp; OTP</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="aggOrdersBody"></tbody>
      </table>
    </div>
  `;

  function openWebhookLogsModal() {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box" style="max-width:780px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3>📡 Zomato &amp; Swiggy Webhook &amp; Sync Logs</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <div class="table-container">
        <table class="data-table">
          <thead><tr><th>Time</th><th>Platform</th><th>Dir</th><th>Event / Ext ID</th><th>HTTP</th><th>Details</th></tr></thead>
          <tbody>
            ${lastLogs.map((l) => `
              <tr>
                <td>${formatDateTime(l.created_at)}</td>
                <td><span class="badge" style="background:${l.platform === "swiggy" ? "#fc8019" : "#e23744"};color:${l.platform === "swiggy" ? "#111827" : "#fff"};">${esc(l.platform).toUpperCase()}</span></td>
                <td>${l.direction === "outbound" ? "OUT ↗" : "IN ↙"}</td>
                <td><strong>${esc(l.event_type)}</strong><br><small>${esc(l.external_order_id || "—")}</small></td>
                <td><span class="badge ${l.http_status < 300 ? "badge-success" : "badge-danger"}">${l.http_status}</span></td>
                <td style="font-size:11.5px;">${esc(l.response_note || "—")}</td>
              </tr>
            `).join("") || `<tr><td colspan="6" style="text-align:center;">No webhook activity logged yet.</td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Close</button></div>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
  }

  async function openSetupModal() {
    const r = await fetch(`${API_BASE}/orders?action=aggregator-config-get&restaurant_id=${targetRest}`, { headers: authHeaders() });
    const d = await r.json();
    if (!d.success) return showToast(d.error || "Failed to load config", "error");
    const c = d.config || {};
    const urls = d.webhook_urls || {};

    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box" style="max-width:720px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3>⚙️ Zomato &amp; Swiggy Integration — ${esc(d.restaurant?.name || `Branch #${targetRest}`)}</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <form id="aggCfgForm">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:14px;">
          <div class="card" style="background:var(--bg-primary);padding:12px;border-color:rgba(226,55,68,0.4);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <strong>🔴 Zomato Partner</strong>
              <label style="font-size:12px;font-weight:700;"><input type="checkbox" id="agZEn" ${c.zomato_enabled ? "checked" : ""}> Active</label>
            </div>
            <div class="form-group"><label class="form-label">Zomato Outlet / Res ID</label><input id="agZId" class="form-input" value="${esc(c.zomato_restaurant_id || "")}" placeholder="e.g. 19482011"></div>
            <div class="form-group"><label class="form-label">Partner API Key / Token</label><input id="agZKey" class="form-input" value="${esc(c.zomato_api_key || "")}" placeholder="Optional outbound token"></div>
            <div class="form-group"><label class="form-label">Partner Status Callback URL</label><input id="agZCb" class="form-input" value="${esc(c.zomato_callback_url || "")}" placeholder="https://partner.zomato.com/..."></div>
            <div class="form-group"><label class="form-label">Webhook Secret (x-webhook-secret / HMAC)</label><input id="agZSec" class="form-input" value="${esc(c.zomato_webhook_secret || "")}"></div>
            <div class="form-group"><label class="form-label">Commission (%) &amp; Auto-Accept</label>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="number" step="0.5" id="agZComm" class="form-input" style="width:90px;" value="${c.zomato_commission_pct ?? 22}">
                <label style="font-size:12px;"><input type="checkbox" id="agZAuto" ${c.zomato_auto_accept ? "checked" : ""}> Auto-Accept &amp; Fire KOT</label>
              </div>
            </div>
            <div style="font-size:11px;margin-top:6px;word-break:break-all;color:var(--text3);">
              Webhook URL: <code>${esc(urls.zomato || "")}</code>
              <button type="button" class="btn btn-xs btn-outline copyUrlBtn" data-url="${esc(urls.zomato || "")}" style="margin-top:4px;">📋 Copy Zomato URL</button>
            </div>
          </div>

          <div class="card" style="background:var(--bg-primary);padding:12px;border-color:rgba(252,128,25,0.45);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <strong>🟠 Swiggy Partner</strong>
              <label style="font-size:12px;font-weight:700;"><input type="checkbox" id="agSEn" ${c.swiggy_enabled ? "checked" : ""}> Active</label>
            </div>
            <div class="form-group"><label class="form-label">Swiggy Restaurant ID</label><input id="agSId" class="form-input" value="${esc(c.swiggy_restaurant_id || "")}" placeholder="e.g. 582910"></div>
            <div class="form-group"><label class="form-label">Partner API Key / Token</label><input id="agSKey" class="form-input" value="${esc(c.swiggy_api_key || "")}" placeholder="Optional outbound token"></div>
            <div class="form-group"><label class="form-label">Partner Status Callback URL</label><input id="agSCb" class="form-input" value="${esc(c.swiggy_callback_url || "")}" placeholder="https://partner.swiggy.com/..."></div>
            <div class="form-group"><label class="form-label">Webhook Secret (x-webhook-secret / HMAC)</label><input id="agSSec" class="form-input" value="${esc(c.swiggy_webhook_secret || "")}"></div>
            <div class="form-group"><label class="form-label">Commission (%) &amp; Auto-Accept</label>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="number" step="0.5" id="agSComm" class="form-input" style="width:90px;" value="${c.swiggy_commission_pct ?? 23}">
                <label style="font-size:12px;"><input type="checkbox" id="agSAuto" ${c.swiggy_auto_accept ? "checked" : ""}> Auto-Accept &amp; Fire KOT</label>
              </div>
            </div>
            <div style="font-size:11px;margin-top:6px;word-break:break-all;color:var(--text3);">
              Webhook URL: <code>${esc(urls.swiggy || "")}</code>
              <button type="button" class="btn btn-xs btn-outline copyUrlBtn" data-url="${esc(urls.swiggy || "")}" style="margin-top:4px;">📋 Copy Swiggy URL</button>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary closeM">Cancel</button>
          <button type="submit" class="btn btn-primary">💾 Save Aggregator Settings</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelectorAll(".copyUrlBtn").forEach((b) => b.onclick = async () => {
      await navigator.clipboard?.writeText(b.dataset.url);
      showToast("Webhook URL copied!", "success");
    });
    ov.querySelector("#aggCfgForm").onsubmit = async (e) => {
      e.preventDefault();
      const sRes = await fetch(`${API_BASE}/orders?action=aggregator-config-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          restaurant_id: targetRest,
          zomato_enabled: ov.querySelector("#agZEn").checked,
          zomato_restaurant_id: ov.querySelector("#agZId").value.trim(),
          zomato_api_key: ov.querySelector("#agZKey").value.trim(),
          zomato_callback_url: ov.querySelector("#agZCb").value.trim(),
          zomato_webhook_secret: ov.querySelector("#agZSec").value.trim(),
          zomato_commission_pct: ov.querySelector("#agZComm").value,
          zomato_auto_accept: ov.querySelector("#agZAuto").checked,
          swiggy_enabled: ov.querySelector("#agSEn").checked,
          swiggy_restaurant_id: ov.querySelector("#agSId").value.trim(),
          swiggy_api_key: ov.querySelector("#agSKey").value.trim(),
          swiggy_callback_url: ov.querySelector("#agSCb").value.trim(),
          swiggy_webhook_secret: ov.querySelector("#agSSec").value.trim(),
          swiggy_commission_pct: ov.querySelector("#agSComm").value,
          swiggy_auto_accept: ov.querySelector("#agSAuto").checked
        })
      });
      const sd = await sRes.json();
      showToast(sd.message || sd.error, sd.success ? "success" : "error");
      ov.remove();
    };
  }

  async function openCreateOrderModal() {
    const itemsRes = await fetch(`${API_BASE}/inventory?action=items-list&restaurant_id=${targetRest}&available=true`, { headers: authHeaders() });
    const dishes = (await itemsRes.json()).items || [];
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3>🧪 Simulate / Enter Zomato or Swiggy Order</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <form id="aggNewForm">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Platform *</label>
            <select id="anPlat" class="form-select"><option value="zomato">🔴 Zomato</option><option value="swiggy">🟠 Swiggy</option></select>
          </div>
          <div class="form-group"><label class="form-label">External Order ID</label><input id="anExtId" class="form-input" placeholder="Auto-generated if blank"></div>
          <div class="form-group"><label class="form-label">Customer Name *</label><input id="anCust" class="form-input" required value="Ananya Sharma"></div>
          <div class="form-group"><label class="form-label">Customer Phone</label><input id="anPhone" class="form-input" value="9876543210"></div>
          <div class="form-group"><label class="form-label">Dish to Order</label>
            <select id="anDish" class="form-select">
              <option value="">Auto-Pick Signature Dishes</option>
              ${dishes.map((d) => `<option value="${d.id}" data-name="${esc(d.name)}" data-price="${Number(d.price)}">${esc(d.name)} (₹${Number(d.price).toFixed(0)})</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="form-label">Qty &amp; Rider OTP</label>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
              <input type="number" min="1" id="anQty" class="form-input" value="2">
              <input id="anOtp" class="form-input" value="4821" placeholder="OTP">
            </div>
          </div>
        </div>
        <div class="form-group"><label class="form-label">Delivery Address</label><input id="anAddr" class="form-input" value="Near V.S.M College, Main Road, Ramachandrapuram"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary closeM">Cancel</button>
          <button type="submit" class="btn btn-primary">🛵 Push Order to Store Queue</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#aggNewForm").onsubmit = async (e) => {
      e.preventDefault();
      const selDish = ov.querySelector("#anDish");
      const opt = selDish.options[selDish.selectedIndex];
      const items = opt?.value
        ? [{ menu_item_id: Number(opt.value), name: opt.dataset.name, quantity: Number(ov.querySelector("#anQty").value || 1), unit_price: Number(opt.dataset.price || 0) }]
        : [];
      const res = await fetch(`${API_BASE}/orders?action=aggregator-order-create-test`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          restaurant_id: targetRest,
          platform: ov.querySelector("#anPlat").value,
          external_order_id: ov.querySelector("#anExtId").value.trim() || null,
          customer_name: ov.querySelector("#anCust").value.trim(),
          customer_phone: ov.querySelector("#anPhone").value.trim(),
          delivery_address: ov.querySelector("#anAddr").value.trim(),
          rider_otp: ov.querySelector("#anOtp").value.trim(),
          is_simulation: true,
          items
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  function openEditAggModal(ao) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3>✏️ Edit Delivery Details — ${esc(ao.platform.toUpperCase())} #${esc(ao.external_short_code || ao.external_order_id)}</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <form id="aggEdForm">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Rider / Valet Name</label><input id="aeRider" class="form-input" value="${esc(ao.rider_name || "")}"></div>
          <div class="form-group"><label class="form-label">Rider Phone</label><input id="aeRPhone" class="form-input" value="${esc(ao.rider_phone || "")}"></div>
          <div class="form-group"><label class="form-label">Pickup OTP</label><input id="aeOtp" class="form-input" value="${esc(ao.rider_otp || "")}"></div>
          <div class="form-group"><label class="form-label">Prep ETA (Mins)</label><input type="number" min="5" max="90" id="aePrep" class="form-input" value="${ao.prep_time_mins || 20}"></div>
          <div class="form-group"><label class="form-label">Packaging Charge (₹)</label><input type="number" step="0.01" id="aePack" class="form-input" value="${Number(ao.packaging_charge || 0)}"></div>
          <div class="form-group"><label class="form-label">Special Note</label><input id="aeNote" class="form-input" value="${esc(ao.notes || "")}"></div>
        </div>
        <div class="form-group"><label class="form-label">Delivery Address</label><input id="aeAddr" class="form-input" value="${esc(ao.delivery_address || "")}"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary closeM">Cancel</button>
          <button type="submit" class="btn btn-primary">💾 Update Delivery</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#aggEdForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/orders?action=aggregator-order-edit`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: ao.id,
          rider_name: ov.querySelector("#aeRider").value.trim(),
          rider_phone: ov.querySelector("#aeRPhone").value.trim(),
          rider_otp: ov.querySelector("#aeOtp").value.trim(),
          prep_time_mins: ov.querySelector("#aePrep").value,
          packaging_charge: ov.querySelector("#aePack").value,
          notes: ov.querySelector("#aeNote").value.trim(),
          delivery_address: ov.querySelector("#aeAddr").value.trim()
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  async function updateAggStatus(id, status, rejectionReason = null) {
    const res = await fetch(`${API_BASE}/orders?action=aggregator-order-status`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({ id, status, rejection_reason: rejectionReason })
    });
    const d = await res.json();
    if (!d.success) return showToast(d.error || "Update failed", "error");
    showToast(d.message, "success");
    if (status === "accepted" && d.kot) {
      window.ThermalPrinter.printThermalKOT({ kot: d.kot, items: d.kot_items, restaurant: d.restaurant });
    }
    load();
  }

  async function load() {
    if (!document.getElementById("aggOrdersBody")) return;
    const statusVal = document.getElementById("aggStatusSel")?.value || "active";
    const res = await fetch(`${API_BASE}/orders?action=aggregator-orders-list&restaurant_id=${effRest}&platform=${activePlat}&status=${statusVal}`, { headers: authHeaders() });
    const d = await res.json();
    if (!d.success) return showToast(d.error || "Failed to load aggregator orders", "error");

    lastOrders = d.orders || [];
    lastLogs = d.webhook_logs || [];
    const sm = d.summary || {};

    document.getElementById("aggStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">🔴</div><div><div class="stat-value">${sm.zomato_orders || 0}</div><div class="stat-label">Zomato Orders</div></div></div>
      <div class="stat-card"><div class="stat-icon">🟠</div><div><div class="stat-value">${sm.swiggy_orders || 0}</div><div class="stat-label">Swiggy Orders</div></div></div>
      <div class="stat-card"><div class="stat-icon">🔔</div><div><div class="stat-value" style="color:var(--warning);">${sm.pending_accept || 0}</div><div class="stat-label">Awaiting Accept</div></div></div>
      <div class="stat-card"><div class="stat-icon">🔥</div><div><div class="stat-value">${sm.preparing_count || 0}</div><div class="stat-label">Cooking / Accepted</div></div></div>
      <div class="stat-card"><div class="stat-icon">🛵</div><div><div class="stat-value">${(sm.ready_count || 0) + (sm.dispatched_count || 0)}</div><div class="stat-label">Ready / Out for Delivery</div></div></div>
      <div class="stat-card"><div class="stat-icon">💰</div><div><div class="stat-value" style="color:var(--success);">${formatCurrency(sm.net_payout_total)}</div><div class="stat-label">Est. Net Payout</div></div></div>
    `;

    document.getElementById("aggOrdersBody").innerHTML = lastOrders.map((ao) => {
      const isSw = ao.platform === "swiggy";
      const platBadge = isSw
        ? `<span class="badge" style="background:#fc8019;color:#111827;">🟠 SWIGGY</span>`
        : `<span class="badge" style="background:#e23744;color:#fff;">🔴 ZOMATO</span>`;
      const st = ao.aggregator_status;
      return `
        <tr>
          <td>
            ${platBadge}
            <div style="margin-top:4px;"><strong>#${esc(ao.external_short_code || ao.external_order_id)}</strong></div>
            <small style="color:var(--text3);">${esc(ao.order_number)} • ${esc(ao.restaurant_name || "")}</small>
            <div style="font-size:11px;color:var(--text3);">${formatDateTime(ao.created_at)}</div>
          </td>
          <td>
            <strong>${esc(ao.customer_name || "Online Guest")}</strong>
            ${ao.customer_phone ? `<div style="font-size:11.5px;">📱 ${esc(ao.customer_phone)}</div>` : ""}
            ${ao.delivery_address ? `<div style="font-size:11px;color:var(--text3);max-width:210px;">📍 ${esc(ao.delivery_address)}</div>` : ""}
          </td>
          <td>
            <div style="font-size:12px;">${(ao.items || []).map((i) => `<strong>${i.quantity}×</strong> ${esc(i.item_name)}`).join("<br>")}</div>
            ${ao.kot ? `<span class="badge badge-info" style="margin-top:4px;">🔥 ${esc(ao.kot.kot_number)} (${esc(ao.kot.status)})</span>` : ""}
          </td>
          <td>
            <strong>${formatCurrency(ao.grand_total)}</strong>
            <div style="font-size:11px;color:var(--success);">Net: ${formatCurrency(ao.net_payout)}</div>
            <div style="font-size:10.5px;color:var(--text3);">Comm: -${formatCurrency(ao.commission_amount)}</div>
          </td>
          <td>
            ${ao.rider_name ? `<strong>${esc(ao.rider_name)}</strong>` : `<span style="color:var(--text3);font-size:11.5px;">Assigning rider...</span>`}
            ${ao.rider_phone ? `<div style="font-size:11px;">📞 ${esc(ao.rider_phone)}</div>` : ""}
            ${ao.rider_otp ? `<div style="margin-top:2px;"><span class="badge badge-warning">OTP: ${esc(ao.rider_otp)}</span></div>` : ""}
            <div style="font-size:10.5px;color:var(--text3);">⏱️ ${ao.prep_time_mins || 20}m prep</div>
          </td>
          <td>
            <span class="badge ${st === "delivered" || st === "ready_for_pickup" ? "badge-success" : st === "rejected" || st === "cancelled" ? "badge-danger" : "badge-warning"}">${esc(ao.status_label || st)}</span>
          </td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;max-width:220px;">
              ${st === "placed" ? `<button class="btn btn-xs btn-success aggActBtn" data-id="${ao.id}" data-st="accepted">✅ Accept &amp; KOT</button>` : ""}
              ${st === "accepted" ? `<button class="btn btn-xs btn-warning aggActBtn" data-id="${ao.id}" data-st="preparing">🔥 Cooking</button>` : ""}
              ${st === "accepted" || st === "preparing" ? `<button class="btn btn-xs btn-primary aggActBtn" data-id="${ao.id}" data-st="ready_for_pickup">📦 Food Ready</button>` : ""}
              ${st === "ready_for_pickup" ? `<button class="btn btn-xs btn-warning aggActBtn" data-id="${ao.id}" data-st="dispatched">🛵 Hand to Rider</button>` : ""}
              ${st === "ready_for_pickup" || st === "dispatched" ? `<button class="btn btn-xs btn-success aggActBtn" data-id="${ao.id}" data-st="delivered">✔️ Delivered</button>` : ""}
              <button class="btn btn-xs btn-secondary editAggBtn" data-id="${ao.id}">✏️ Edit</button>
              ${st === "placed" ? `<button class="btn btn-xs btn-danger rejAggBtn" data-id="${ao.id}">❌ Reject</button>` : ""}
            </div>
          </td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--text3);">No Zomato or Swiggy orders yet. Click "⚙️ Restaurant Setup" to configure webhooks or "🧪 Test / Manual Order" to test the live flow.</td></tr>`;

    sub.querySelectorAll(".aggActBtn").forEach((b) => b.onclick = () => updateAggStatus(b.dataset.id, b.dataset.st));
    sub.querySelectorAll(".editAggBtn").forEach((b) => b.onclick = () => {
      const ao = lastOrders.find((x) => x.id == b.dataset.id);
      if (ao) openEditAggModal(ao);
    });
    sub.querySelectorAll(".rejAggBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Reject Online Order?", "Reject this order on Zomato/Swiggy?"))) return;
      updateAggStatus(b.dataset.id, "rejected", "Out of stock / kitchen busy");
    });
  }

  sub.querySelectorAll(".aggPlatBtn").forEach((b) => b.onclick = () => {
    activePlat = b.dataset.p;
    sub.querySelectorAll(".aggPlatBtn").forEach((x) => {
      x.classList.toggle("btn-primary", x === b);
      x.classList.toggle("btn-secondary", x !== b);
    });
    load();
  });
  on("aggStatusSel", "change", load);
  on("aggRefreshBtn", "click", load);
  on("aggSetupBtn", "click", openSetupModal);
  on("aggSimBtn", "click", openCreateOrderModal);
  on("aggLogsBtn", "click", openWebhookLogsModal);

  load();
  const aggTimer = setInterval(() => {
    if (!document.getElementById("aggOrdersBody")) return clearInterval(aggTimer);
    load();
  }, 8000);
}
