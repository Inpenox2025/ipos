// ═══════════════════════════════════════════════════
// FLOORS, TABLES, QR STAND GENERATOR & BOOKINGS MODULE
// ═══════════════════════════════════════════════════

window.renderFloorsModule = async function (tabKey, container) {
  const tabs = [
    { key: "tbl_floor_map", label: "Live Table View", icon: "🗺️" },
    { key: "tbl_manage", label: "Edit Halls & Tables", icon: "🪑" },
    { key: "tbl_qr_codes", label: "Print Table QR Codes", icon: "📷" },
    { key: "tbl_bookings", label: "Table Bookings", icon: "📅" }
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
          <tbody>${floors.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${esc(f.description || "—")}</td><td>${f.sort_order ?? 0}</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-xs btn-secondary editFloorBtn" data-id="${f.id}">✏️ Edit</button><button class="btn btn-xs btn-danger delFloorBtn" data-id="${f.id}">Delete</button></div></td></tr>`).join("")}</tbody>
        </table>
      </div>
      <div class="table-container">
        <table class="data-table"><thead><tr><th>Table Code</th><th>Name</th><th>Floor</th><th>Seats</th><th>Shape</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${tables.map((t) => `<tr><td><strong>${esc(t.table_code)}</strong></td><td>${esc(t.table_name)}</td><td>${esc(t.floor_name)}</td><td>${t.capacity}</td><td>${esc(t.shape)}</td><td>${esc(t.status)}</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-xs btn-secondary editTblBtn" data-id="${t.id}">✏️ Edit</button><button class="btn btn-xs btn-danger delTblBtn" data-id="${t.id}">Delete</button></div></td></tr>`).join("")}</tbody>
        </table>
      </div>
    `;

    function openFloorModal(fl = null) {
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${fl ? `✏️ Edit Floor: ${esc(fl.name)}` : "🏢 Add Floor"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
        <form id="flForm" style="margin-top:10px;">
          <div class="form-group"><label class="form-label">Floor Name *</label><input id="flName" class="form-input" required value="${esc(fl?.name || "")}" placeholder="e.g. Rooftop Lounge"></div>
          <div class="form-group"><label class="form-label">Description</label><input id="flDesc" class="form-input" value="${esc(fl?.description || "")}"></div>
          <div class="form-group"><label class="form-label">Sort Order</label><input type="number" id="flSort" class="form-input" value="${fl?.sort_order ?? 1}"></div>
          <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">${fl ? "💾 Update Floor" : "Save Floor"}</button></div>
        </form></div>`;
      document.body.appendChild(ov);
      ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
      ov.querySelector("#flForm").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch(`${API_BASE}/tables?action=floor-save`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({
            id: fl?.id || null,
            restaurant_id: fl?.restaurant_id || targetRest,
            name: ov.querySelector("#flName").value.trim(),
            description: ov.querySelector("#flDesc").value.trim(),
            sort_order: ov.querySelector("#flSort").value
          })
        });
        const d = await res.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        ov.remove(); load();
      };
    }

    function openTableModal(tb = null) {
      if (!floors.length) return showToast("Create a floor first.", "warning");
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${tb ? `✏️ Edit Table ${esc(tb.table_code)}` : "🪑 Add Dining Table"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
        <form id="tbForm" style="margin-top:10px;">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Floor *</label><select id="tbFloor" class="form-select">${floors.map((f) => `<option value="${f.id}" ${Number(tb?.floor_id) === Number(f.id) ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select></div>
            <div class="form-group"><label class="form-label">Table Code *</label><input id="tbCode" class="form-input" required value="${esc(tb?.table_code || "")}" placeholder="e.g. AC-07"></div>
            <div class="form-group"><label class="form-label">Table Name</label><input id="tbName" class="form-input" value="${esc(tb?.table_name || "")}" placeholder="e.g. Table 7"></div>
            <div class="form-group"><label class="form-label">Seats</label><input type="number" id="tbCap" class="form-input" value="${tb?.capacity ?? 4}" min="1" max="40"></div>
            <div class="form-group"><label class="form-label">Table Shape</label>
              <select id="tbShape" class="form-select">
                <option value="square" ${tb?.shape === "square" ? "selected" : ""}>Square</option>
                <option value="rectangle" ${tb?.shape === "rectangle" ? "selected" : ""}>Rectangle</option>
                <option value="round" ${tb?.shape === "round" ? "selected" : ""}>Round</option>
              </select>
            </div>
          </div>
          <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">${tb ? "💾 Update Table" : "Save &amp; Generate QR"}</button></div>
        </form></div>`;
      document.body.appendChild(ov);
      ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
      ov.querySelector("#tbForm").onsubmit = async (e) => {
        e.preventDefault();
        const res = await fetch(`${API_BASE}/tables?action=table-save`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({
            id: tb?.id || null,
            restaurant_id: tb?.restaurant_id || targetRest,
            floor_id: ov.querySelector("#tbFloor").value,
            table_code: ov.querySelector("#tbCode").value.trim(),
            table_name: ov.querySelector("#tbName").value.trim(),
            capacity: ov.querySelector("#tbCap").value,
            shape: ov.querySelector("#tbShape").value
          })
        });
        const d = await res.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        ov.remove(); load();
      };
    }

    sub.querySelectorAll(".editFloorBtn").forEach((b) => b.onclick = () => openFloorModal(floors.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".editTblBtn").forEach((b) => b.onclick = () => openTableModal(tables.find((x) => x.id == b.dataset.id)));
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

    document.getElementById("addFloorBtn").onclick = () => openFloorModal(null);
    document.getElementById("addTableBtn").onclick = () => openTableModal(null);
  }
  load();
}

// 3. TABLE QR CODES & CUSTOMIZABLE PRINT STUDIO
async function renderTableQrPrintUI(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">📷 Print Table QR Codes (Custom Size &amp; Page Layout)</h3>
        <p style="font-size:12.5px;color:var(--text3);">Customize paper format, cards per page, and QR pixel size with live preview before printing.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" id="printCustomQrBtn">🖨️ Print Custom QR Sheet</button>
      </div>
    </div>

    <div class="card" style="background:var(--bg-primary);padding:14px;margin-bottom:14px;">
      <div class="form-grid">
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Filter Floor</label>
          <select id="qrPrintFloorSel" class="form-select"><option value="all">All Floors</option></select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Paper / Printer Size</label>
          <select id="qrPaperSel" class="form-select">
            <option value="a4_portrait">A4 Portrait (Standard)</option>
            <option value="a4_landscape">A4 Landscape</option>
            <option value="a5_portrait">A5 Sheet</option>
            <option value="letter_portrait">US Letter</option>
            <option value="thermal_80">Thermal 80mm Roll</option>
            <option value="thermal_58">Thermal 58mm Roll</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Columns per Row</label>
          <select id="qrColsSel" class="form-select">
            <option value="1">1 Column (Full Width)</option>
            <option value="2">2 Columns</option>
            <option value="3" selected>3 Columns</option>
            <option value="4">4 Columns</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Cards Per Page</label>
          <select id="qrPerPageSel" class="form-select">
            <option value="0">Auto Flow (No Forced Breaks)</option>
            <option value="2">2 Cards / Page</option>
            <option value="4">4 Cards / Page (2×2)</option>
            <option value="6">6 Cards / Page (3×2)</option>
            <option value="9" selected>9 Cards / Page (3×3)</option>
            <option value="12">12 Cards / Page (4×3)</option>
            <option value="16">16 Cards / Page (4×4)</option>
          </select>
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">QR Code Size: <strong id="qrSizeVal">140px</strong></label>
          <input type="range" id="qrSizeRange" min="90" max="240" step="10" value="140" style="width:100%;margin-top:6px;">
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Card Label / Instruction</label>
          <input id="qrFooterText" class="form-input" value="SCAN TO BROWSE MENU &amp; ORDER">
        </div>
      </div>
      <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:10px;font-size:12.5px;">
        <label><input type="checkbox" id="qrShowRest" checked> Show Restaurant Name</label>
        <label><input type="checkbox" id="qrShowFloor" checked> Show Floor Name</label>
        <label><input type="checkbox" id="qrCompactPad"> Compact Sticker Margins</label>
      </div>
    </div>

    <div id="qrCardsGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:14px;">Loading QR codes...</div>
  `;

  let allTables = [];
  const origin = window.location.origin;

  function getPrintSettings() {
    return {
      floorFilter: document.getElementById("qrPrintFloorSel").value,
      paper: document.getElementById("qrPaperSel").value,
      cols: parseInt(document.getElementById("qrColsSel").value, 10) || 3,
      perPage: parseInt(document.getElementById("qrPerPageSel").value, 10) || 0,
      qrSize: parseInt(document.getElementById("qrSizeRange").value, 10) || 140,
      footerText: document.getElementById("qrFooterText").value.trim() || "SCAN TO BROWSE MENU & ORDER",
      showRest: document.getElementById("qrShowRest").checked,
      showFloor: document.getElementById("qrShowFloor").checked,
      compact: document.getElementById("qrCompactPad").checked
    };
  }

  function renderPreviewGrid() {
    const cfg = getPrintSettings();
    document.getElementById("qrSizeVal").textContent = `${cfg.qrSize}px`;
    const filtered = cfg.floorFilter === "all"
      ? allTables
      : allTables.filter((t) => String(t.floor_id) === String(cfg.floorFilter));

    const gridEl = document.getElementById("qrCardsGrid");
    const minCardW = Math.max(200, cfg.qrSize + 64);
    gridEl.style.gridTemplateColumns = `repeat(auto-fill, minmax(min(100%, ${minCardW}px), 1fr))`;

    gridEl.innerHTML = filtered.map((t) => {
      const url = `${origin}/menu.html?r=${t.restaurant_id}&t=${t.id}&code=${encodeURIComponent(t.qr_token)}`;
      const qrSvg = window.generateQRCodeSVG(url, cfg.qrSize);
      return `
        <div class="card" style="background:var(--bg-primary);text-align:center;padding:${cfg.compact ? "10px" : "16px"};">
          ${cfg.showRest ? `<div style="font-size:11px;font-weight:800;color:var(--warning);text-transform:uppercase;">${esc(t.restaurant_name || "Sree Akshaya Inn")}</div>` : ""}
          <div style="font-weight:800;font-size:16px;margin-top:2px;">${esc(t.table_code)}</div>
          ${cfg.showFloor ? `<div style="font-size:12px;color:var(--text3);margin-bottom:10px;">${esc(t.floor_name || "")} • ${t.capacity} Seats</div>` : `<div style="margin-bottom:8px;"></div>`}
          <div style="margin:0 auto 10px;">${qrSvg}</div>
          <div style="font-size:10.5px;font-weight:700;margin-bottom:8px;color:var(--text2);">${esc(cfg.footerText)}</div>
          <div style="display:flex;gap:6px;justify-content:center;flex-wrap:wrap;">
            <a href="${esc(url)}" target="_blank" class="btn btn-xs btn-primary">Open</a>
            <button class="btn btn-xs btn-secondary copyQrBtn" data-url="${esc(url)}">Copy Link</button>
            <button class="btn btn-xs btn-outline regenQrBtn" data-id="${t.id}">🔄 Regen</button>
          </div>
        </div>
      `;
    }).join("") || `<div style="grid-column:1/-1;text-align:center;padding:24px;color:var(--text3);">No tables match this floor filter.</div>`;

    sub.querySelectorAll(".copyQrBtn").forEach((b) => b.onclick = async () => {
      await navigator.clipboard?.writeText(b.dataset.url);
      showToast("Table QR URL copied!", "success");
    });
    sub.querySelectorAll(".regenQrBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Regenerate QR?", "Old printed sticker for this table will stop working."))) return;
      await fetch(`${API_BASE}/tables?action=qr-regenerate`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }

  async function load() {
    const res = await fetch(`${API_BASE}/tables?action=tables-list&restaurant_id=${restId}`, { headers: authHeaders() });
    allTables = (await res.json()).tables || [];

    const floorMap = new Map();
    for (const t of allTables) {
      if (t.floor_id && !floorMap.has(String(t.floor_id))) {
        floorMap.set(String(t.floor_id), t.floor_name || `Floor ${t.floor_id}`);
      }
    }
    const flSel = document.getElementById("qrPrintFloorSel");
    const prevFloor = flSel.value;
    flSel.innerHTML = `<option value="all">All Floors (${allTables.length} Tables)</option>` +
      Array.from(floorMap.entries()).map(([fid, fname]) => `<option value="${fid}">${esc(fname)}</option>`).join("");
    if ([...flSel.options].some((o) => o.value === prevFloor)) flSel.value = prevFloor;

    renderPreviewGrid();
  }

  function openCustomQrPrintWindow() {
    const cfg = getPrintSettings();
    const list = cfg.floorFilter === "all"
      ? allTables
      : allTables.filter((t) => String(t.floor_id) === String(cfg.floorFilter));
    if (!list.length) return showToast("No tables selected to print", "warning");

    const isThermal = cfg.paper.startsWith("thermal_");
    const paperCssMap = {
      a4_portrait: "A4 portrait",
      a4_landscape: "A4 landscape",
      a5_portrait: "A5 portrait",
      letter_portrait: "letter portrait",
      thermal_80: "80mm auto",
      thermal_58: "58mm auto"
    };
    const pageCssSize = paperCssMap[cfg.paper] || "A4 portrait";
    const cols = isThermal ? 1 : cfg.cols;
    const perPage = isThermal ? 0 : cfg.perPage;
    const chunks = [];
    if (perPage > 0) {
      for (let i = 0; i < list.length; i += perPage) chunks.push(list.slice(i, i + perPage));
    } else {
      chunks.push(list);
    }

    const pagesHtml = chunks.map((chunk, pIdx) => `
      <div class="page ${pIdx < chunks.length - 1 ? "break-after" : ""}">
        <div class="grid">
          ${chunk.map((t) => {
            const url = `${origin}/menu.html?r=${t.restaurant_id}&t=${t.id}&code=${encodeURIComponent(t.qr_token)}`;
            return `
              <div class="qr-card">
                ${cfg.showRest ? `<div class="rest">${esc(t.restaurant_name || "Sree Akshaya Inn")}</div>` : ""}
                <div class="tbl">TABLE ${esc(t.table_code)}</div>
                ${cfg.showFloor ? `<div class="flr">${esc(t.floor_name || "")}</div>` : ""}
                <div class="svg-wrap">${window.generateQRCodeSVG(url, isThermal ? Math.min(cfg.qrSize, cfg.paper === "thermal_58" ? 130 : 170) : cfg.qrSize)}</div>
                <div class="cta">${esc(cfg.footerText)}</div>
                <div style="font-size:9px;color:#64748b;margin-top:3px;">Powered by Inspenox</div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `).join("");

    const win = window.open("", "_blank", "width=960,height=840");
    if (!win) return showToast("Allow popups to print QR sheets", "warning");
    win.document.write(`<!DOCTYPE html><html><head><title>Custom Table QR Print</title><style>
      @page { size: ${pageCssSize}; margin: ${isThermal ? "2mm" : cfg.compact ? "5mm" : "10mm"}; }
      body { font-family: Arial, sans-serif; color: #000; margin: 0; }
      .break-after { page-break-after: always; }
      .grid {
        ${isThermal
          ? `display: flex; flex-direction: column; gap: 10px; width: ${cfg.paper === "thermal_58" ? "52mm" : "74mm"}; margin: 0 auto;`
          : `display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: ${cfg.compact ? "7px" : "12px"};`}
      }
      .qr-card {
        border: 2px solid #991b1b;
        border-radius: ${cfg.compact ? "7px" : "10px"};
        padding: ${cfg.compact ? "8px" : "14px"};
        text-align: center;
        page-break-inside: avoid;
      }
      .rest { font-size: ${cfg.compact ? "10px" : "12px"}; font-weight: 800; color: #991b1b; text-transform: uppercase; }
      .tbl { font-size: ${cfg.compact ? "16px" : "20px"}; font-weight: 900; margin-top: 2px; }
      .flr { font-size: 11px; color: #475569; margin-bottom: 6px; }
      .svg-wrap { display: flex; justify-content: center; margin: 4px 0; }
      .cta { font-size: 10px; font-weight: 800; margin-top: 6px; letter-spacing: 0.4px; }
      @media print { .no-print { display: none; } }
    </style></head><body>
      <div class="no-print" style="padding:12px;text-align:center;">
        <button onclick="window.print()" style="padding:8px 18px;font-weight:bold;cursor:pointer;">🖨️ Print (${esc(cfg.paper.replace("_", " ").toUpperCase())}, ${cols} col${cols > 1 ? "s" : ""}, QR ${cfg.qrSize}px)</button>
      </div>
      ${pagesHtml}
      <script>setTimeout(() => window.print(), 300);</script>
    </body></html>`);
    win.document.close();
  }

  ["qrPrintFloorSel", "qrPaperSel", "qrColsSel", "qrPerPageSel", "qrShowRest", "qrShowFloor", "qrCompactPad"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", renderPreviewGrid);
  });
  ["qrSizeRange", "qrFooterText"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", renderPreviewGrid);
  });
  document.getElementById("qrPaperSel")?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (val === "thermal_80" || val === "thermal_58") {
      document.getElementById("qrColsSel").value = "1";
      document.getElementById("qrPerPageSel").value = "0";
      renderPreviewGrid();
    }
  });
  document.getElementById("printCustomQrBtn").onclick = openCustomQrPrintWindow;
  load();
}

