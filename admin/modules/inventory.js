// ═══════════════════════════════════════════════════
// MENU & INVENTORY MODULE — admin/modules/inventory.js
// Dishes + Lossless-Quality Compressed DB Images, Categories, Raw Stock, Suppliers
// ═══════════════════════════════════════════════════

window.renderInventoryModule = async function (tabKey, container) {
  const tabs = [
    { key: "inv_menu_items", label: "Dishes & Photos", icon: "🍲" },
    { key: "inv_categories", label: "Food Categories", icon: "🏷️" },
    { key: "inv_stock", label: "Raw Ingredients Stock", icon: "🥬" },
    { key: "inv_suppliers", label: "Vendors & Purchases", icon: "🚚" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="invSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("invSubContent");
  if (bar.activeKey === "inv_categories") return renderCategoriesUI(sub);
  if (bar.activeKey === "inv_stock") return renderRawStockUI(sub);
  if (bar.activeKey === "inv_suppliers") return renderSuppliersPurchasesUI(sub);
  return renderMenuItemsUI(sub);
};

window.registerModuleRoute(["inv_menu_items", "inv_categories", "inv_stock", "inv_suppliers"], window.renderInventoryModule);

// 1. MENU ITEMS & COMPRESSED DB IMAGES
async function renderMenuItemsUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  const catRes = await fetch(`${API_BASE}/inventory?action=categories-list&restaurant_id=${effRest}`, { headers: authHeaders() });
  const categories = (await catRes.json()).categories || [];

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🍲 Restaurant Menu Inventory &amp; Landing Showcase</h3>
        <p style="font-size:12.5px;color:var(--text3);">Dish photos are compressed losslessly to HD WebP and stored inside PostgreSQL for landing page &amp; QR menu.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary" id="syncPdfCatalogBtn">📸 Sync PDF Menu &amp; Photos</button>
        <button class="btn btn-primary" id="addDishBtn">+ Add New Dish</button>
      </div>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
      <input type="search" id="dishSearchInp" class="form-input" style="flex:1 1 200px;max-width:280px;" placeholder="🔍 Search dish name or SKU...">
      <select id="dishCatFilter" class="form-select" style="width:auto;">
        <option value="">All Categories</option>
        ${categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}
      </select>
      <select id="dishDietFilter" class="form-select" style="width:auto;">
        <option value="all">All Diets</option>
        <option value="veg">🟢 Veg</option>
        <option value="non_veg">🔺 Non-Veg</option>
        <option value="egg">🟡 Egg</option>
      </select>
    </div>

    <div class="table-container">
      <table class="data-table">
        <thead><tr><th>Photo</th><th>Dish Name / SKU</th><th>Category</th><th>Diet</th><th>Price (Half)</th><th>GST</th><th>Featured</th><th>Available</th><th>Actions</th></tr></thead>
        <tbody id="dishTableBody"></tbody>
      </table>
    </div>
    <div class="pagination-bar"><div id="dishInfo"></div><div class="pagination-buttons" id="dishPag"></div></div>
  `;

  const pager = window.createServerPagedTable({
    pageSize: 12,
    tbody: "dishTableBody",
    paginationContainer: "dishPag",
    infoContainer: "dishInfo",
    fetchPage: async (page, limit, signal) => {
      const q = encodeURIComponent(document.getElementById("dishSearchInp")?.value.trim() || "");
      const cat = document.getElementById("dishCatFilter")?.value || "";
      const diet = document.getElementById("dishDietFilter")?.value || "all";
      const res = await fetch(`${API_BASE}/inventory?action=items-list&restaurant_id=${effRest}&page=${page}&limit=${limit}&search=${q}&category_id=${cat}&food_type=${diet}`, { headers: authHeaders(), signal });
      const d = await res.json();
      if (!res.ok || !d.success) {
        showToast(d.error || `Failed to load dishes (HTTP ${res.status})`, "error");
        return { items: [], total: 0 };
      }
      return { items: d.items || [], total: d.pagination?.total ?? (d.items || []).length };
    },
    renderRow: (d) => {
      const imgStat = d.has_image && d.image_bytes
        ? `<div style="font-size:10px;color:var(--success);">${(d.image_bytes / 1024).toFixed(0)}KB DB</div>`
        : "";
      return `
        <tr>
          <td>
            ${d.image_url
              ? `<img src="${esc(d.image_url)}" alt="${esc(d.name)}" style="width:44px;height:44px;object-fit:cover;border-radius:8px;border:1px solid var(--border);">${imgStat}`
              : `<div style="width:44px;height:44px;border-radius:8px;background:rgba(148,163,184,0.12);display:flex;align-items:center;justify-content:center;font-size:18px;">🍲</div>`}
          </td>
          <td>
            <strong>${esc(d.name)}</strong>
            <div style="font-size:11px;color:var(--text3);">${esc(d.sku || "")} • ⏱️ ${d.prep_time_mins || 15}m</div>
          </td>
          <td>${esc(d.category_name || "—")}</td>
          <td>${d.food_type === "veg" ? "🟢 Veg" : d.food_type === "egg" ? "🟡 Egg" : "🔺 Non-Veg"}</td>
          <td><strong>₹${Number(d.price).toFixed(0)}</strong>${d.half_price ? `<br><small style="color:var(--text3);">Half ₹${Number(d.half_price).toFixed(0)}</small>` : ""}</td>
          <td>${Number(d.gst_rate || 5)}%</td>
          <td><input type="checkbox" class="featToggle" data-id="${d.id}" ${d.is_featured ? "checked" : ""}></td>
          <td>
            <button class="btn btn-xs ${d.is_available ? "btn-success" : "btn-danger"} availToggleBtn" data-id="${d.id}" data-avail="${!d.is_available}">
              ${d.is_available ? "Available" : "Out"}
            </button>
          </td>
          <td>
            <button class="btn btn-xs btn-secondary editDishBtn" data-id="${d.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-outline delDishBtn" data-id="${d.id}">🗑️</button>
          </td>
        </tr>
      `;
    },
    onRender: () => {
      sub.querySelectorAll(".availToggleBtn").forEach((b) => b.onclick = async () => {
        await fetch(`${API_BASE}/inventory?action=item-toggle-availability`, {
          method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, is_available: b.dataset.avail === "true" })
        });
        pager.reload();
      });
      sub.querySelectorAll(".featToggle").forEach((chk) => chk.onchange = async () => {
        await fetch(`${API_BASE}/inventory?action=item-toggle-featured`, {
          method: "POST", headers: authHeaders(), body: JSON.stringify({ id: chk.dataset.id, is_featured: chk.checked })
        });
      });
      sub.querySelectorAll(".editDishBtn").forEach((b) => b.onclick = async () => {
        const res = await fetch(`${API_BASE}/inventory?action=item-get&id=${b.dataset.id}`, { headers: authHeaders() });
        const d = await res.json();
        if (d.success) openDishModal(d.item);
      });
      sub.querySelectorAll(".delDishBtn").forEach((b) => b.onclick = async () => {
        if (!(await confirmDialog("Delete Dish?", "Remove this item from menu and showcase?"))) return;
        await fetch(`${API_BASE}/inventory?action=item-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
        pager.reload();
      });
    }
  });

  function openDishModal(item = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    let compressedImg = null;

    ov.innerHTML = `
      <div class="modal-box" style="max-width:660px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3>${item ? `✏️ Edit ${esc(item.name)}` : "🍲 Add Dish with Compressed DB Image"}</h3>
          <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
        </div>
        <form id="dishForm">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Dish Name *</label><input id="dfName" class="form-input" required value="${esc(item?.name || "")}"></div>
            <div class="form-group"><label class="form-label">Category *</label>
              <select id="dfCat" class="form-select">${categories.map((c) => `<option value="${c.id}" ${item?.category_id == c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>
            </div>
            <div class="form-group"><label class="form-label">Regular Price (₹) *</label><input type="number" step="0.5" id="dfPrice" class="form-input" required value="${item?.price ?? ""}"></div>
            <div class="form-group"><label class="form-label">Half Price (Optional ₹)</label><input type="number" step="0.5" id="dfHalf" class="form-input" value="${item?.half_price ?? ""}"></div>
            <div class="form-group"><label class="form-label">Diet Type</label>
              <select id="dfDiet" class="form-select">
                <option value="veg" ${item?.food_type === "veg" ? "selected" : ""}>🟢 Veg</option>
                <option value="non_veg" ${item?.food_type === "non_veg" ? "selected" : ""}>🔺 Non-Veg</option>
                <option value="egg" ${item?.food_type === "egg" ? "selected" : ""}>🟡 Egg</option>
              </select>
            </div>
            <div class="form-group"><label class="form-label">GST Rate (%)</label><input type="number" step="0.5" id="dfGst" class="form-input" value="${item?.gst_rate ?? 5}"></div>
            <div class="form-group"><label class="form-label">Prep Time (mins)</label><input type="number" id="dfPrep" class="form-input" value="${item?.prep_time_mins ?? 15}"></div>
            <div class="form-group"><label class="form-label">SKU Code</label><input id="dfSku" class="form-input" value="${esc(item?.sku || "")}" placeholder="Auto if empty"></div>
          </div>

          <div class="form-group"><label class="form-label">Description (shown on Landing &amp; QR Menu)</label>
            <input id="dfDesc" class="form-input" value="${esc(item?.description || "")}" placeholder="e.g. Slow cooked dum biryani with aromatic spices">
          </div>

          <div class="form-group" style="padding:12px;border:1px dashed var(--border);border-radius:10px;">
            <label class="form-label">📸 Dish Photo (Auto-compressed losslessly to HD WebP &amp; stored in PostgreSQL)</label>
            <input type="file" id="dfImgFile" accept="image/jpeg,image/png,image/webp" class="form-input">
            <div id="dfImgPreviewWrap" style="margin-top:8px;display:flex;align-items:center;gap:12px;">
              ${item?.image_data ? `<img src="${item.image_data}" style="width:72px;height:72px;object-fit:cover;border-radius:8px;">` : ""}
              <span id="dfImgMeta" style="font-size:12px;color:var(--success);">${item?.image_bytes ? `Stored in DB: ${(item.image_bytes / 1024).toFixed(1)} KB (${item.image_width || ""}×${item.image_height || ""})` : "No photo uploaded yet"}</span>
            </div>
          </div>

          <div style="display:flex;gap:16px;flex-wrap:wrap;margin:8px 0;">
            <label style="font-size:13px;"><input type="checkbox" id="dfFeat" ${item?.is_featured ? "checked" : ""}> ★ Feature in Hero Specials</label>
            <label style="font-size:13px;"><input type="checkbox" id="dfLanding" ${item?.show_on_landing !== false ? "checked" : ""}> 🌐 Showcase on Landing Page</label>
            <label style="font-size:13px;"><input type="checkbox" id="dfAvail" ${item?.is_available !== false ? "checked" : ""}> ● Available in Stock</label>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary closeM">Cancel</button>
            <button type="submit" class="btn btn-primary" id="dfSaveBtn">💾 Save Dish to DB</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());

    ov.querySelector("#dfImgFile").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const metaEl = ov.querySelector("#dfImgMeta");
      metaEl.textContent = "⏳ Compressing image without losing quality...";
      try {
        compressedImg = await window.compressImageForDb(file, { maxDim: 1200, thumbDim: 360, quality: 0.90 });
        ov.querySelector("#dfImgPreviewWrap").innerHTML = `
          <img src="${compressedImg.thumbUrl}" style="width:76px;height:76px;object-fit:cover;border-radius:8px;border:1px solid var(--border);">
          <div style="font-size:12px;color:var(--success);">
            ✅ <strong>${(compressedImg.originalBytes / 1024).toFixed(1)} KB → ${(compressedImg.bytes / 1024).toFixed(1)} KB</strong> (${compressedImg.savedPct}% saved!)<br>
            <small style="color:var(--text3);">HD ${compressedImg.width}×${compressedImg.height} WebP ready for DB storage</small>
          </div>
        `;
      } catch (err) {
        metaEl.textContent = "❌ " + err.message;
      }
    });

    ov.querySelector("#dishForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = ov.querySelector("#dfSaveBtn");
      btn.disabled = true;
      const payload = {
        id: item?.id,
        restaurant_id: item?.restaurant_id || targetRest,
        name: ov.querySelector("#dfName").value.trim(),
        category_id: ov.querySelector("#dfCat").value,
        price: ov.querySelector("#dfPrice").value,
        half_price: ov.querySelector("#dfHalf").value || null,
        food_type: ov.querySelector("#dfDiet").value,
        gst_rate: ov.querySelector("#dfGst").value,
        prep_time_mins: ov.querySelector("#dfPrep").value,
        sku: ov.querySelector("#dfSku").value.trim() || null,
        description: ov.querySelector("#dfDesc").value.trim() || null,
        is_featured: ov.querySelector("#dfFeat").checked,
        show_on_landing: ov.querySelector("#dfLanding").checked,
        is_available: ov.querySelector("#dfAvail").checked,
        ...(compressedImg ? {
          image_data: compressedImg.dataUrl,
          image_thumb: compressedImg.thumbUrl,
          image_original_bytes: compressedImg.originalBytes
        } : {})
      };
      const res = await fetch(`${API_BASE}/inventory?action=item-save`, {
        method: "POST", headers: authHeaders(), body: JSON.stringify(payload)
      });
      const d = await res.json();
      if (d.success) {
        showToast(d.message, "success");
        ov.remove();
        pager.reload();
      } else {
        showToast(d.error || "Save failed", "error");
        btn.disabled = false;
      }
    });
  }

  on("addDishBtn", "click", () => openDishModal(null));
  on("syncPdfCatalogBtn", "click", async () => {
    if (!(await confirmDialog("Sync PDF Menu & Compressed Photos?", "This adds any missing dishes from the Sree Akshaya Inn menu PDF and stores visually-lossless compressed HD WebP food photos in PostgreSQL for items without photos."))) return;
    const btn = document.getElementById("syncPdfCatalogBtn");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "⏳ Syncing Photos to DB...";
    try {
      const res = await fetch(`${API_BASE}/inventory?action=sync-pdf-catalog`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ restaurant_id: targetRest })
      });
      const d = await res.json();
      if (!res.ok || !d.success) throw new Error(d.error || "Sync failed");
      showToast(d.message, "success");
      if (d.categoriesAdded > 0) return renderMenuItemsUI(sub);
      pager.reload(1);
    } catch (err) {
      showToast(err.message || "PDF sync failed", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
  document.getElementById("dishSearchInp").addEventListener("input", () => pager.reload(1));
  document.getElementById("dishCatFilter").addEventListener("change", () => pager.reload(1));
  document.getElementById("dishDietFilter").addEventListener("change", () => pager.reload(1));
  pager.reload(1);
}

// 2. MENU CATEGORIES
async function renderCategoriesUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3>🏷️ Menu Categories</h3>
      <button class="btn btn-primary" id="addCatBtn">+ Add Category</button>
    </div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Icon</th><th>Name</th><th>Diet</th><th>Dishes</th><th>Sort</th><th>Actions</th></tr></thead><tbody id="catBody"></tbody></table></div>
  `;
  let catsCache = [];
  function openCatModal(c = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${c ? `✏️ Edit Category: ${esc(c.name)}` : "🏷️ Add Category"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="catForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Category Name *</label><input id="ctName" class="form-input" required value="${esc(c?.name || "")}" placeholder="e.g. Milkshakes & Desserts"></div>
          <div class="form-group"><label class="form-label">Icon (Emoji)</label><input id="ctIcon" class="form-input" value="${esc(c?.icon || "🍲")}"></div>
          <div class="form-group"><label class="form-label">Diet Type</label>
            <select id="ctDiet" class="form-select">
              <option value="mixed" ${c?.food_type === "mixed" ? "selected" : ""}>Mixed</option>
              <option value="veg" ${c?.food_type === "veg" ? "selected" : ""}>Veg Only</option>
              <option value="non_veg" ${c?.food_type === "non_veg" ? "selected" : ""}>Non-Veg</option>
              <option value="egg" ${c?.food_type === "egg" ? "selected" : ""}>Egg</option>
            </select>
          </div>
          <div class="form-group"><label class="form-label">Sort Order</label><input type="number" id="ctSort" class="form-input" value="${c?.sort_order ?? 10}"></div>
        </div>
        <div class="form-group"><label class="form-label">Description</label><input id="ctDesc" class="form-input" value="${esc(c?.description || "")}"></div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Save Category</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#catForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/inventory?action=category-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: c?.id || null,
          restaurant_id: c?.restaurant_id || targetRest,
          name: ov.querySelector("#ctName").value.trim(),
          icon: ov.querySelector("#ctIcon").value.trim() || "🍲",
          food_type: ov.querySelector("#ctDiet").value,
          sort_order: ov.querySelector("#ctSort").value,
          description: ov.querySelector("#ctDesc").value.trim() || null
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }
  async function load() {
    const res = await fetch(`${API_BASE}/inventory?action=categories-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    catsCache = (await res.json()).categories || [];
    document.getElementById("catBody").innerHTML = catsCache.map((c) => `
      <tr>
        <td style="font-size:20px;">${esc(c.icon)}</td>
        <td><strong>${esc(c.name)}</strong>${c.description ? `<br><small style="color:var(--text3);">${esc(c.description)}</small>` : ""}</td>
        <td><span class="badge badge-info">${esc(c.food_type || "mixed")}</span></td>
        <td>${c.items_count || 0}</td>
        <td>${c.sort_order ?? 0}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editCatBtn" data-id="${c.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-danger delCatBtn" data-id="${c.id}">Delete</button>
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;">No categories found.</td></tr>`;
    sub.querySelectorAll(".editCatBtn").forEach((b) => b.onclick = () => openCatModal(catsCache.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".delCatBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Remove Category?", "Delete this category?"))) return;
      await fetch(`${API_BASE}/inventory?action=category-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }
  document.getElementById("addCatBtn").onclick = () => openCatModal(null);
  load();
}

// 3. KITCHEN RAW MATERIALS STOCK
async function renderRawStockUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3>🥬 Kitchen Raw Materials &amp; Stock Alerts</h3>
      <button class="btn btn-primary" id="addStockBtn">+ Add Raw Material</button>
    </div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Material</th><th>Current Qty</th><th>Min Alert</th><th>Unit Cost</th><th>Actions</th></tr></thead><tbody id="stkBody"></tbody></table></div>
  `;
  let stockCache = [];
  function openStockModal(s = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${s ? `✏️ Edit Material: ${esc(s.name)}` : "🥬 Add Raw Material"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="stkForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Ingredient Name *</label><input id="skName" class="form-input" required value="${esc(s?.name || "")}" placeholder="e.g. Basmati Rice, Chicken, Paneer"></div>
          <div class="form-group"><label class="form-label">Unit</label><input id="skUnit" class="form-input" value="${esc(s?.unit || "kg")}" placeholder="kg / ltr / pcs"></div>
          <div class="form-group"><label class="form-label">Current Qty</label><input type="number" step="0.1" id="skQty" class="form-input" value="${Number(s?.current_qty ?? 25)}"></div>
          <div class="form-group"><label class="form-label">Min Alert Qty</label><input type="number" step="0.1" id="skMin" class="form-input" value="${Number(s?.min_alert_qty ?? 5)}"></div>
          <div class="form-group"><label class="form-label">Unit Cost (₹)</label><input type="number" step="0.01" id="skCost" class="form-input" value="${Number(s?.unit_cost ?? 0)}"></div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Save Material</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#stkForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/inventory?action=stock-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: s?.id || null,
          restaurant_id: s?.restaurant_id || targetRest,
          name: ov.querySelector("#skName").value.trim(),
          unit: ov.querySelector("#skUnit").value.trim() || "kg",
          current_qty: ov.querySelector("#skQty").value,
          min_alert_qty: ov.querySelector("#skMin").value,
          unit_cost: ov.querySelector("#skCost").value
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }
  async function load() {
    const res = await fetch(`${API_BASE}/inventory?action=stock-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    stockCache = (await res.json()).items || [];
    document.getElementById("stkBody").innerHTML = stockCache.map((s) => {
      const low = Number(s.current_qty) <= Number(s.min_alert_qty);
      return `
        <tr>
          <td><strong>${esc(s.name)}</strong> ${low ? `<span class="badge badge-danger">LOW</span>` : ""}</td>
          <td><strong>${Number(s.current_qty)} ${esc(s.unit)}</strong></td>
          <td>${Number(s.min_alert_qty)} ${esc(s.unit)}</td>
          <td>${formatCurrency(s.unit_cost)}</td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button class="btn btn-xs btn-secondary editStkBtn" data-id="${s.id}">✏️ Edit</button>
              <button class="btn btn-xs btn-outline adjBtn" data-id="${s.id}" data-d="-1">-1</button>
              <button class="btn btn-xs btn-primary adjBtn" data-id="${s.id}" data-d="5">+5</button>
              <button class="btn btn-xs btn-danger delStkBtn" data-id="${s.id}">🗑️</button>
            </div>
          </td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="5" style="text-align:center;">No raw stock items added yet.</td></tr>`;
    sub.querySelectorAll(".editStkBtn").forEach((b) => b.onclick = () => openStockModal(stockCache.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".adjBtn").forEach((b) => b.onclick = async () => {
      await fetch(`${API_BASE}/inventory?action=stock-adjust`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id, delta: Number(b.dataset.d) }) });
      load();
    });
    sub.querySelectorAll(".delStkBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Delete Stock Item?", "Remove this raw material from stock alerts?"))) return;
      await fetch(`${API_BASE}/inventory?action=stock-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }
  document.getElementById("addStockBtn").onclick = () => openStockModal(null);
  load();
}

// 4. SUPPLIERS & PURCHASES
async function renderSuppliersPurchasesUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;
  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
      <h3>🚚 Suppliers &amp; Purchase Bills</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary" id="addSupBtn">+ Add Supplier</button>
        <button class="btn btn-primary" id="addPurBtn">+ Record Purchase</button>
      </div>
    </div>
    <h4 style="font-size:13.5px;color:var(--text2);margin-bottom:8px;">🏪 Vendors &amp; Suppliers</h4>
    <div class="table-container" style="margin-bottom:18px;">
      <table class="data-table"><thead><tr><th>Vendor Name</th><th>Contact Person</th><th>Phone</th><th>GSTIN</th><th>Actions</th></tr></thead><tbody id="supBody"></tbody></table>
    </div>
    <h4 style="font-size:13.5px;color:var(--text2);margin-bottom:8px;">🧾 Purchase Bills</h4>
    <div class="table-container"><table class="data-table"><thead><tr><th>Date</th><th>Supplier</th><th>Bill No</th><th>Total</th><th>Paid</th><th>Notes</th><th>Actions</th></tr></thead><tbody id="purBody"></tbody></table></div>
  `;
  let sups = [];
  let purs = [];

  function openSupplierModal(s = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${s ? `✏️ Edit Supplier: ${esc(s.name)}` : "🏪 Add Supplier"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="supForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Vendor / Supplier Name *</label><input id="spName" class="form-input" required value="${esc(s?.name || "")}"></div>
          <div class="form-group"><label class="form-label">Contact Person</label><input id="spContact" class="form-input" value="${esc(s?.contact_person || "")}"></div>
          <div class="form-group"><label class="form-label">Phone</label><input id="spPhone" class="form-input" value="${esc(s?.phone || "")}"></div>
          <div class="form-group"><label class="form-label">Email</label><input type="email" id="spEmail" class="form-input" value="${esc(s?.email || "")}"></div>
          <div class="form-group"><label class="form-label">GSTIN</label><input id="spGstin" class="form-input" value="${esc(s?.gstin || "")}"></div>
          <div class="form-group"><label class="form-label">Address</label><input id="spAddr" class="form-input" value="${esc(s?.address || "")}"></div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Save Supplier</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#supForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/inventory?action=supplier-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: s?.id || null,
          restaurant_id: s?.restaurant_id || targetRest,
          name: ov.querySelector("#spName").value.trim(),
          contact_person: ov.querySelector("#spContact").value.trim() || null,
          phone: ov.querySelector("#spPhone").value.trim() || null,
          email: ov.querySelector("#spEmail").value.trim() || null,
          gstin: ov.querySelector("#spGstin").value.trim() || null,
          address: ov.querySelector("#spAddr").value.trim() || null
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  function openPurchaseModal(p = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    const pDate = p?.purchase_date ? String(p.purchase_date).slice(0, 10) : today();
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${p ? `✏️ Edit Purchase Bill ${esc(p.bill_no || `#${p.id}`)}` : "🧾 Record Purchase Bill"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="purForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Supplier</label>
            <select id="prSup" class="form-select">
              <option value="">General Vendor</option>
              ${sups.map((s) => `<option value="${s.id}" ${Number(p?.supplier_id) === Number(s.id) ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="form-label">Bill No</label><input id="prBill" class="form-input" value="${esc(p?.bill_no || "")}"></div>
          <div class="form-group"><label class="form-label">Purchase Date</label><input type="date" id="prDate" class="form-input" value="${esc(pDate)}"></div>
          <div class="form-group"><label class="form-label">Total Amount (₹) *</label><input type="number" step="0.01" id="prTotal" class="form-input" required value="${Number(p?.total_amount ?? 0)}"></div>
          <div class="form-group"><label class="form-label">Paid Amount (₹)</label><input type="number" step="0.01" id="prPaid" class="form-input" value="${Number(p?.paid_amount ?? 0)}"></div>
          <div class="form-group"><label class="form-label">Notes</label><input id="prNotes" class="form-input" value="${esc(p?.notes || "")}"></div>
        </div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Save Purchase Bill</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#purForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/inventory?action=purchase-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: p?.id || null,
          restaurant_id: p?.restaurant_id || targetRest,
          supplier_id: ov.querySelector("#prSup").value || null,
          bill_no: ov.querySelector("#prBill").value.trim() || null,
          purchase_date: ov.querySelector("#prDate").value,
          total_amount: ov.querySelector("#prTotal").value,
          paid_amount: ov.querySelector("#prPaid").value,
          notes: ov.querySelector("#prNotes").value.trim() || null
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  async function load() {
    const [sRes, pRes] = await Promise.all([
      fetch(`${API_BASE}/inventory?action=suppliers-list&restaurant_id=${effRest}`, { headers: authHeaders() }),
      fetch(`${API_BASE}/inventory?action=purchases-list&restaurant_id=${effRest}`, { headers: authHeaders() })
    ]);
    sups = (await sRes.json()).suppliers || [];
    purs = (await pRes.json()).purchases || [];
    document.getElementById("supBody").innerHTML = sups.map((s) => `
      <tr>
        <td><strong>${esc(s.name)}</strong>${s.address ? `<br><small style="color:var(--text3);">${esc(s.address)}</small>` : ""}</td>
        <td>${esc(s.contact_person || "—")}</td>
        <td>${esc(s.phone || "—")}</td>
        <td><code>${esc(s.gstin || "—")}</code></td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editSupBtn" data-id="${s.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-danger delSupBtn" data-id="${s.id}">Delete</button>
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="5" style="text-align:center;">No suppliers added yet.</td></tr>`;

    document.getElementById("purBody").innerHTML = purs.map((p) => `
      <tr>
        <td>${formatDate(p.purchase_date)}</td>
        <td><strong>${esc(p.supplier_name || "General")}</strong></td>
        <td>${esc(p.bill_no || "—")}</td>
        <td>${formatCurrency(p.total_amount)}</td>
        <td>${formatCurrency(p.paid_amount)}</td>
        <td>${esc(p.notes || "—")}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editPurBtn" data-id="${p.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-danger delPurBtn" data-id="${p.id}">Delete</button>
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="7" style="text-align:center;">No purchase bills recorded yet.</td></tr>`;

    sub.querySelectorAll(".editSupBtn").forEach((b) => b.onclick = () => openSupplierModal(sups.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".delSupBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Remove Supplier?", "Deactivate this vendor?"))) return;
      await fetch(`${API_BASE}/inventory?action=supplier-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
    sub.querySelectorAll(".editPurBtn").forEach((b) => b.onclick = () => openPurchaseModal(purs.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".delPurBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Delete Purchase Bill?", "Permanently delete this purchase bill?"))) return;
      await fetch(`${API_BASE}/inventory?action=purchase-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }
  document.getElementById("addSupBtn").onclick = () => openSupplierModal(null);
  document.getElementById("addPurBtn").onclick = () => openPurchaseModal(null);
  load();
}
