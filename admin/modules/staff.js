// ═══════════════════════════════════════════════════
// STAFF, GUESTS & EXPENSES MODULE — admin/modules/staff.js
// ═══════════════════════════════════════════════════

window.renderStaffModule = async function (tabKey, container) {
  const tabs = [
    { key: "hr_staff", label: "Waiters & Staff", icon: "🧑‍🍳" },
    { key: "hr_customers", label: "Customer Directory", icon: "🧑" },
    { key: "acc_expenses", label: "Daily Expenses & Cash", icon: "💸" }
  ];
  const bar = window.renderModuleSubTabsBar(tabs, tabKey);
  if (!bar.activeKey) { container.innerHTML = bar.html; return; }

  container.innerHTML = `<div class="card" style="padding:0;overflow:hidden;">${bar.html}<div class="sub-content-area" id="stfSubContent"></div></div>`;
  container.querySelectorAll(".sub-tab").forEach((b) => b.addEventListener("click", () => window.switchTab(b.dataset.tabkey)));

  const sub = document.getElementById("stfSubContent");
  if (bar.activeKey === "hr_customers") return renderCustomersUI(sub);
  if (bar.activeKey === "acc_expenses") return renderExpensesCashUI(sub);
  return renderStaffListUI(sub);
};

window.registerModuleRoute(["hr_staff", "hr_customers", "acc_expenses"], window.renderStaffModule);

