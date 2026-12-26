(function () {
  const esc = (s) => {
    const d = document.createElement("div");
    d.textContent = String(s ?? "");
    return d.innerHTML;
  };

  (function initTheme() {
    const btn = document.getElementById("cardThemeBtn");
    const saved = localStorage.getItem("ipos_theme") || "dark";
    function apply(t) {
      document.documentElement.setAttribute("data-theme", t);
      localStorage.setItem("ipos_theme", t);
      if (btn) btn.textContent = t === "dark" ? "☀️ Light" : "🌙 Dark";
    }
    apply(saved);
    btn?.addEventListener("click", () => {
      apply((document.documentElement.getAttribute("data-theme") || "dark") === "dark" ? "light" : "dark");
    });
  })();

  const params = new URLSearchParams(window.location.search);
  let cardCode = params.get("c") || params.get("card_code") || "";
  let cardToken = params.get("t") || params.get("token") || "";
  const refCode = params.get("ref") || "";
  const restParam = params.get("r") || "";

  if (!cardCode && !refCode) {
    try {
      const saved = JSON.parse(localStorage.getItem("ipos_my_loyalty_card") || "null");
      if (saved && saved.c && saved.t) {
        cardCode = saved.c;
        cardToken = saved.t;
      }
    } catch (_) {}
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  async function showLocalNotification(title, body, url) {
    if (!("Notification" in window) || Notification.permission !== "granted") return false;
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, { body, icon: "/assets/favicon.svg", data: { url } });
        return true;
      }
      new Notification(title, { body });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function loadCard() {
    const root = document.getElementById("cardRoot");
    const qs = new URLSearchParams({ action: "public-loyalty-card" });
    if (cardCode && cardToken) {
      qs.set("c", cardCode);
      qs.set("t", cardToken);
    } else if (refCode) {
      qs.set("ref", refCode);
    }
    if (restParam) qs.set("r", restParam);

    try {
      const res = await fetch(`/api/pos?${qs.toString()}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        root.innerHTML = `<div class="panel"><h3>Loyalty Pass</h3><p>${esc(data.error || "Unable to open loyalty card.")}</p><a href="/" class="cta-btn" style="display:block;text-align:center;text-decoration:none;">Explore Menu</a></div>`;
        return;
      }

      if (data.mode === "join" || data.mode === "referral_invite") {
        renderJoinScreen(root, data);
        return;
      }

      try {
        localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: data.card.card_code, t: data.card.card_token }));
      } catch (_) {}

      renderWalletCard(root, data);
    } catch (_) {
      root.innerHTML = `<div class="panel">Unable to load loyalty card right now.</div>`;
    }
  }

  function renderJoinScreen(root, data) {
    const r = data.restaurant;
    const p = data.program;
    const invitedBy = data.referral?.invited_by;
    const code = data.referral?.referral_code || refCode;

    root.innerHTML = `
      <div class="wallet-pass">
        <div class="wallet-top">
          <div>
            <div class="wallet-brand">${esc(r.name)}</div>
            <div class="wallet-sub">${esc(p.program_name)} • ${p.stamps_required} Stamps = ${esc(p.reward_item_name)}</div>
          </div>
          <span class="wallet-code">NO APP NEEDED</span>
        </div>
        <div class="stamps-grid">
          ${Array.from({ length: p.stamps_required || 6 }).map((_, i) => `
            <div class="stamp-slot ${invitedBy && i === 0 ? "earned" : ""}">
              <div class="stamp-icon">${invitedBy && i === 0 ? "🍚" : "🍽️"}</div>
              <div class="stamp-lbl">${invitedBy && i === 0 ? "BONUS" : `#${i + 1}`}</div>
            </div>
          `).join("")}
        </div>
        <div class="reward-banner">
          ${invitedBy ? `🎁 Invited by ${esc(invitedBy)}! Join now &amp; BOTH get +1 FREE Stamp!` : `Every visit adds a stamp. ${p.stamps_required} stamps = ${esc(p.reward_item_name)}!`}
        </div>
      </div>

      <div class="panel">
        <h3>📱 Get Your Loyalty Wallet Card</h3>
        <p>Enter your name &amp; mobile number to activate your pass — save to <strong>Apple Wallet</strong>, <strong>Google Wallet</strong>, or <strong>Samsung Wallet</strong> (zero SMS spam).</p>
        <form id="joinForm">
          <input type="text" id="joinName" class="inp" required placeholder="Your Full Name *">
          <input type="tel" id="joinPhone" class="inp" required placeholder="10-Digit Mobile Number *">
          <input type="email" id="joinEmail" class="inp" placeholder="Email (Optional)">
          <button type="submit" id="joinBtn" class="cta-btn">🎁 Activate Loyalty Card</button>
        </form>
        <div id="joinMsg" style="font-size:13px;margin-top:8px;"></div>
      </div>
    `;

    document.getElementById("joinForm").onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById("joinBtn");
      const msg = document.getElementById("joinMsg");
      btn.disabled = true;
      btn.textContent = "Creating your pass...";
      try {
        const res = await fetch("/api/pos?action=public-loyalty-join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurant_id: r.id,
            name: document.getElementById("joinName").value.trim(),
            phone: document.getElementById("joinPhone").value.trim(),
            email: document.getElementById("joinEmail").value.trim() || null,
            referral_code: code || null
          })
        });
        const d = await res.json();
        if (!res.ok || !d.success) throw new Error(d.error || "Failed");
        cardCode = d.card_code;
        cardToken = d.card_token;
        localStorage.setItem("ipos_my_loyalty_card", JSON.stringify({ c: cardCode, t: cardToken }));
        const nextUrl = `${window.location.pathname}?c=${encodeURIComponent(cardCode)}&t=${encodeURIComponent(cardToken)}`;
        history.replaceState(null, "", nextUrl);
        loadCard();
      } catch (err) {
        msg.style.color = "#ef4444";
        msg.textContent = err.message;
        btn.disabled = false;
        btn.textContent = "🎁 Activate Loyalty Card";
      }
    };
  }

  function renderWalletCard(root, data) {
    const { restaurant: r, program: p, card: c, transactions: txs, wallet_capabilities: caps } = data;
    const reqStamps = Number(p.stamps_required || 6);
    const remaining = Math.max(0, reqStamps - Number(c.stamps_count || 0));
    const shareUrl = `${window.location.origin}/card.html?r=${r.id}&ref=${encodeURIComponent(c.referral_code)}`;
    const cardUrl = `${window.location.origin}/card.html?c=${encodeURIComponent(c.card_code)}&t=${encodeURIComponent(c.card_token)}`;

    root.innerHTML = `
      ${c.overdue_message ? `<div class="alert-overdue">🔔 ${esc(c.overdue_message)}</div>` : ""}

      <div class="wallet-pass">
        <div class="wallet-top">
          <div>
            <div class="wallet-brand">${esc(r.name)}</div>
            <div class="wallet-sub">${esc(p.program_name)} • Guest: <strong>${esc(c.customer_name)}</strong></div>
          </div>
          <span class="wallet-code">${esc(c.card_code)}</span>
        </div>

        <div class="stamps-grid">
          ${Array.from({ length: reqStamps }).map((_, idx) => {
            const isEarned = idx < c.stamps_count;
            return `
              <div class="stamp-slot ${isEarned ? "earned" : ""}">
                <div class="stamp-icon">${isEarned ? "🍚" : "○"}</div>
                <div class="stamp-lbl">${isEarned ? "STAMPED" : `Visit ${idx + 1}`}</div>
              </div>
            `;
          }).join("")}
        </div>

        <div class="reward-banner">
          ${c.rewards_available > 0
            ? `🎉 YOU UNLOCKED ${c.rewards_available}× ${esc(p.reward_item_name).toUpperCase()}! Show card at billing.`
            : `🔥 ${c.stamps_count}/${reqStamps} Stamps — Only ${remaining} more visit${remaining === 1 ? "" : "s"} for a ${esc(p.reward_item_name)}!`}
          ${p.reward_description ? `<div style="font-size:11.5px;font-weight:500;opacity:0.9;margin-top:4px;">${esc(p.reward_description)}</div>` : ""}
        </div>
      </div>

      <div class="panel">
        <h3>📲 Save to Apple, Google or Samsung Wallet</h3>
        <p>Keep this card in your phone wallet so visit reminders and nearby restaurant alerts appear right on your lock screen — zero app or SMS needed.</p>
        <div class="wallet-btns">
          <button type="button" id="appleWalletBtn" class="w-btn apple">🍎 Apple Wallet</button>
          ${caps?.google_wallet_save_url
            ? `<a href="${esc(caps.google_wallet_save_url)}" target="_blank" id="googleWalletLink" class="w-btn google">🤖 Google Wallet</a>`
            : `<button type="button" id="googleWalletBtn" class="w-btn google">🤖 Google Wallet</button>`}
          ${caps?.samsung_wallet_save_url
            ? `<a href="${esc(caps.samsung_wallet_save_url)}" target="_blank" id="samsungWalletLink" class="w-btn samsung">🌌 Samsung Wallet</a>`
            : `<button type="button" id="samsungWalletBtn" class="w-btn samsung">🌌 Samsung Wallet</button>`}
        </div>
        <button type="button" id="enableLockAlertsBtn" class="cta-btn sec">
          ${c.push_enabled ? "🔔 Lock-Screen & Pass-By Alerts Active (Test Check)" : "🔔 Enable Lock-Screen Visit & Nearby Alerts"}
        </button>
        <div id="walletFeedback" style="font-size:12.5px;color:var(--text3);margin-top:8px;line-height:1.45;"></div>
      </div>

      <div class="panel">
        <h3>⭐ Review on Google &amp; 🤝 Invite Friends (+1 Free Stamp Each!)</h3>
        <p>Rate us on Google for <strong>+1 free stamp</strong>, or share your invite link — when a friend joins, <strong>you BOTH get +1 free stamp</strong>!</p>
        <div style="display:grid;gap:8px;margin-top:10px;">
          ${c.review_submitted
            ? `<button type="button" disabled class="cta-btn sec" style="opacity:0.6;">✅ Google Review Bonus Claimed (+1 Stamp)</button>`
            : `<a href="${esc(p.google_review_url || "#")}" target="_blank" id="openReviewLink" class="cta-btn" style="text-align:center;text-decoration:none;">⭐ 1. Post a Google Review</a>
               <button type="button" id="claimReviewBtn" class="cta-btn sec">✅ 2. Claim +1 Free Review Stamp</button>`}
          <button type="button" id="shareInviteBtn" class="cta-btn">🤝 Invite a Friend (Both Get +1 Free Stamp!)</button>
        </div>
        <div id="inviteCopyMsg" style="font-size:12px;color:var(--success);margin-top:6px;"></div>
      </div>

      <div class="panel">
        <h3>📜 Stamp &amp; Reward History</h3>
        <div style="margin-top:6px;">
          ${txs.map((t) => `
            <div class="tx-row">
              <div>
                <strong>${esc(t.notes || t.tx_type)}</strong>
                <div style="font-size:11px;color:var(--text3);">${new Date(t.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</div>
              </div>
              <strong style="color:${t.rewards_delta > 0 || t.stamps_delta > 0 ? "var(--success)" : "var(--gold)"};">
                ${t.stamps_delta ? `+${t.stamps_delta} Stamp` : ""}${t.rewards_delta > 0 ? ` 🎁+${t.rewards_delta}` : t.rewards_delta < 0 ? " 🎉 Redeemed" : ""}
              </strong>
            </div>
          `).join("") || `<p>No stamps recorded yet.</p>`}
        </div>
      </div>
    `;

    // Check pass-by reminder locally if alerts active
    if (c.overdue_message && c.push_enabled) {
      showLocalNotification(`${r.name}: Come Back for Biryani!`, c.overdue_message, cardUrl);
    }

    async function savePlatformPref(platform, sub = null) {
      await fetch("/api/pos?action=public-loyalty-save-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ card_code: c.card_code, card_token: c.card_token, wallet_platform: platform, subscription: sub })
      }).catch(() => {});
    }

    document.getElementById("appleWalletBtn")?.addEventListener("click", async () => {
      await savePlatformPref("apple_wallet");
      const fb = document.getElementById("walletFeedback");
      const specUrl = caps?.apple_pass_spec_url ? `${caps.apple_pass_spec_url}&download=1` : null;
      if (caps?.apple_pkpass_ready) {
        fb.innerHTML = `✅ Apple Wallet Pass ready! ${specUrl ? `<a href="${esc(specUrl)}" style="color:var(--gold);font-weight:700;">Download Pass Descriptor</a> · ` : ""}Tap Share → Add to Home Screen or Apple Wallet.`;
      } else {
        fb.innerHTML = `🍎 <strong>iPhone Apple Wallet / Home Screen Pass:</strong> Tap Safari <strong>Share (⬆️)</strong> → <strong>Add to Home Screen</strong> to pin your pass &amp; alerts.${specUrl ? ` (<a href="${esc(specUrl)}" target="_blank" style="color:var(--gold);font-weight:700;">View pass.json</a>)` : ""}`;
      }
    });

    document.getElementById("googleWalletBtn")?.addEventListener("click", async () => {
      await savePlatformPref("google_wallet");
      const fb = document.getElementById("walletFeedback");
      fb.innerHTML = "🤖 <strong>Google Wallet / Android Pass:</strong> Tap browser menu (⋮) → <strong>Add to Home screen / Install Pass</strong> and enable <strong>Lock-Screen Alerts</strong> below!";
    });

    document.getElementById("samsungWalletBtn")?.addEventListener("click", async () => {
      await savePlatformPref("samsung_wallet");
      const fb = document.getElementById("walletFeedback");
      fb.innerHTML = "🌌 <strong>Samsung Wallet / Galaxy Pass:</strong> Save this Loyalty Pass link in <strong>Samsung Wallet → Memberships / Quick Access</strong> or tap browser menu → <strong>Add page to Home screen</strong>, and tap <strong>Enable Lock-Screen Alerts</strong> below!";
    });

    document.getElementById("enableLockAlertsBtn")?.addEventListener("click", async () => {
      const fb = document.getElementById("walletFeedback");
      try {
        await navigator.serviceWorker?.register("/sw.js").catch(() => {});
        const perm = "Notification" in window ? await Notification.requestPermission() : "denied";
        await savePlatformPref("pwa_alerts", { permission: perm, enabled_at: new Date().toISOString() });

        if (navigator.geolocation && p.latitude && p.longitude) {
          navigator.geolocation.getCurrentPosition(async (pos) => {
            const dist = Math.round(haversineMeters(pos.coords.latitude, pos.coords.longitude, Number(p.latitude), Number(p.longitude)));
            const radius = Number(p.radius_meters || 250);
            if (dist <= radius) {
              await showLocalNotification(`📍 Passing by ${r.name}!`, `You are ${dist}m away — ${c.stamps_count}/${reqStamps} stamps toward your ${p.reward_item_name}!`, cardUrl);
              fb.textContent = `📍 You're only ${dist}m away from ${r.name}! Sent lock-screen pass reminder.`;
            } else {
              fb.textContent = `🔔 Lock-screen & pass-by reminders enabled! You'll get reminded if overdue 21+ days or passing within ${radius}m.`;
            }
          }, () => {
            fb.textContent = "🔔 Visit reminders enabled on your loyalty pass!";
          });
        } else {
          fb.textContent = "🔔 Visit reminders enabled on your loyalty pass!";
        }
      } catch (_) {
        fb.textContent = "Alerts preference saved to card.";
      }
    });

    document.getElementById("claimReviewBtn")?.addEventListener("click", async () => {
      const btn = document.getElementById("claimReviewBtn");
      btn.disabled = true;
      const rRes = await fetch("/api/pos?action=public-loyalty-claim-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ card_code: c.card_code, card_token: c.card_token })
      });
      const rd = await rRes.json();
      if (!rRes.ok || !rd.success) {
        alert(rd.error || "Unable to claim");
        btn.disabled = false;
        return;
      }
      loadCard();
    });

    document.getElementById("shareInviteBtn")?.addEventListener("click", async () => {
      const msgEl = document.getElementById("inviteCopyMsg");
      if (navigator.share) {
        try {
          await navigator.share({
            title: `${r.name} — Free Biryani Stamp Invite!`,
            text: `Join ${r.name}'s Royal Biryani Club via my invite and we BOTH get +1 FREE stamp toward a Free Biryani!`,
            url: shareUrl
          });
          msgEl.textContent = "Invite shared!";
          return;
        } catch (_) {}
      }
      await navigator.clipboard?.writeText(shareUrl);
      msgEl.innerHTML = `✅ Invite link copied! Share this link: <code>${esc(shareUrl)}</code>`;
    });
  }

  loadCard();
})();