// 4. TABLE RESERVATIONS & BOOKINGS
async function renderBookingsUI(sub) {
  const restId = window.getEffectiveRestaurantId();
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <h3>📅 Table Bookings &amp; Reservations</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" id="bkReloadBtn">🔄 Refresh</button>
        <button class="btn btn-primary btn-sm" id="addBookingBtn">+ Add Booking</button>
      </div>
    </div>
    <div class="table-container">
      <table class="data-table"><thead><tr><th>Code</th><th>Guest</th><th>Date &amp; Time</th><th>Guests</th><th>Floor / Table</th><th>Status</th><th>Actions</th></tr></thead><tbody id="bkBody"></tbody></table>
    </div>
  `;

  let cachedBookings = [];
  let cachedTables = [];
  let cachedFloors = [];

  function openBookingModal(bk = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    const isoDate = bk?.booking_date ? String(bk.booking_date).slice(0, 10) : today();
    ov.innerHTML = `
      <div class="modal-box" style="max-width:580px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3>${bk ? `✏️ Edit Booking ${esc(bk.booking_code)}` : "📅 Create Table Reservation"}</h3>
          <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
        </div>
        <form id="bkEditForm">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Guest Name *</label><input id="bkEdName" class="form-input" required value="${esc(bk?.customer_name || "")}"></div>
            <div class="form-group"><label class="form-label">Mobile Number *</label><input id="bkEdPhone" class="form-input" required value="${esc(bk?.customer_phone || "")}"></div>
            <div class="form-group"><label class="form-label">Date *</label><input type="date" id="bkEdDate" class="form-input" required value="${esc(isoDate)}"></div>
            <div class="form-group"><label class="form-label">Time Slot *</label><input id="bkEdTime" class="form-input" required value="${esc(bk?.booking_time || "07:30 PM")}" placeholder="07:30 PM"></div>
            <div class="form-group"><label class="form-label">Party Size *</label><input type="number" min="1" max="40" id="bkEdSize" class="form-input" value="${bk?.party_size ?? 4}"></div>
            <div class="form-group"><label class="form-label">Status</label>
              <select id="bkEdStatus" class="form-select">
                ${["confirmed", "seated", "completed", "cancelled", "no_show"].map((s) => `<option value="${s}" ${bk?.status === s ? "selected" : ""}>${s.toUpperCase()}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="form-label">Floor</label>
              <select id="bkEdFloor" class="form-select">
                <option value="">Any Floor</option>
                ${cachedFloors.map((f) => `<option value="${f.id}" ${Number(bk?.floor_id) === Number(f.id) ? "selected" : ""}>${esc(f.name)}</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="form-label">Assigned Table</label>
              <select id="bkEdTable" class="form-select">
                <option value="">Unassigned</option>
                ${cachedTables.map((t) => `<option value="${t.id}" ${Number(bk?.table_id) === Number(t.id) ? "selected" : ""}>${esc(t.table_code)} (${t.capacity}p)</option>`).join("")}
              </select>
            </div>
            <div class="form-group"><label class="form-label">Occasion</label><input id="bkEdOcc" class="form-input" value="${esc(bk?.occasion || "")}" placeholder="Birthday / Family Dinner"></div>
            <div class="form-group"><label class="form-label">Email</label><input type="email" id="bkEdEmail" class="form-input" value="${esc(bk?.customer_email || "")}"></div>
          </div>
          <div class="form-group"><label class="form-label">Special Requests / Notes</label><input id="bkEdNotes" class="form-input" value="${esc(bk?.special_requests || "")}"></div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary closeM">Cancel</button>
            <button type="submit" class="btn btn-primary">💾 Save Booking</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#bkEditForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/tables?action=booking-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: bk?.id || null,
          restaurant_id: bk?.restaurant_id || (restId === "all" ? 1 : restId),
          customer_name: ov.querySelector("#bkEdName").value.trim(),
          customer_phone: ov.querySelector("#bkEdPhone").value.trim(),
          booking_date: ov.querySelector("#bkEdDate").value,
          booking_time: ov.querySelector("#bkEdTime").value.trim(),
          party_size: ov.querySelector("#bkEdSize").value,
          status: ov.querySelector("#bkEdStatus").value,
          floor_id: ov.querySelector("#bkEdFloor").value || null,
          table_id: ov.querySelector("#bkEdTable").value || null,
          occasion: ov.querySelector("#bkEdOcc").value.trim() || null,
          customer_email: ov.querySelector("#bkEdEmail").value.trim() || null,
          special_requests: ov.querySelector("#bkEdNotes").value.trim() || null
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  async function load() {
    const [bRes, tRes, fRes] = await Promise.all([
      fetch(`${API_BASE}/tables?action=bookings-list&restaurant_id=${restId}`, { headers: authHeaders() }),
      fetch(`${API_BASE}/tables?action=tables-list&restaurant_id=${restId}`, { headers: authHeaders() }),
      fetch(`${API_BASE}/tables?action=floors-list&restaurant_id=${restId}`, { headers: authHeaders() })
    ]);
    cachedBookings = (await bRes.json()).bookings || [];
    cachedTables = (await tRes.json()).tables || [];
    cachedFloors = (await fRes.json()).floors || [];

    document.getElementById("bkBody").innerHTML = cachedBookings.map((b) => `
      <tr>
        <td><strong>${esc(b.booking_code)}</strong></td>
        <td><strong>${esc(b.customer_name)}</strong><br><small style="color:var(--text3);">${esc(b.customer_phone)}</small></td>
        <td>${formatDate(b.booking_date)}<br><strong>${esc(b.booking_time)}</strong></td>
        <td>${b.party_size}</td>
        <td>${esc(b.floor_name || "Any")} ${b.table_code ? `• <strong>${esc(b.table_code)}</strong>` : ""}</td>
        <td><span class="badge ${b.status === "seated" ? "badge-danger" : b.status === "confirmed" ? "badge-purple" : "badge-success"}">${esc(b.status).toUpperCase()}</span></td>
        <td>
          <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
            <button class="btn btn-xs btn-secondary bkEditBtn" data-id="${b.id}">✏️ Edit</button>
            ${b.status === "confirmed" ? `
              <select class="form-select bkTblSel" data-id="${b.id}" style="width:110px;padding:4px 6px;font-size:11.5px;">
                ${cachedTables.filter((t) => t.status === "available").map((t) => `<option value="${t.id}">${esc(t.table_code)} (${t.capacity}p)</option>`).join("")}
              </select>
              <button class="btn btn-xs btn-success bkSeatBtn" data-id="${b.id}">Seat</button>
              <button class="btn btn-xs btn-danger bkCancelBtn" data-id="${b.id}">Cancel</button>
            ` : ""}
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="7" style="text-align:center;">No reservations found.</td></tr>`;

    sub.querySelectorAll(".bkEditBtn").forEach((btn) => btn.onclick = () => openBookingModal(cachedBookings.find((x) => x.id == btn.dataset.id)));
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

  document.getElementById("addBookingBtn").onclick = () => openBookingModal(null);
  document.getElementById("bkReloadBtn").onclick = load;
  load();
}