async function openLoyaltyConfigModal(restOverride, onSavedCb) {
  const eff = window.getEffectiveRestaurantId ? window.getEffectiveRestaurantId() : 1;
  const useRest = parseInt(restOverride, 10) || (eff === "all" ? 1 : eff) || 1;
  const r = await fetch(`${API_BASE}/employees?action=loyalty-config-get&restaurant_id=${useRest}`, { headers: authHeaders() });
  const cfgData = await r.json();
  const p = cfgData.program || {};
  const menuItems = cfgData.menu_items || [];
  const curType = p.reward_type || "free_item";

  const ov = document.createElement("div");
  ov.className = "modal-overlay";
  ov.innerHTML = `
    <div class="modal-box" style="max-width:640px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3>🎁 Configure Loyalty Card Stamps &amp; Completion Reward</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <div id="lcLivePreview" style="padding:10px 14px;border-radius:12px;margin-bottom:14px;background:linear-gradient(135deg,#7f1d1d,#b45309);color:#fff;font-size:13px;font-weight:700;">
        🔥 Complete <span id="lcPrevStamps">${p.stamps_required || 6}</span> Stamps → Unlock <span id="lcPrevReward">${esc(p.reward_item_name || "Free Signature Biryani")}</span>!
      </div>
      <form id="lcCfgForm">
        <div class="form-grid">
          <div class="form-group">
            <label class="form-label">Loyalty Club Name</label>
            <input id="lcName" class="form-input" value="${esc(p.program_name || "Royal Biryani Club")}">
          </div>
          <div class="form-group">
            <label class="form-label">Stamps Needed to Unlock Reward *</label>
            <input type="number" min="2" max="20" id="lcStamps" class="form-input" value="${p.stamps_required || 6}" required>
          </div>
          <div class="form-group">
            <label class="form-label">What to Give After Completing Stamps *</label>
            <select id="lcRewardType" class="form-select">
              <option value="free_item" ${curType === "free_item" ? "selected" : ""}>🍲 Free Menu Dish / Item</option>
              <option value="flat_discount" ${curType === "flat_discount" ? "selected" : ""}>💵 Flat ₹ Discount on Next Bill</option>
              <option value="percent_discount" ${curType === "percent_discount" ? "selected" : ""}>💯 Percentage % Discount on Bill</option>
              <option value="custom_gift" ${curType === "custom_gift" ? "selected" : ""}>🎁 Custom Complimentary Treat</option>
            </select>
          </div>
          <div class="form-group" id="lcDishPickWrap" style="${curType === "free_item" ? "" : "display:none;"}">
            <label class="form-label">Pick Menu Dish (Optional Quick Fill)</label>
            <select id="lcDishPick" class="form-select">
              <option value="">-- Custom / Keep Typed Name --</option>
              ${menuItems.map((m) => `<option value="${m.id}" data-name="${esc(m.name)}" data-price="${Number(m.price || 0)}" ${Number(p.reward_menu_item_id) === Number(m.id) ? "selected" : ""}>${esc(m.name)} (₹${Number(m.price || 0).toFixed(0)})</option>`).join("")}
            </select>
          </div>
          <div class="form-group" id="lcRewardValWrap" style="${curType === "flat_discount" || curType === "percent_discount" ? "" : "display:none;"}">
            <label class="form-label" id="lcRewardValLabel">${curType === "percent_discount" ? "Discount Percentage (%)" : "Discount Value (₹)"}</label>
            <input type="number" step="0.5" min="0" id="lcRewardVal" class="form-input" value="${Number(p.reward_value || 0)}">
          </div>
          <div class="form-group" style="grid-column:1 / -1;">
            <label class="form-label">Customer-Facing Reward Title *</label>
            <input id="lcReward" class="form-input" required value="${esc(p.reward_item_name || "Free Signature Biryani")}" placeholder="e.g. Free Chicken Dum Biryani / ₹200 OFF Bill / 20% OFF">
          </div>
          <div class="form-group" style="grid-column:1 / -1;">
            <label class="form-label">Reward Terms / Description (Shown on Card)</label>
            <input id="lcRewardDesc" class="form-input" value="${esc(p.reward_description || "")}" placeholder="e.g. Valid on dine-in orders above ₹400">
          </div>
          <div class="form-group"><label class="form-label">Min Bill for +1 Stamp (₹)</label><input type="number" min="0" id="lcMinBill" class="form-input" value="${p.min_bill_amount ?? 0}"></div>
          <div class="form-group"><label class="form-label">Google Review Bonus Stamps</label><input type="number" min="0" max="5" id="lcRevBonus" class="form-input" value="${p.review_bonus_stamps ?? 1}"></div>
          <div class="form-group"><label class="form-label">Friend Referral Bonus Stamps</label><input type="number" min="0" max="5" id="lcRefBonus" class="form-input" value="${p.referral_bonus_stamps ?? 1}"></div>
          <div class="form-group"><label class="form-label">Normal Visit Cycle / Reminder (Days)</label>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
              <input type="number" min="1" id="lcCadence" class="form-input" value="${p.visit_cadence_days || 14}" title="Repeat Visit Days">
              <input type="number" min="1" id="lcLapse" class="form-input" value="${p.lapse_reminder_days || 21}" title="Overdue Alert Days">
            </div>
          </div>
          <div class="form-group"><label class="form-label">Restaurant Latitude</label><input id="lcLat" class="form-input" value="${p.latitude ?? 16.8364}"></div>
          <div class="form-group"><label class="form-label">Restaurant Longitude</label><input id="lcLng" class="form-input" value="${p.longitude ?? 82.0258}"></div>
        </div>
        <div class="form-group"><label class="form-label">Google Review URL (for Review Bonus)</label><input id="lcReviewUrl" class="form-input" value="${esc(p.google_review_url || "")}"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary closeM">Cancel</button>
          <button type="submit" class="btn btn-primary">💾 Save Loyalty Reward &amp; Rules</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(ov);
  ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());

  const typeSel = ov.querySelector("#lcRewardType");
  const dishWrap = ov.querySelector("#lcDishPickWrap");
  const dishSel = ov.querySelector("#lcDishPick");
  const valWrap = ov.querySelector("#lcRewardValWrap");
  const valLbl = ov.querySelector("#lcRewardValLabel");
  const valInp = ov.querySelector("#lcRewardVal");
  const titleInp = ov.querySelector("#lcReward");
  const stampsInp = ov.querySelector("#lcStamps");

  function updatePreview() {
    ov.querySelector("#lcPrevStamps").textContent = stampsInp.value || "6";
    ov.querySelector("#lcPrevReward").textContent = titleInp.value.trim() || "Free Reward";
  }
  stampsInp.addEventListener("input", updatePreview);
  titleInp.addEventListener("input", updatePreview);

  typeSel.onchange = () => {
    const t = typeSel.value;
    dishWrap.style.display = t === "free_item" ? "" : "none";
    valWrap.style.display = t === "flat_discount" || t === "percent_discount" ? "" : "none";
    if (t === "flat_discount") {
      valLbl.textContent = "Discount Amount (₹ OFF Bill)";
      if (!Number(valInp.value)) valInp.value = "200";
      titleInp.value = `₹${valInp.value || 200} OFF Total Bill`;
    } else if (t === "percent_discount") {
      valLbl.textContent = "Discount Percentage (% OFF Bill)";
      if (!Number(valInp.value) || Number(valInp.value) > 100) valInp.value = "20";
      titleInp.value = `${valInp.value || 20}% OFF Total Bill`;
    }
    updatePreview();
  };

  valInp.oninput = () => {
    const t = typeSel.value;
    const v = Number(valInp.value || 0);
    if (t === "flat_discount" && v > 0) titleInp.value = `₹${v} OFF Total Bill`;
    if (t === "percent_discount" && v > 0) titleInp.value = `${Math.min(100, v)}% OFF Total Bill`;
    updatePreview();
  };

  dishSel.onchange = () => {
    const opt = dishSel.options[dishSel.selectedIndex];
    const dName = opt?.dataset?.name;
    const dPrice = opt?.dataset?.price;
    if (dName) {
      titleInp.value = dName.toLowerCase().startsWith("free") ? dName : `Free ${dName}`;
      if (dPrice) valInp.value = dPrice;
      updatePreview();
    }
  };

  ov.querySelector("#lcCfgForm").onsubmit = async (e) => {
    e.preventDefault();
    const sRes = await fetch(`${API_BASE}/employees?action=loyalty-config-save`, {
      method: "POST", headers: authHeaders(),
      body: JSON.stringify({
        restaurant_id: useRest,
        program_name: ov.querySelector("#lcName").value.trim(),
        stamps_required: stampsInp.value,
        reward_type: typeSel.value,
        reward_menu_item_id: typeSel.value === "free_item" ? (dishSel.value || null) : null,
        reward_value: valInp.value || 0,
        reward_item_name: titleInp.value.trim(),
        reward_description: ov.querySelector("#lcRewardDesc").value.trim(),
        min_bill_amount: ov.querySelector("#lcMinBill").value,
        review_bonus_stamps: ov.querySelector("#lcRevBonus").value,
        referral_bonus_stamps: ov.querySelector("#lcRefBonus").value,
        visit_cadence_days: ov.querySelector("#lcCadence").value,
        lapse_reminder_days: ov.querySelector("#lcLapse").value,
        latitude: ov.querySelector("#lcLat").value,
        longitude: ov.querySelector("#lcLng").value,
        google_review_url: ov.querySelector("#lcReviewUrl").value.trim()
      })
    });
    const sd = await sRes.json();
    showToast(sd.message || sd.error, sd.success ? "success" : "error");
    ov.remove();
    if (typeof onSavedCb === "function") onSavedCb();
  };
}
window.openLoyaltyConfigModal = openLoyaltyConfigModal;

async function renderStaffListUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;
  const callerRole = String(window.currentUser?.role || "").toLowerCase().trim();
  const canResetStaffPassword = ["superadmin", "super_admin", "storeadmin"].includes(callerRole);

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <h3>🧑‍🍳 Staff Directory &amp; Role Portal Access</h3>
      <button class="btn btn-primary" id="addStaffBtn">+ Add Staff Member</button>
    </div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Code</th><th>Name</th><th>Role</th><th>Phone</th><th>Portal Login</th><th>Actions</th></tr></thead><tbody id="stfBody"></tbody></table></div>
    <div id="extraPortalUsersWrap" style="margin-top:20px;display:none;">
      <h4 style="font-size:14px;font-weight:700;margin-bottom:8px;">🔐 Additional Store Portal Login Accounts</h4>
      <div class="table-container"><table class="data-table"><thead><tr><th>Username</th><th>Full Name</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody id="extraPortalBody"></tbody></table></div>
    </div>
  `;

  let staffCache = [];
  let portalUsersCache = [];

  function openResetPasswordModal({ staffId = null, userId = null, fullName = "", username = "", role = "" }) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box" style="max-width:440px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <h3>🔑 Reset Staff Password</h3>
        <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
      </div>
      <div style="margin:10px 0 12px;padding:10px 12px;border-radius:10px;background:var(--bg2,rgba(255,255,255,0.04));border:1px solid var(--border);font-size:13px;">
        <div><strong>${esc(fullName || username)}</strong> ${role ? `<span class="badge badge-info">${esc(role)}</span>` : ""}</div>
        <div style="color:var(--text3);margin-top:2px;">Username: <code>${esc(username)}</code></div>
      </div>
      <form id="stfResetPwForm">
        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <label class="form-label" style="margin:0;">New Password * (min 6 chars)</label>
            <button type="button" class="btn btn-xs btn-outline" id="genStaffPwBtn">🎲 Generate</button>
          </div>
          <div style="display:flex;gap:6px;">
            <input type="password" id="stfNewPw" class="form-input" required minlength="6" placeholder="Enter new password" autocomplete="new-password">
            <button type="button" class="btn btn-secondary" id="toggleStfPwBtn" title="Show/Hide Password">👁️</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Confirm New Password *</label>
          <input type="password" id="stfConfirmPw" class="form-input" required minlength="6" placeholder="Re-enter new password" autocomplete="new-password">
        </div>
        <div id="stfGenNotice" style="display:none;font-size:12px;padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);margin-bottom:10px;"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary closeM">Cancel</button>
          <button type="submit" class="btn btn-warning" id="stfResetSubmitBtn">🔑 Reset Password</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());

    const pwInp = ov.querySelector("#stfNewPw");
    const confInp = ov.querySelector("#stfConfirmPw");
    const noticeEl = ov.querySelector("#stfGenNotice");

    ov.querySelector("#toggleStfPwBtn").onclick = () => {
      const show = pwInp.type === "password";
      pwInp.type = show ? "text" : "password";
      confInp.type = show ? "text" : "password";
    };

    ov.querySelector("#genStaffPwBtn").onclick = () => {
      const rnd = Math.floor(1000 + Math.random() * 9000);
      const cleanRole = String(role || "Staff").replace(/[^a-zA-Z]/g, "").slice(0, 6);
      const cap = (cleanRole.charAt(0).toUpperCase() + cleanRole.slice(1).toLowerCase()) || "Staff";
      const gen = `${cap}@${rnd}`;
      pwInp.value = gen;
      confInp.value = gen;
      pwInp.type = "text";
      confInp.type = "text";
      noticeEl.style.display = "block";
      noticeEl.innerHTML = `Generated password: <code>${esc(gen)}</code> — share this securely with the staff member.`;
    };

    ov.querySelector("#stfResetPwForm").onsubmit = async (e) => {
      e.preventDefault();
      const pw = pwInp.value;
      if (pw.length < 6) return showToast("Password must be at least 6 characters", "error");
      if (pw !== confInp.value) return showToast("Passwords do not match", "error");
      const btn = ov.querySelector("#stfResetSubmitBtn");
      btn.disabled = true;
      btn.textContent = "⏳ Updating...";
      try {
        const res = await fetch(`${API_BASE}/employees?action=staff-reset-password`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({ staff_id: staffId, user_id: userId, new_password: pw })
        });
        const d = await res.json();
        showToast(d.message || d.error, res.ok && d.success ? "success" : "error");
        if (res.ok && d.success) {
          ov.remove();
          if (userId && window.currentUser && Number(userId) === Number(window.currentUser.id)) {
            showToast("You reset your own password — please sign in again.", "warning");
            setTimeout(() => window.logout?.(false), 1200);
            return;
          }
          load();
        }
      } catch (err) {
        showToast(err.message || "Reset failed", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "🔑 Reset Password";
      }
    };
  }

  function openStaffModal(st = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${st ? `✏️ Edit Staff: ${esc(st.full_name)}` : "🧑‍🍳 Add Staff Member"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="stfForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Full Name *</label><input id="sfName" class="form-input" required value="${esc(st?.full_name || "")}"></div>
          <div class="form-group"><label class="form-label">Role *</label>
            <select id="sfRole" class="form-select">
              ${["waiter", "cashier", "kitchen", "storeadmin", "inventory", "accountant"].map((r) => `<option value="${r}" ${String(st?.role_title || "waiter").toLowerCase() === r ? "selected" : ""}>${r}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="form-label">Phone</label><input id="sfPhone" class="form-input" value="${esc(st?.phone || "")}"></div>
          <div class="form-group"><label class="form-label">Email</label><input type="email" id="sfEmail" class="form-input" value="${esc(st?.email || "")}"></div>
          <div class="form-group"><label class="form-label">Shift</label>
            <select id="sfShift" class="form-select">
              ${["Full Day", "Morning", "Evening"].map((sh) => `<option value="${sh}" ${st?.shift === sh ? "selected" : ""}>${sh}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="form-label">Monthly Salary (₹)</label><input type="number" step="100" id="sfSal" class="form-input" value="${Number(st?.salary ?? 0)}"></div>
        </div>
        <div class="modal-footer" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            ${canResetStaffPassword && st?.username ? `<button type="button" class="btn btn-warning" id="editModalResetPwBtn">🔑 Reset Portal Password</button>` : ""}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-secondary closeM">Cancel</button>
            <button type="submit" class="btn btn-primary">💾 Save Staff</button>
          </div>
        </div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#editModalResetPwBtn")?.addEventListener("click", () => {
      ov.remove();
      openResetPasswordModal({ staffId: st.id, userId: st.user_id, fullName: st.full_name, username: st.username, role: st.login_role || st.role_title });
    });
    ov.querySelector("#stfForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/employees?action=staff-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: st?.id || null,
          restaurant_id: st?.restaurant_id || targetRest,
          full_name: ov.querySelector("#sfName").value.trim(),
          role_title: ov.querySelector("#sfRole").value,
          phone: ov.querySelector("#sfPhone").value.trim() || null,
          email: ov.querySelector("#sfEmail").value.trim() || null,
          shift: ov.querySelector("#sfShift").value,
          salary: ov.querySelector("#sfSal").value || 0
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  async function load() {
    const res = await fetch(`${API_BASE}/employees?action=staff-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    const listData = await res.json();
    staffCache = listData.staff || [];
    portalUsersCache = listData.portal_users || [];

    document.getElementById("stfBody").innerHTML = staffCache.map((s) => `
      <tr>
        <td><code>${esc(s.staff_code || s.id)}</code></td>
        <td><strong>${esc(s.full_name)}</strong>${s.shift ? `<br><small style="color:var(--text3);">${esc(s.shift)}</small>` : ""}</td>
        <td><span class="badge badge-info">${esc(s.role_title)}</span></td>
        <td>${esc(s.phone || "—")}</td>
        <td>${s.username ? `<span class="badge badge-success">${esc(s.username)} (${esc(s.login_role)})</span>` : `<button class="btn btn-xs btn-primary enableLogBtn" data-id="${s.id}" data-role="${esc(s.role_title)}">Enable Login</button>`}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editStfBtn" data-id="${s.id}">✏️ Edit</button>
            ${canResetStaffPassword && s.username ? `<button class="btn btn-xs btn-warning resetPwBtn" data-id="${s.id}">🔑 Reset Password</button>` : ""}
            <button class="btn btn-xs btn-danger delStfBtn" data-id="${s.id}">Remove</button>
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;">No staff members yet.</td></tr>`;

    const linkedUserIds = new Set(staffCache.filter((s) => s.user_id).map((s) => Number(s.user_id)));
    const unlinkedPortalUsers = portalUsersCache.filter((u) => !linkedUserIds.has(Number(u.id)));
    const extraWrap = document.getElementById("extraPortalUsersWrap");
    const extraBody = document.getElementById("extraPortalBody");
    if (extraWrap && extraBody) {
      if (canResetStaffPassword && unlinkedPortalUsers.length > 0) {
        extraWrap.style.display = "block";
        extraBody.innerHTML = unlinkedPortalUsers.map((u) => `
          <tr>
            <td><code>${esc(u.username)}</code></td>
            <td><strong>${esc(u.full_name || u.username)}</strong>${u.restaurant_name ? `<br><small style="color:var(--text3);">${esc(u.restaurant_name)}</small>` : ""}</td>
            <td><span class="badge badge-info">${esc(u.role)}</span></td>
            <td><span class="badge ${u.is_active !== false ? "badge-success" : "badge-danger"}">${u.is_active !== false ? "Active" : "Disabled"}</span></td>
            <td>
              <button class="btn btn-xs btn-warning resetPortalPwBtn" data-uid="${u.id}">🔑 Reset Password</button>
            </td>
          </tr>
        `).join("");
        extraBody.querySelectorAll(".resetPortalPwBtn").forEach((b) => b.onclick = () => {
          const u = portalUsersCache.find((x) => Number(x.id) === Number(b.dataset.uid));
          if (u) openResetPasswordModal({ staffId: null, userId: u.id, fullName: u.full_name, username: u.username, role: u.role });
        });
      } else {
        extraWrap.style.display = "none";
      }
    }

    sub.querySelectorAll(".editStfBtn").forEach((b) => b.onclick = () => openStaffModal(staffCache.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".resetPwBtn").forEach((b) => b.onclick = () => {
      const s = staffCache.find((x) => x.id == b.dataset.id);
      if (s) openResetPasswordModal({ staffId: s.id, userId: s.user_id, fullName: s.full_name, username: s.username, role: s.login_role || s.role_title });
    });
    sub.querySelectorAll(".enableLogBtn").forEach((b) => b.onclick = () => {
      const ov = document.createElement("div");
      ov.className = "modal-overlay";
      ov.innerHTML = `<div class="modal-box" style="max-width:420px;">
        <div style="display:flex;justify-content:space-between;align-items:center;"><h3>🔐 Enable Staff Portal Login</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
        <form id="enLogForm" style="margin-top:10px;">
          <div class="form-group"><label class="form-label">Login Username *</label><input id="elUser" class="form-input" required placeholder="e.g. raju.waiter"></div>
          <div class="form-group"><label class="form-label">Password * (min 6 chars)</label><input type="password" id="elPass" class="form-input" required minlength="6" value="Staff@123"></div>
          <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">Enable Access</button></div>
        </form></div>`;
      document.body.appendChild(ov);
      ov.querySelectorAll(".closeM").forEach((x) => x.onclick = () => ov.remove());
      ov.querySelector("#enLogForm").onsubmit = async (e) => {
        e.preventDefault();
        const r = await fetch(`${API_BASE}/employees?action=staff-enable-access`, {
          method: "POST", headers: authHeaders(),
          body: JSON.stringify({ staff_id: b.dataset.id, username: ov.querySelector("#elUser").value.trim(), password: ov.querySelector("#elPass").value, role: b.dataset.role })
        });
        const d = await r.json();
        showToast(d.message || d.error, d.success ? "success" : "error");
        ov.remove(); load();
      };
    });

    sub.querySelectorAll(".delStfBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Remove Staff?", "Deactivate staff member and login?"))) return;
      await fetch(`${API_BASE}/employees?action=staff-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }

  document.getElementById("addStaffBtn").onclick = () => openStaffModal(null);
  load();
}

async function renderCustomersUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div>
        <h3 style="font-size:16px;font-weight:700;">🧑 Customer Directory &amp; Loyalty Wallet Cards</h3>
        <p style="font-size:12.5px;color:var(--text3);">Save full guest profiles, track 6-stamp Free Biryani rewards, Google review/referral bonuses &amp; 3-week visit reminders.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm" id="loyaltyCfgBtn">🎁 Reward &amp; Stamps Rules</button>
        <button class="btn btn-warning btn-sm" id="runLapseRemBtn">🔔 Send Overdue Reminders</button>
        <button class="btn btn-primary btn-sm" id="addCustBtn">+ Add Guest</button>
      </div>
    </div>

    <div id="loyaltyProgramBanner" class="card" style="padding:12px 16px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;background:linear-gradient(135deg,rgba(153,27,27,0.14),rgba(245,158,11,0.12));border-color:rgba(245,158,11,0.38);">
      <div style="font-size:13px;">Loading active loyalty reward settings...</div>
    </div>

    <div class="stats-grid" id="custStatsGrid">Loading...</div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
      <input type="search" id="custSearchInp" class="form-input" style="flex:1 1 220px;max-width:300px;" placeholder="🔍 Search name, phone, card code...">
      <button type="button" class="btn btn-xs btn-primary custFiltBtn" data-f="all">All Guests</button>
      <button type="button" class="btn btn-xs btn-secondary custFiltBtn" data-f="rewards">🎁 Free Reward Ready</button>
      <button type="button" class="btn btn-xs btn-secondary custFiltBtn" data-f="overdue">⏰ Overdue 21+ Days</button>
    </div>

    <div class="table-container">
      <table class="data-table">
        <thead><tr><th>Guest</th><th>Contact &amp; Details</th><th>Visits &amp; Spend</th><th>Loyalty Card</th><th>Actions</th></tr></thead>
        <tbody id="custTableBody"></tbody>
      </table>
    </div>
  `;

  let activeFilter = "all";
  let lastCustomers = [];
  let lastProgram = null;

  async function load() {
    const q = encodeURIComponent(document.getElementById("custSearchInp")?.value.trim() || "");
    const res = await fetch(`${API_BASE}/employees?action=customers-list&restaurant_id=${effRest}&search=${q}&filter=${activeFilter}`, { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok || !d.success) return showToast(d.error || "Failed to load customers", "error");

    lastCustomers = d.customers || [];
    lastProgram = d.program || {};
    const sm = d.summary || {};

    const rewardTypeMap = {
      free_item: "🍲 Free Dish",
      flat_discount: "💵 Flat ₹ Discount",
      percent_discount: "💯 % Bill Discount",
      custom_gift: "🎁 Custom Treat"
    };
    const rTypeLbl = rewardTypeMap[lastProgram.reward_type || "free_item"] || "🎁 Loyalty Reward";
    const bannerEl = document.getElementById("loyaltyProgramBanner");
    if (bannerEl) {
      bannerEl.innerHTML = `
        <div>
          <div style="font-size:12px;font-weight:700;color:var(--warning);text-transform:uppercase;">
            ${esc(lastProgram.program_name || "Royal Biryani Club")} • ${rTypeLbl}
          </div>
          <div style="font-size:14.5px;font-weight:700;margin-top:2px;">
            Complete <strong>${lastProgram.stamps_required || 6} Stamps</strong> → Earn <strong>${esc(lastProgram.reward_item_name || "Free Signature Biryani")}</strong>
          </div>
          <div style="font-size:11.5px;color:var(--text3);margin-top:2px;">
            Review Bonus: +${lastProgram.review_bonus_stamps ?? 1} Stamp · Referral Bonus: +${lastProgram.referral_bonus_stamps ?? 1} Stamp · Min Bill: ₹${lastProgram.min_bill_amount ?? 0}
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="loyaltyCfgBannerBtn">✏️ Change Reward / Stamps</button>
      `;
      document.getElementById("loyaltyCfgBannerBtn")?.addEventListener("click", () => openLoyaltyConfigModal(targetRest, load));
    }

    document.getElementById("custStatsGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">👥</div><div><div class="stat-value">${sm.total_customers || 0}</div><div class="stat-label">Saved Guests</div></div></div>
      <div class="stat-card"><div class="stat-icon">💳</div><div><div class="stat-value">${sm.active_cards || 0}</div><div class="stat-label">Wallet Passes Issued</div></div></div>
      <div class="stat-card"><div class="stat-icon">🎁</div><div><div class="stat-value" style="color:var(--success);">${sm.rewards_ready || 0}</div><div class="stat-label">${esc(lastProgram.reward_item_name || "Free Rewards")} Ready</div></div></div>
      <div class="stat-card"><div class="stat-icon">⏰</div><div><div class="stat-value" style="color:var(--warning);">${sm.overdue_regulars || 0}</div><div class="stat-label">Overdue ${lastProgram.lapse_reminder_days || 21}+ Days</div></div></div>
    `;

    const origin = window.location.origin;
    document.getElementById("custTableBody").innerHTML = lastCustomers.map((c) => {
      const req = c.stamps_required || 6;
      const cardUrl = c.card_code && c.card_token ? `${origin}/card.html?c=${encodeURIComponent(c.card_code)}&t=${encodeURIComponent(c.card_token)}` : "";
      return `
        <tr>
          <td>
            <strong>${esc(c.name)}</strong>
            ${c.tags ? `<div style="font-size:11px;color:var(--primary-light);">🏷️ ${esc(c.tags)}</div>` : ""}
            ${c.notes ? `<div style="font-size:11px;color:var(--text3);">${esc(c.notes)}</div>` : ""}
          </td>
          <td>
            <div>📱 <strong>${esc(c.phone)}</strong></div>
            ${c.email ? `<div style="font-size:11.5px;color:var(--text3);">✉️ ${esc(c.email)}</div>` : ""}
            ${c.gstin ? `<div style="font-size:11px;color:var(--text3);">GSTIN: ${esc(c.gstin)}</div>` : ""}
          </td>
          <td>
            <div><strong>${c.visits_count || 0} visits</strong> • ${formatCurrency(c.total_spent)}</div>
            <div style="font-size:11.5px;color:${c.needs_reminder ? "var(--warning)" : "var(--text3)"};">
              ${c.last_visit_at ? `Last: ${formatDate(c.last_visit_at)} (${c.days_since_visit ?? 0}d ago)` : "New guest"}
              ${c.needs_reminder ? " ⏰" : ""}
            </div>
          </td>
          <td>
            ${c.card_code ? `
              <div><code>${esc(c.card_code)}</code> • <strong>${c.stamps_count}/${req}</strong> 🍚</div>
              ${Number(c.rewards_available || 0) > 0 ? `<span class="badge badge-success">🎁 ${c.rewards_available} Free Ready!</span>` : `<small style="color:var(--text3);">Lifetime: ${c.lifetime_stamps || 0} stamps</small>`}
            ` : `<span style="color:var(--text3);font-size:12px;">No card yet</span>`}
          </td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button class="btn btn-xs btn-secondary editCustBtn" data-id="${c.id}">✏️ Edit</button>
              <button class="btn btn-xs btn-primary stampCustBtn" data-id="${c.id}">⭐ +1 Stamp</button>
              ${Number(c.rewards_available || 0) > 0 ? `<button class="btn btn-xs btn-success redeemCustBtn" data-id="${c.id}" data-card="${c.card_id}">🎁 Redeem</button>` : ""}
              ${c.needs_reminder && c.card_id ? `<button class="btn btn-xs btn-warning remCustBtn" data-card="${c.card_id}">🔔 Remind</button>` : ""}
              ${cardUrl ? `<a href="${esc(cardUrl)}" target="_blank" class="btn btn-xs btn-outline">💳 Pass</a>` : ""}
            </div>
          </td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text3);">No matching guests yet. Guests are saved automatically when settling bills or click "+ Add Guest".</td></tr>`;

    sub.querySelectorAll(".editCustBtn").forEach((b) => b.onclick = () => {
      const cust = lastCustomers.find((x) => x.id == b.dataset.id);
      if (cust) openCustomerModal(cust);
    });

    sub.querySelectorAll(".stampCustBtn").forEach((b) => b.onclick = async () => {
      const resS = await fetch(`${API_BASE}/employees?action=loyalty-stamp`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ customer_id: b.dataset.id, stamps: 1 })
      });
      const sd = await resS.json();
      showToast(sd.message || sd.error, sd.success ? "success" : "error");
      load();
    });

    sub.querySelectorAll(".redeemCustBtn").forEach((b) => b.onclick = async () => {
      if (!(await confirmDialog("Redeem Reward?", `Redeem 1x ${lastProgram.reward_item_name || "Free Signature Biryani"}?`))) return;
      const resR = await fetch(`${API_BASE}/employees?action=loyalty-redeem`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ customer_id: b.dataset.id, card_id: b.dataset.card })
      });
      const rd = await resR.json();
      showToast(rd.message || rd.error, rd.success ? "success" : "error");
      load();
    });

    sub.querySelectorAll(".remCustBtn").forEach((b) => b.onclick = async () => {
      const resM = await fetch(`${API_BASE}/employees?action=loyalty-send-reminder`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ restaurant_id: targetRest, card_id: b.dataset.card })
      });
      const md = await resM.json();
      showToast(md.message || md.error, md.success ? "success" : "error");
      load();
    });
  }

  function openCustomerModal(cust = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    ov.innerHTML = `
      <div class="modal-box" style="max-width:560px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h3>${cust ? `✏️ Edit Guest: ${esc(cust.name)}` : "👤 Save Guest Details & Issue Loyalty Pass"}</h3>
          <button type="button" class="btn btn-xs btn-outline closeM">&times;</button>
        </div>
        <form id="custForm">
          <div class="form-grid">
            <div class="form-group"><label class="form-label">Full Name *</label><input id="cfName" class="form-input" required value="${esc(cust?.name || "")}"></div>
            <div class="form-group"><label class="form-label">Mobile Number *</label><input type="tel" id="cfPhone" class="form-input" required value="${esc(cust?.phone || "")}"></div>
            <div class="form-group"><label class="form-label">Email</label><input type="email" id="cfEmail" class="form-input" value="${esc(cust?.email || "")}"></div>
            <div class="form-group"><label class="form-label">Tags (e.g. VIP, Family)</label><input id="cfTags" class="form-input" value="${esc(cust?.tags || "")}"></div>
            <div class="form-group"><label class="form-label">Birthday</label><input type="date" id="cfBday" class="form-input" value="${cust?.birthday ? String(cust.birthday).slice(0, 10) : ""}"></div>
            <div class="form-group"><label class="form-label">Anniversary</label><input type="date" id="cfAnniv" class="form-input" value="${cust?.anniversary ? String(cust.anniversary).slice(0, 10) : ""}"></div>
          </div>
          <div class="form-group"><label class="form-label">GSTIN (Optional for B2B bills)</label><input id="cfGstin" class="form-input" value="${esc(cust?.gstin || "")}"></div>
          <div class="form-group"><label class="form-label">Address</label><input id="cfAddr" class="form-input" value="${esc(cust?.address || "")}"></div>
          <div class="form-group"><label class="form-label">Preferences / Notes (e.g. Extra spicy, corner table)</label><input id="cfNotes" class="form-input" value="${esc(cust?.notes || "")}"></div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary closeM">Cancel</button>
            <button type="submit" class="btn btn-primary" id="cfSaveBtn">💾 Save Guest &amp; Loyalty Pass</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#custForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = ov.querySelector("#cfSaveBtn");
      btn.disabled = true;
      const r = await fetch(`${API_BASE}/employees?action=customer-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: cust?.id,
          restaurant_id: cust?.restaurant_id || targetRest,
          name: ov.querySelector("#cfName").value.trim(),
          phone: ov.querySelector("#cfPhone").value.trim(),
          email: ov.querySelector("#cfEmail").value.trim() || null,
          tags: ov.querySelector("#cfTags").value.trim() || null,
          birthday: ov.querySelector("#cfBday").value || null,
          anniversary: ov.querySelector("#cfAnniv").value || null,
          gstin: ov.querySelector("#cfGstin").value.trim() || null,
          address: ov.querySelector("#cfAddr").value.trim() || null,
          notes: ov.querySelector("#cfNotes").value.trim() || null,
          issue_loyalty_card: true
        })
      });
      const d = await r.json();
      if (!r.ok || !d.success) { showToast(d.error || "Save failed", "error"); btn.disabled = false; return; }
      showToast(d.message, "success");
      ov.remove();
      load();
    };
  }

  on("addCustBtn", "click", () => openCustomerModal(null));
  on("loyaltyCfgBtn", "click", () => openLoyaltyConfigModal(targetRest, load));
  on("runLapseRemBtn", "click", async () => {
    const res = await fetch(`${API_BASE}/employees?action=loyalty-run-lapsed-reminders`, {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ restaurant_id: targetRest })
    });
    const d = await res.json();
    showToast(d.message || d.error, d.success ? "success" : "error");
    load();
  });
  document.getElementById("custSearchInp").addEventListener("input", load);
  sub.querySelectorAll(".custFiltBtn").forEach((b) => b.onclick = () => {
    activeFilter = b.dataset.f;
    sub.querySelectorAll(".custFiltBtn").forEach((x) => {
      x.classList.toggle("btn-primary", x === b);
      x.classList.toggle("btn-secondary", x !== b);
    });
    load();
  });

  load();
}

