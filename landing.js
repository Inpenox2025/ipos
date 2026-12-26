(function () {
  const esc = (s) => {
    const d = document.createElement("div");
    d.textContent = String(s ?? "");
    return d.innerHTML;
  };

  let state = {
    restaurant: null,
    restaurants: [],
    categories: [],
    items: [],
    activeCategory: "all",
    activeDiet: "all",
    search: ""
  };

  // Theme toggle (sync desktop + mobile theme buttons)
  const themeBtn = document.getElementById("landingThemeBtn");
  const mobileThemeBtn = document.getElementById("mobileThemeBtn");
  const savedTheme = localStorage.getItem("ipos_theme") || "dark";
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("ipos_theme", t);
    const icon = t === "dark" ? "☀️" : "🌙";
    if (themeBtn) themeBtn.textContent = icon;
    if (mobileThemeBtn) mobileThemeBtn.textContent = icon;
  }
  applyTheme(savedTheme);
  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur === "dark" ? "light" : "dark");
  }
  themeBtn?.addEventListener("click", toggleTheme);
  mobileThemeBtn?.addEventListener("click", toggleTheme);

  // Mobile menubar drawer toggle
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  const mobileDrawer = document.getElementById("mobileNavDrawer");
  function setMobileMenu(open) {
    if (!mobileDrawer || !mobileMenuBtn) return;
    mobileDrawer.hidden = !open;
    mobileMenuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    mobileMenuBtn.innerHTML = open ? "<span>✕</span><span>Close</span>" : "<span>☰</span><span>Menu</span>";
  }
  mobileMenuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    setMobileMenu(Boolean(mobileDrawer?.hidden));
  });
  mobileDrawer?.querySelectorAll("a").forEach((a) => {
    a.addEventListener("click", () => setMobileMenu(false));
  });
  document.addEventListener("click", (e) => {
    if (mobileDrawer && !mobileDrawer.hidden && !mobileDrawer.contains(e.target) && !mobileMenuBtn?.contains(e.target)) {
      setMobileMenu(false);
    }
  });

  // Set default booking date = today
  const bkDateEl = document.getElementById("bkDate");
  if (bkDateEl) {
    const todayIso = new Date().toISOString().split("T")[0];
    bkDateEl.value = todayIso;
    bkDateEl.min = todayIso;
  }

  function dietBadge(ft) {
    if (ft === "veg") return "🟢 Veg";
    if (ft === "egg") return "🟡 Egg";
    return "🔺 Non-Veg";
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

  async function loadShowcase(restSlugOrId = "") {
    const qs = new URLSearchParams({ action: "public-showcase" });
    const urlParams = new URLSearchParams(window.location.search);
    const paramRest = restSlugOrId || urlParams.get("r") || urlParams.get("slug") || "";
    if (paramRest) qs.set("r", paramRest);

    try {
      const res = await fetch(`/api/orders?${qs.toString()}`);
      const data = await res.json();
      if (!data.success || !data.restaurant) {
        document.getElementById("menuGrid").innerHTML =
          `<div class="empty-box">Restaurant menu not initialized yet. Visit <a href="/api/setup" style="color:var(--gold);">/api/setup</a> or log in to <a href="/admin" style="color:var(--gold);">/admin</a>.</div>`;
        return;
      }

      state.restaurant = data.restaurant;
      state.restaurants = data.restaurants || [data.restaurant];
      state.categories = data.categories || [];
      state.items = data.items || [];

      const r = state.restaurant;
      document.title = `${r.name} — Menu Showcase & Table Booking`;
      document.getElementById("brandName").textContent = r.name.replace(" Family Restaurant", "");
      document.getElementById("brandSub").textContent = `${r.city || "Family Restaurant"} • ${r.phone || ""}`;
      document.getElementById("heroRestName").textContent = r.name;
      document.getElementById("heroCity").textContent = r.city || "Ramachandrapuram";
      document.getElementById("heroPhone").textContent = r.phone || "95533 28899";
      document.getElementById("heroDishCount").textContent = `${state.items.length} Live Dishes`;
      document.getElementById("footerAddress").textContent = r.address || r.city || "";
      document.getElementById("footerPhone").textContent = r.phone || "";
      document.getElementById("copyrightName").textContent = r.name;
      if (r.catering_note) document.getElementById("cateringNote").textContent = r.catering_note;
      if (r.logo_url) {
        document.getElementById("brandLogo").innerHTML = `<img src="${esc(r.logo_url)}" alt="${esc(r.name)}">`;
      }

      // Multi-branch selector
      const branchSel = document.getElementById("branchSelect");
      const bkBranch = document.getElementById("bkBranch");
      if (branchSel && state.restaurants.length > 1) {
        branchSel.style.display = "inline-block";
        branchSel.innerHTML = state.restaurants.map((br) => `<option value="${br.id}" ${br.id === r.id ? "selected" : ""}>${esc(br.name)}</option>`).join("");
        branchSel.onchange = () => loadShowcase(branchSel.value);
      }
      if (bkBranch) {
        bkBranch.innerHTML = state.restaurants.map((br) => `<option value="${br.id}" ${br.id === r.id ? "selected" : ""}>${esc(br.name)}</option>`).join("");
        bkBranch.onchange = () => loadBookingFloors(bkBranch.value);
      }

      renderFeaturedHero();
      renderCategories();
      renderMenuGrid();
      loadBookingFloors(r.id);

      // Update live Admin-configured Loyalty Club promo on Landing Page
      const lp = data.loyalty_program;
      if (lp) {
        const stampsGoal = Number(lp.stamps_required || 6);
        const rewardName = lp.reward_item_name || "Free Signature Biryani";
        const progName = lp.program_name || "Royal Biryani Club";
        const elGoal = document.getElementById("lpStampsGoal");
        const elRew = document.getElementById("lpRewardName");
        const elTitleBrand = document.getElementById("lpCardBrand");
        const elCardSub = document.getElementById("lpCardSub");
        const elFoot = document.getElementById("lpCardRewardLine");
        const elStamps = document.getElementById("lpPreviewStamps");
        if (elGoal) elGoal.textContent = String(stampsGoal);
        if (elRew) elRew.textContent = rewardName;
        if (elTitleBrand) elTitleBrand.textContent = progName;
        if (elCardSub) elCardSub.textContent = `${r.name} VIP Pass`;
        if (elFoot) elFoot.textContent = `Complete ${stampsGoal} stamps → Unlock ${rewardName}!`;
        if (elStamps && stampsGoal >= 2 && stampsGoal <= 12) {
          elStamps.style.gridTemplateColumns = `repeat(${Math.min(6, stampsGoal)}, 1fr)`;
          const earnedDemo = Math.max(1, Math.min(stampsGoal - 1, Math.floor(stampsGoal * 0.65)));
          elStamps.innerHTML = Array.from({ length: stampsGoal }).map((_, idx) => {
            if (idx === stampsGoal - 1) return `<div class="lp-st reward">🎁</div>`;
            if (idx < earnedDemo) return `<div class="lp-st earned">🍚</div>`;
            return `<div class="lp-st">${idx + 1}</div>`;
          }).join("");
        }
      }
    } catch (err) {
      document.getElementById("menuGrid").innerHTML = `<div class="empty-box">Unable to load menu right now.</div>`;
    }
  }

  async function loadBookingFloors(restId) {
    try {
      const res = await fetch(`/api/tables?action=public-booking-info&r=${encodeURIComponent(restId)}`);
      const data = await res.json();
      const floors = data.floors || [];
      const bkFloor = document.getElementById("bkFloor");
      const floorCards = document.getElementById("bookingFloorCards");
      if (bkFloor) {
        bkFloor.innerHTML = `<option value="">Any Available Floor</option>` +
          floors.map((f) => `<option value="${f.id}">${esc(f.name)} (${f.total_seats || 0} seats)</option>`).join("");
      }
      if (floorCards && floors.length > 0) {
        floorCards.innerHTML = floors.map((f) => `<div class="floor-pill-card">🪑 ${esc(f.name)} • ${f.total_tables} Tables</div>`).join("");
      }
    } catch (_) {}
  }

  function renderFeaturedHero() {
    const wrap = document.getElementById("heroFeaturedList");
    if (!wrap) return;
    let featured = state.items.filter((x) => x.is_featured && x.is_available);
    if (featured.length === 0) featured = state.items.slice(0, 6);
    featured = featured.slice(0, 6);

    wrap.innerHTML = featured.map((d) => `
      <div class="mini-item" data-dish-id="${d.id}">
        ${d.image_url
          ? `<img class="mini-thumb" src="${esc(d.image_url)}" alt="${esc(d.name)}" loading="lazy">`
          : `<div class="mini-thumb">${catEmoji(d.category_name)}</div>`}
        <div>
          <div class="mini-title">${esc(d.name)}</div>
          <div class="mini-sub">${dietBadge(d.food_type)} • ${esc(d.category_name || "")}</div>
        </div>
        <div class="mini-price">₹${Number(d.price).toFixed(0)}</div>
      </div>
    `).join("");

    wrap.querySelectorAll(".mini-item").forEach((el) => {
      el.addEventListener("click", () => openDishModal(parseInt(el.dataset.dishId, 10)));
    });
  }

  function renderCategories() {
    const wrap = document.getElementById("categoryTabs");
    if (!wrap) return;
    const tabs = [{ id: "all", name: "All Items", icon: "🍽️" }, ...state.categories];
    wrap.innerHTML = tabs.map((c) => `
      <button type="button" class="cat-tab ${String(state.activeCategory) === String(c.id) ? "active" : ""}" data-cat="${c.id}">
        ${esc(c.icon || "")} ${esc(c.name)}
      </button>
    `).join("");
    wrap.querySelectorAll(".cat-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeCategory = btn.dataset.cat;
        renderCategories();
        renderMenuGrid();
      });
    });
  }

  function renderMenuGrid() {
    const grid = document.getElementById("menuGrid");
    if (!grid) return;
    const q = state.search.trim().toLowerCase();
    const filtered = state.items.filter((d) => {
      if (state.activeCategory !== "all" && String(d.category_id) !== String(state.activeCategory)) return false;
      if (state.activeDiet !== "all" && String(d.food_type) !== state.activeDiet) return false;
      if (q && !(`${d.name} ${d.category_name || ""} ${d.description || ""}`.toLowerCase().includes(q))) return false;
      return true;
    });

    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-box">No dishes matched your filter. Try clearing search or category.</div>`;
      return;
    }

    grid.innerHTML = filtered.map((d) => `
      <div class="dish-card" data-dish-id="${d.id}">
        <div class="dish-img-wrap">
          ${d.image_url
            ? `<img src="${esc(d.image_url)}" alt="${esc(d.name)}" loading="lazy">`
            : `<div class="dish-placeholder">${catEmoji(d.category_name)}</div>`}
          <span class="dish-diet-tag">${dietBadge(d.food_type)}</span>
          ${d.is_featured ? `<span class="dish-feat-tag">★ Chef Special</span>` : ""}
        </div>
        <div class="dish-body">
          <div class="dish-cat">${esc(d.category_name || "Special")}</div>
          <div class="dish-title">${esc(d.name)}</div>
          <div class="dish-desc">${esc(d.description || `Freshly prepared in ${d.prep_time_mins || 15} mins`)}</div>
          <div class="dish-foot">
            <div class="dish-price">₹${Number(d.price).toFixed(0)}${d.half_price ? ` <span style="font-size:12px;color:var(--text3);">/ Half ₹${Number(d.half_price).toFixed(0)}</span>` : ""}</div>
            <span class="dish-avail ${d.is_available ? "" : "out"}">${d.is_available ? "● Available" : "Out of Stock"}</span>
          </div>
        </div>
      </div>
    `).join("");

    grid.querySelectorAll(".dish-card").forEach((card) => {
      card.addEventListener("click", () => openDishModal(parseInt(card.dataset.dishId, 10)));
    });
  }

  function openDishModal(id) {
    const d = state.items.find((x) => x.id === id);
    if (!d) return;
    const modal = document.getElementById("dishLightbox");
    const img = document.getElementById("lbImg");
    const ph = document.getElementById("lbPlaceholder");
    if (d.full_image_url || d.image_url) {
      img.src = d.full_image_url || d.image_url;
      img.alt = d.name;
      img.style.display = "block";
      ph.style.display = "none";
    } else {
      img.style.display = "none";
      ph.style.display = "flex";
      ph.textContent = catEmoji(d.category_name);
    }
    document.getElementById("lbBadges").textContent = `${dietBadge(d.food_type)} • ${d.category_name || ""} • ⏱️ ${d.prep_time_mins || 15} mins`;
    document.getElementById("lbTitle").textContent = d.name;
    document.getElementById("lbDesc").textContent = d.description || "Prepared fresh to order at our kitchen.";
    document.getElementById("lbPrice").textContent = `₹${Number(d.price).toFixed(2)}` + (d.half_price ? `  |  Half: ₹${Number(d.half_price).toFixed(2)}` : "");
    modal.style.display = "flex";
  }

  document.getElementById("closeLightbox")?.addEventListener("click", () => {
    document.getElementById("dishLightbox").style.display = "none";
  });
  document.getElementById("dishLightbox")?.addEventListener("click", (e) => {
    if (e.target.id === "dishLightbox") e.target.style.display = "none";
  });

  document.getElementById("menuSearchInput")?.addEventListener("input", (e) => {
    state.search = e.target.value || "";
    renderMenuGrid();
  });
  document.querySelectorAll(".diet-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeDiet = btn.dataset.diet;
      document.querySelectorAll(".diet-pill").forEach((b) => b.classList.toggle("active", b === btn));
      renderMenuGrid();
    });
  });

  // Specialty visual cards + hero food chips filter Menu cleanly
  function jumpToDishFilter(kw) {
    const k = String(kw || "").trim().toLowerCase();
    const matchedCat = state.categories.find((c) => String(c.name || "").toLowerCase().includes(k));
    if (matchedCat) {
      state.activeCategory = String(matchedCat.id);
      state.search = "";
      const sInp = document.getElementById("menuSearchInput");
      if (sInp) sInp.value = "";
      renderCategories();
      renderMenuGrid();
    } else {
      state.activeCategory = "all";
      state.search = k;
      const sInp = document.getElementById("menuSearchInput");
      if (sInp) sInp.value = kw;
      renderCategories();
      renderMenuGrid();
    }
    document.getElementById("menu")?.scrollIntoView({ behavior: "smooth" });
  }
  document.querySelectorAll("[data-jump-cat]").forEach((el) => {
    el.addEventListener("click", () => jumpToDishFilter(el.dataset.jumpCat));
  });
  document.querySelectorAll("[data-filter-q]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      jumpToDishFilter(el.dataset.filterQ);
    });
  });

  // Table Booking Submit
  document.getElementById("tableBookingForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("bkSubmitBtn");
    const msgEl = document.getElementById("bkMessage");
    btn.disabled = true;
    btn.textContent = "⏳ Booking Table...";
    msgEl.style.display = "none";

    try {
      const payload = {
        restaurant_id: document.getElementById("bkBranch").value || state.restaurant?.id || 1,
        floor_id: document.getElementById("bkFloor").value || null,
        customer_name: document.getElementById("bkName").value.trim(),
        customer_phone: document.getElementById("bkPhone").value.trim(),
        customer_email: document.getElementById("bkEmail").value.trim() || null,
        booking_date: document.getElementById("bkDate").value,
        booking_time: document.getElementById("bkTime").value,
        party_size: document.getElementById("bkGuests").value,
        occasion: document.getElementById("bkOccasion").value || null,
        special_requests: document.getElementById("bkNotes").value.trim() || null
      };
      const res = await fetch("/api/tables?action=public-book-table", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Booking failed");

      msgEl.className = "bk-message ok";
      msgEl.textContent = `✅ ${data.message} (${payload.booking_date} at ${payload.booking_time} for ${payload.party_size} guests)`;
      msgEl.style.display = "block";
      document.getElementById("tableBookingForm").reset();
      if (bkDateEl) bkDateEl.value = new Date().toISOString().split("T")[0];
    } catch (err) {
      msgEl.className = "bk-message err";
      msgEl.textContent = "❌ " + err.message;
      msgEl.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = "✅ Confirm Table Booking";
    }
  });

  // Lookup Reservation
  document.getElementById("lookupBookingBtn")?.addEventListener("click", async () => {
    const val = document.getElementById("lookupCodeInput").value.trim();
    const out = document.getElementById("lookupResult");
    if (!val) return;
    out.textContent = "Checking...";
    const isCode = /^BK-/i.test(val);
    const qs = isCode ? `booking_code=${encodeURIComponent(val)}` : `phone=${encodeURIComponent(val)}`;
    try {
      const res = await fetch(`/api/tables?action=public-booking-lookup&${qs}`);
      const data = await res.json();
      if (!data.bookings || !data.bookings.length) {
        out.textContent = "No matching reservation found.";
        return;
      }
      out.innerHTML = data.bookings.map((b) =>
        `<div style="padding:8px 0;border-top:1px solid var(--border);">
          <strong>${esc(b.booking_code)}</strong> — ${esc(b.customer_name)} (${b.party_size} guests) on <strong>${esc(String(b.booking_date).slice(0, 10))}</strong> at <strong>${esc(b.booking_time)}</strong> • Status: <strong style="color:var(--gold);text-transform:uppercase;">${esc(b.status)}</strong> ${b.table_code ? `(Table ${esc(b.table_code)})` : ""}
        </div>`
      ).join("");
    } catch (_) {
      out.textContent = "Lookup failed.";
    }
  });

  loadShowcase();
})();
