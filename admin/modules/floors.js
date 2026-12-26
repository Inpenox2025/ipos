// ═══════════════════════════════════════════════════
// FLOORS, TABLES, QR STAND GENERATOR & BOOKINGS MODULE
// ═══════════════════════════════════════════════════

window.renderFloorsModule = async function (tabKey, container) {
  const tabs = [
    { key: "tbl_floor_map", label: "Live Floor & Table Map", icon: "🗺️" },
    { key: "tbl_manage", label: "Manage Floors & Tables", icon: "🪑" },
    { key: "tbl_qr_codes", label: "Table QR Codes & Print", icon: "📷" },
    { key: "tbl_bookings", label: "Table Reservations", icon: "📅" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="floorsSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("floorsSubContent");
  if (bar.activeKey === "tbl_manage") return renderManageFloorsTables(sub);
  if (bar.activeKey === "tbl_qr_codes") return renderTableQrPrintUI(sub);
  if (bar.activeKey === "tbl_bookings") return renderBookingsUI(sub);
  return renderLiveFloorMap(sub);
};

window.registerModuleRoute(["tbl_floor_map", "tbl_manage", "tbl_qr_codes", "tbl_bookings"], window.renderFloorsModule);

// 1. LIVE FLOOR & TABLE MAP (OCCUPIED / AVAILABLE / PENDING QR / RESERVED)
async function renderLiveFloorMap(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🗺️ Live Floor &amp; Table Status</h3>
        <div style="display:flex;gap:12px;font-size:12px;margin-top:4px;flex-wrap:wrap;">
          <span>🟢 Available</span><span>🟠 Pending QR Review</span><span>🔴 Occupied</span><span>🟣 Reserved</span>
        </div>
      </div>
      <button class="btn btn-secondary btn-sm" id="fmRefreshBtn">🔄 Refresh Map</button>
    </div>
    <div id="fmContent">Loading floors...</div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/tables?action=floor-map&restaurant_id=${restId}`, { headers: authHeaders() });
    const data = await res.json();
    const floors = data.floors || [];
    const tables = data.tables || [];
    const wrap = document.getElementById("fmContent");

    if (!tables.length) {
      wrap.innerHTML = `<div style="padding:32px;text-align:center;color:var(--text3);">No tables configured yet. Add floors and tables in Manage Floors &amp; Tables.</div>`;
      return;
    }

    wrap.innerHTML = floors.map((f) => {
      const fTables = tables.filter((t) => t.floor_id === f.id);
      return `
        <div style="margin-bottom:20px;">
          <h4 style="font-size:14px;font-weight:700;color:var(--primary-light);margin-bottom:10px;">🏢 ${esc(f.name)} (${fTables.length} tables)</h4>
          <div class="tables-grid">
            ${fTables.map((t) => {
              const ord = t.active_order;
              const isPendingQr = ord && ord.review_status === "pending_review";
              const cls = isPendingQr ? "is-pending-qr" : t.status === "occupied" ? "is-occupied" : t.status === "reserved" ? "is-reserved" : "is-available";
              const mins = t.occupied_since ? Math.max(0, Math.round((Date.now() - new Date(t.occupied_since).getTime()) / 60000)) : 0;
              return `
                <div class="table-tile ${cls}" data-id="${t.id}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong style="font-size:16px;">${esc(t.table_code)}</strong>
                    <span class="badge ${isPendingQr ? "badge-warning" : t.status === "occupied" ? "badge-danger" : t.status === "reserved" ? "badge-purple" : "badge-success"}">
                      ${isPendingQr ? "QR ORDER!" : esc(t.status).toUpperCase()}
                    </span>
                  </div>
                  <div style="font-size:12px;color:var(--text3);margin-top:4px;">👥 ${t.capacity} seats • ${esc(t.table_name || "")}</div>
                  ${ord ? `
                    <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12.5px;">
                      <div><strong>${esc(ord.order_number)}</strong> (${ord.items_count} items)</div>
                      <div style="font-weight:800;color:var(--warning);font-size:15px;">${formatCurrency(ord.grand_total)}</div>
                      <div style="font-size:11px;color:var(--text3);">⏱️ ${mins} mins occupied</div>
                    </div>
                  ` : t.active_booking ? `
                    <div style="margin-top:8px;font-size:12px;color:#c4b5fd;">📅 ${esc(t.active_booking.customer_name)} @ ${esc(t.active_booking.booking_time)}</div>
                  ` : `<div style="margin-top:8px;font-size:12px;color:var(--success);">Ready for guests</div>`}
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    }).join("");

    wrap.querySelectorAll(".table-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        const t = tables.find((x) => x.id == tile.dataset.id);
        if (!t) return;
        const ov = document.createElement("div");
        ov.className = "modal-overlay";
        ov.innerHTML = `
          <div class="modal-box" style="max-width:440px;">
            <h3>🪑 Table ${esc(t.table_code)} — ${esc(t.floor_name || "")}</h3>
            <p style="font-size:13px;color:var(--text3);margin:6px 0 14px;">Status: <strong>${esc(t.status).toUpperCase()}</strong> • Capacity: ${t.capacity} seats</p>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${t.active_order?.review_status === "pending_review" ? `<button class="btn btn-warning" id="tmReviewQrBtn">📲 Review Incoming QR Order</button>` : ""}
              <button class="btn btn-primary" id="tmOpenPosBtn">🧾 Open Table in Quick POS / Add Items</button>
              ${t.active_order ? `<button class="btn btn-success" id="tmSettleBtn">💳 Settle Bill &amp; Free Table</button>` : ""}
              ${t.status === "available" ? `<button class="btn btn-secondary" id="tmOccupyBtn">🔴 Mark Occupied (Walk-in)</button>` : ""}
              ${t.status !== "available" && !t.active_order ? `<button class="btn btn-success" id="tmFreeBtn">🟢 Free Up Table for Next Guests</button>` : ""}
              <a href="/menu.html?r=${t.restaurant_id}&t=${t.id}&code=${encodeURIComponent(t.qr_token)}" target="_blank" class="btn btn-outline">🔗 Preview Customer QR Menu</a>
              <button class="btn btn-secondary closeM">Close</button>
            </div>
          </div>
        `;
        document.body.appendChild(ov);
        ov.querySelector(".closeM").onclick = () => ov.remove();
        ov.querySelector("#tmReviewQrBtn")?.addEventListener("click", () => { ov.remove(); window.switchTab("pos_qr_review"); });
        ov.querySelector("#tmOpenPosBtn").onclick = () => { ov.remove(); window._posPreselectTableId = t.id; window.switchTab("pos_billing"); };
        ov.querySelector("#tmSettleBtn")?.addEventListener("click", async () => {
          ov.remove();
          const res2 = await fetch(`${API_BASE}/orders?action=get-details&id=${t.active_order.id}`, { headers: authHeaders() });
          const od = await res2.json();
          if (od.success) window.openSettleBillModal(od.order, load);
        });
        ov.querySelector("#tmOccupyBtn")?.addEventListener("click", async () => {
          await fetch(`${API_BASE}/tables?action=table-occupy`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: t.id }) });
          ov.remove(); load();
        });
        ov.querySelector("#tmFreeBtn")?.addEventListener("click", async () => {
          await fetch(`${API_BASE}/tables?action=table-free`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: t.id }) });
          ov.remove(); load();
        });
      });
    });
  }

  document.getElementById("fmRefreshBtn").onclick = load;
  load();
}

// 2. MANAGE FLOORS & TABLES
async function renderManageFloorsTables(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <h3>🪑 Floors &amp; Tables Configuration</h3>
      <div style="display:flex;gap:8px;">
        <button class="btn btn-secondary" id="addFloorBtn">+ Add Floor</button>
        <button class="btn btn-primary" id="addTableBtn">+ Add Table</button>
      </div>
    </div>
    <div id="mtContent">Loading...</div>
  `;

  async function load() {
    const [fRes, tRes] = await Promise.all([
      fetch(`${API_BASE}/tables?action=floors-list&restaurant_id=${targetRest}`, { headers: authHeaders() }),
      fetch(`${API_BASE}/tables?action=tables-list&restaurant_id=${targetRest}`, { headers: authHeaders() })
    ]);
    const floors = (await fRes.json()).floors || [];
    const tables = (await tRes.json()).tables || [];

    document.getElementById("mtContent").innerHTML = `
      <div class="table-container" style="margin-bottom:18px;">
        <table class="data-table"><thead><tr><th>Floor Name</th><th>Description</th><th>Sort</th><th>Actions</th></tr></thead>
          <tbody>${floors.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${esc(f.description || "—")}</td><td>${f.sort_order}</td><td><button class="btn btn-xs btn-danger delFloorBtn" data-id="${f.id}">Delete</button></td></tr>`).join("")}</tbody>
        </table>
      </div>
      <div class="table-container">
        <table class="data-table"><thead><tr><th>Table Code</th><th>Name</th><th>Floor</th><th>Seats</th><th>Shape</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${tables.map((t) => `<tr><td><strong>${esc(t.table_code)}</strong></td><td>${esc(t.table_name)}</td><td>${esc(t.floor_name)}</td><td>${t.capacity}</td><td>${esc(t.shape)}</td><td>${esc(t.status)}</td><td><button class="btn btn-xs btn-danger delTblBtn" data-id="${t.id}">Delete</button></td></tr>`).join("")}</tbody>
        </table>
      </div>
    `;

    sub.querySelectorAll(".delFloorBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Delete Floor?", "This hides the floor and its tables."))) return;
      await fetch(`${API_BASE}/tables?action=floor-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
    sub.querySelectorAll(".delTblBtn").forEach((b) => b.onclick = async () => {
      const r = await fetch(`${API_BASE}/tables?action=table-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      const d = await r.json();
      if (!d.success) showToast(d.error, "error");
      load();
    });

    document.getElementById("addFloorBtn").onclick = () => {
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box"><h3>🏢 Add Floor</h3><form id="flForm" style="margin-top:10px;">
        <div class="form-group"><label class="form-label">Floor Name *</label><input id="flName" class="form-input" required placeholder="e.g. Rooftop Lounge"></div>
        <div class="form-group"><label class="form-label">Description</label><input id="flDesc" class="form-input"></div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">Save Floor</button></div>
      </form></div>`;
      document.body.appendChild(ov);
      ov.querySelector(".closeM").onclick = () => ov.remove();
      ov.querySelector("#flForm").onsubmit = async (e) => {
        e.preventDefault();
        await fetch(`${API_BASE}/tables?action=floor-save`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ restaurant_id: targetRest, name: ov.querySelector("#flName").value.trim(), description: ov.querySelector("#flDesc").value.trim() }) });
        ov.remove(); load();
      };
    };

    document.getElementById("addTableBtn").onclick = () => {
      if (!floors.length) return showToast("Create a floor first.", "warning");
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box"><h3>🪑 Add Dining Table</h3><form id="tbForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Floor *</label><select id="tbFloor" class="form-select">${floors.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></div>
          <div class="form-group"><label class="form-label">Table Code *</label><input id="tbCode" class="form-input" required placeholder="e.g. AC-07"></div>
          <div class="form-group"><label class="form-label">Table Name</label><input id="tbName" class="form-input" placeholder="e.g. Table 7"></div>
          <div class="form-group"><label class="form-label">Seats</label><input type="number" id="tbCap" class="form-input" value="4" min="1"></div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">Save &amp; Generate QR</button></div>
      </form></div>`;
      document.body.appendChild(ov);
      ov.querySelector(".closeM").onclick = () => ov.remove();
      ov.querySelector("#tbForm").onsubmit = async (e) => {
        e.preventDefault();
        await fetch(`${API_BASE}/tables?action=table-save`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({
            restaurant_id: targetRest, floor_id: ov.querySelector("#tbFloor").value,
            table_code: ov.querySelector("#tbCode").value.trim(), table_name: ov.querySelector("#tbName").value.trim(),
            capacity: ov.querySelector("#tbCap").value
          })
        });
        ov.remove(); load();
      };
    };
  }
  load();
}

// 3. TABLE QR CODES GENERATOR & PRINT SHEET
async function renderTableQrPrintUI(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">📷 Table QR Codes for Menu Browsing &amp; Ordering</h3>
        <p style="font-size:12.5px;color:var(--text3);">Print A4 standee cards or thermal stickers to paste on each dining table.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" id="printAllQrA4Btn">🖨️ Print A4 Table QR Sheet</button>
        <button class="btn btn-secondary" id="printAllQrThermalBtn">🧾 Print Thermal QR Stickers</button>
      </div>
    </div>
    <div id="qrCardsGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;">Loading QR codes...</div>
  `;

  async function load() {
    const res = await fetch(`${API_BASE}/tables?action=tables-list&restaurant_id=${restId}`, { headers: authHeaders() });
    const tables = (await res.json()).tables || [];
    const origin = window.location.origin;

    document.getElementById("qrCardsGrid").innerHTML = tables.map((t) => {
      const url = `${origin}/menu.html?r=${t.restaurant_id}&t=${t.id}&code=${encodeURIComponent(t.qr_token)}`;
      const qrSvg = window.generateQRCodeSVG(url, 140);
      return `
        <div class="card" style="background:var(--bg-primary);text-align:center;padding:16px;">
          <div style="font-weight:800;font-size:16px;">${esc(t.table_code)}</div>
          <div style="font-size:12px;color:var(--text3);margin-bottom:10px;">${esc(t.floor_name || "")} • ${t.capacity} Seats</div>
          <div style="margin:0 auto 10px;">${qrSvg}</div>
          <div style="display:flex;gap:6px;justify-content:center;flex-wrap:wrap;">
            <a href="${esc(url)}" target="_blank" class="btn btn-xs btn-primary">Open</a>
            <button class="btn btn-xs btn-secondary copyQrBtn" data-url="${esc(url)}">Copy Link</button>
            <button class="btn btn-xs btn-outline regenQrBtn" data-id="${t.id}">🔄 Regen</button>
          </div>
        </div>
      `;
    }).join("");

    sub.querySelectorAll(".copyQrBtn").forEach((b) => b.onclick = async () => {
      await navigator.clipboard?.writeText(b.dataset.url);
      showToast("Table QR URL copied!", "success");
    });
    sub.querySelectorAll(".regenQrBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Regenerate QR?", "Old printed sticker for this table will stop working."))) return;
      await fetch(`${API_BASE}/tables?action=qr-regenerate`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });

    function openQrPrintSheet(mode) {
      const win = window.open("", "_blank", "width=920,height=840");
      if (!win) return showToast("Allow popups to print QR sheets", "warning");
      const cardsHtml = tables.map((t) => {
        const url = `${origin}/menu.html?r=${t.restaurant_id}&t=${t.id}&code=${encodeURIComponent(t.qr_token)}`;
        return `
          <div class="qr-card">
            <div class="rest">${esc(t.restaurant_name || "Sree Akshaya Inn")}</div>
            <div class="tbl">TABLE ${esc(t.table_code)}</div>
            <div class="flr">${esc(t.floor_name || "")}</div>
            <div class="svg-wrap">${window.generateQRCodeSVG(url, mode === "thermal" ? 130 : 150)}</div>
            <div class="cta">SCAN TO BROWSE MENU &amp; ORDER</div>
          </div>
        `;
      }).join("");
      win.document.write(`<!DOCTYPE html><html><head><title>Table QR Codes</title><style>
        @page { size: ${mode === "thermal" ? "80mm auto" : "A4 portrait"}; margin: ${mode === "thermal" ? "2mm" : "10mm"}; }
        body { font-family: Arial, sans-serif; color: #000; margin: 0; }
        .grid { display: ${mode === "thermal" ? "flex; flex-direction: column; gap: 14px; width: 72mm; margin: 0 auto;" : "grid; grid-template-columns: repeat(3, 1fr); gap: 12px;"}; }
        .qr-card { border: 2px solid #991b1b; border-radius: 10px; padding: 12px; text-align: center; page-break-inside: avoid; }
        .rest { font-size: 12px; font-weight: 800; color: #991b1b; text-transform: uppercase; }
        .tbl { font-size: 20px; font-weight: 900; margin-top: 2px; }
        .flr { font-size: 11px; color: #475569; margin-bottom: 8px; }
        .cta { font-size: 10.5px; font-weight: 800; margin-top: 8px; letter-spacing: 0.4px; }
        @media print { .no-print { display: none; } }
      </style></head><body>
        <div class="no-print" style="padding:12px;text-align:center;"><button onclick="window.print()" style="padding:8px 18px;font-weight:bold;cursor:pointer;">🖨️ Print QR Sheet</button></div>
        <div class="grid">${cardsHtml}</div>
        <script>setTimeout(() => window.print(), 300);</script>
      </body></html>`);
      win.document.close();
    }

    document.getElementById("printAllQrA4Btn").onclick = () => openQrPrintSheet("a4");
    document.getElementById("printAllQrThermalBtn").onclick = () => openQrPrintSheet("thermal");
  }
  load();
}

// 4. TABLE RESERVATIONS & BOOKINGS
async function renderBookingsUI(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <h3>📅 Table Bookings &amp; Reservations</h3>
      <button class="btn btn-secondary btn-sm" id="bkReloadBtn">🔄 Refresh</button>
    </div>
    <div class="table-container">
      <table class="data-table"><thead><tr><th>Code</th><th>Guest</th><th>Date &amp; Time</th><th>Guests</th><th>Floor / Table</th><th>Status</th><th>Actions</th></tr></thead><tbody id="bkBody"></tbody></table>
    </div>
  `;

  async function load() {
    const [bRes, tRes] = await Promise.all([
      fetch(`${API_BASE}/tables?action=bookings-list&restaurant_id=${restId}`, { headers: authHeaders() }),
      fetch(`${API_BASE}/tables?action=tables-list&restaurant_id=${restId}`, { headers: authHeaders() })
    ]);
    const bookings = (await bRes.json()).bookings || [];
    const tables = (await tRes.json()).tables || [];

    document.getElementById("bkBody").innerHTML = bookings.map((b) => `
      <tr>
        <td><strong>${esc(b.booking_code)}</strong></td>
        <td><strong>${esc(b.customer_name)}</strong><br><small style="color:var(--text3);">${esc(b.customer_phone)}</small></td>
        <td>${formatDate(b.booking_date)}<br><strong>${esc(b.booking_time)}</strong></td>
        <td>${b.party_size}</td>
        <td>${esc(b.floor_name || "Any")} ${b.table_code ? `• <strong>${esc(b.table_code)}</strong>` : ""}</td>
        <td><span class="badge ${b.status === "seated" ? "badge-danger" : b.status === "confirmed" ? "badge-purple" : "badge-success"}">${esc(b.status).toUpperCase()}</span></td>
        <td>
          ${b.status === "confirmed" ? `
            <select class="form-select bkTblSel" data-id="${b.id}" style="width:120px;display:inline-block;padding:4px 6px;font-size:11.5px;">
              ${tables.filter((t) => t.status === "available").map((t) => `<option value="${t.id}">${esc(t.table_code)} (${t.capacity}p)</option>`).join("")}
            </select>
            <button class="btn btn-xs btn-success bkSeatBtn" data-id="${b.id}">Seat Guest</button>
            <button class="btn btn-xs btn-danger bkCancelBtn" data-id="${b.id}">Cancel</button>
          ` : "—"}
        </td>
      </tr>
    `).join("") || `<tr><td colspan="7" style="text-align:center;">No reservations found.</td></tr>`;

    sub.querySelectorAll(".bkSeatBtn").forEach((btn) => btn.onclick = async () => {
      const sel = sub.querySelector(`.bkTblSel[data-id="${btn.dataset.id}"]`);
      const res = await fetch(`${API_BASE}/tables?action=booking-update-status`, {
        method: "POST", headers: authHeaders(), body: JSON.stringify({ id: btn.dataset.id, status: "seated", table_id: sel?.value || null })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      load();
    });
    sub.querySelectorAll(".bkCancelBtn").forEach((btn) => btn.onclick = async () => {
      await fetch(`${API_BASE}/tables?action=booking-update-status`, {
        method: "POST", headers: authHeaders(), body: JSON.stringify({ id: btn.dataset.id, status: "cancelled" })
      });
      load();
    });
  }

  document.getElementById("bkReloadBtn").onclick = load;
  load();
}