async function renderExpensesCashUI(sub) {
  const effRest = window.getEffectiveRestaurantId();
  const targetRest = effRest === "all" ? 1 : effRest;

  sub.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <h3>💸 Daily Expenses &amp; Cash Drawer</h3>
      <button class="btn btn-primary" id="addExpBtn">+ Record Expense</button>
    </div>
    <div class="stats-grid" id="cashGrid"></div>
    <div class="table-container"><table class="data-table"><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Mode</th><th>Amount</th><th>Actions</th></tr></thead><tbody id="expBody"></tbody></table></div>
  `;

  let expensesCache = [];
  function openExpenseModal(ex = null) {
    const ov = document.createElement("div");
    ov.className = "modal-overlay";
    const dt = ex?.expense_date ? String(ex.expense_date).slice(0, 10) : today();
    const cats = ["Kitchen Supplies", "Vegetables & Meat", "Gas & Utilities", "Staff Welfare", "Maintenance", "Marketing", "Other"];
    ov.innerHTML = `<div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;"><h3>${ex ? `✏️ Edit Expense #${ex.id}` : "💸 Record Expense"}</h3><button type="button" class="btn btn-xs btn-outline closeM">&times;</button></div>
      <form id="expForm" style="margin-top:10px;">
        <div class="form-grid">
          <div class="form-group"><label class="form-label">Category</label>
            <select id="exCat" class="form-select">${cats.map((c) => `<option value="${esc(c)}" ${ex?.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
          </div>
          <div class="form-group"><label class="form-label">Amount (₹) *</label><input type="number" step="0.01" min="0.01" id="exAmt" class="form-input" required value="${ex?.amount ?? ""}"></div>
          <div class="form-group"><label class="form-label">Payment Mode</label>
            <select id="exMode" class="form-select">
              ${["cash", "upi", "bank"].map((m) => `<option value="${m}" ${ex?.payment_mode === m ? "selected" : ""}>${m.toUpperCase()}</option>`).join("")}
            </select>
          </div>
          <div class="form-group"><label class="form-label">Date</label><input type="date" id="exDate" class="form-input" value="${esc(dt)}"></div>
        </div>
        <div class="form-group"><label class="form-label">Description *</label><input id="exDesc" class="form-input" required value="${esc(ex?.description || "")}" placeholder="e.g. Fresh Milk, Gas Cylinder, Spices"></div>
        <div class="modal-footer"><button type="button" class="btn btn-secondary closeM">Cancel</button><button type="submit" class="btn btn-primary">💾 Save Expense</button></div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.querySelectorAll(".closeM").forEach((b) => b.onclick = () => ov.remove());
    ov.querySelector("#expForm").onsubmit = async (e) => {
      e.preventDefault();
      const res = await fetch(`${API_BASE}/employees?action=expense-save`, {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          id: ex?.id || null,
          restaurant_id: ex?.restaurant_id || targetRest,
          category: ov.querySelector("#exCat").value,
          amount: ov.querySelector("#exAmt").value,
          payment_mode: ov.querySelector("#exMode").value,
          expense_date: ov.querySelector("#exDate").value,
          description: ov.querySelector("#exDesc").value.trim()
        })
      });
      const d = await res.json();
      showToast(d.message || d.error, d.success ? "success" : "error");
      ov.remove(); load();
    };
  }

  async function load() {
    const res = await fetch(`${API_BASE}/employees?action=expenses-list&restaurant_id=${effRest}`, { headers: authHeaders() });
    const d = await res.json();
    const cs = d.cash_summary || {};
    expensesCache = d.expenses || [];
    const netCash = Number(cs.today_cash_sales || 0) - Number(cs.today_expenses || 0);

    document.getElementById("cashGrid").innerHTML = `
      <div class="stat-card"><div class="stat-icon">💵</div><div><div class="stat-value">${formatCurrency(cs.today_cash_sales)}</div><div class="stat-label">Today Cash Sales</div></div></div>
      <div class="stat-card"><div class="stat-icon">📱</div><div><div class="stat-value">${formatCurrency(cs.today_digital_sales)}</div><div class="stat-label">Today UPI / Card</div></div></div>
      <div class="stat-card"><div class="stat-icon">💸</div><div><div class="stat-value" style="color:var(--danger);">${formatCurrency(cs.today_expenses)}</div><div class="stat-label">Today Expenses</div></div></div>
      <div class="stat-card"><div class="stat-icon">🏦</div><div><div class="stat-value" style="color:var(--success);">${formatCurrency(netCash)}</div><div class="stat-label">Est. Net Cash in Drawer</div></div></div>
    `;

    document.getElementById("expBody").innerHTML = expensesCache.map((e) => `
      <tr>
        <td>${formatDate(e.expense_date)}</td>
        <td><span class="badge badge-info">${esc(e.category)}</span></td>
        <td>${esc(e.description)}</td>
        <td>${esc(e.payment_mode).toUpperCase()}</td>
        <td style="color:var(--danger);font-weight:700;">${formatCurrency(e.amount)}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-secondary editExpBtn" data-id="${e.id}">✏️ Edit</button>
            <button class="btn btn-xs btn-danger delExpBtn" data-id="${e.id}">Delete</button>
          </div>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="text-align:center;">No expenses recorded.</td></tr>`;

    sub.querySelectorAll(".editExpBtn").forEach((b) => b.onclick = () => openExpenseModal(expensesCache.find((x) => x.id == b.dataset.id)));
    sub.querySelectorAll(".delExpBtn").forEach((b) => b.onclick = async () => {
      await fetch(`${API_BASE}/employees?action=expense-delete`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: b.dataset.id }) });
      load();
    });
  }

  document.getElementById("addExpBtn").onclick = () => openExpenseModal(null);
  load();
}
