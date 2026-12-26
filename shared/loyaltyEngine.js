const crypto = require("node:crypto");
const { toSafeInt, toSafeNum, generateRandomToken } = require("./sqlSafety");

let loyaltySchemaEnsured = false;

function buildDefaultProgramConfig(restaurant = {}) {
  const restName = restaurant?.name || "Sree Akshaya Inn Family Restaurant";
  const city = restaurant?.city || "Ramachandrapuram";
  return {
    program_name: "Royal Biryani Club",
    card_title: `${restName} Loyalty Pass`,
    stamps_required: 6,
    reward_type: "free_item",
    reward_item_name: "Free Signature Biryani",
    reward_value: 0,
    reward_menu_item_id: null,
    reward_description: "Complimentary signature dish upon completing all stamps",
    review_bonus_stamps: 1,
    referral_bonus_stamps: 1,
    min_bill_amount: 0,
    visit_cadence_days: 14,
    lapse_reminder_days: 21,
    google_review_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${restName} ${city}`)}`,
    latitude: 16.8364,
    longitude: 82.0258,
    radius_meters: 250,
    card_theme_color: "#991b1b",
    card_accent_color: "#f59e0b"
  };
}

function makeShortCode(prefix) {
  return `${prefix}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

async function ensureCustomerAndLoyaltySchema(sql) {
  if (!sql || loyaltySchemaEnsured) return;

  await sql`
    ALTER TABLE customers
      ADD COLUMN IF NOT EXISTS birthday DATE,
      ADD COLUMN IF NOT EXISTS anniversary DATE,
      ADD COLUMN IF NOT EXISTS address TEXT,
      ADD COLUMN IF NOT EXISTS gstin VARCHAR(25),
      ADD COLUMN IF NOT EXISTS tags VARCHAR(180),
      ADD COLUMN IF NOT EXISTS referral_code VARCHAR(32)
  `.catch(() => {});

  await sql`
    CREATE TABLE IF NOT EXISTS loyalty_programs (
      id SERIAL PRIMARY KEY,
      restaurant_id INT UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
      program_name VARCHAR(150) DEFAULT 'Royal Biryani Club',
      card_title VARCHAR(180),
      stamps_required INT DEFAULT 6,
      reward_type VARCHAR(30) DEFAULT 'free_item',
      reward_item_name VARCHAR(180) DEFAULT 'Free Signature Biryani',
      reward_value NUMERIC(12,2) DEFAULT 0,
      reward_menu_item_id INT,
      reward_description TEXT,
      review_bonus_stamps INT DEFAULT 1,
      referral_bonus_stamps INT DEFAULT 1,
      min_bill_amount NUMERIC(12,2) DEFAULT 0,
      visit_cadence_days INT DEFAULT 14,
      lapse_reminder_days INT DEFAULT 21,
      google_review_url TEXT,
      latitude NUMERIC(10,6) DEFAULT 16.8364,
      longitude NUMERIC(10,6) DEFAULT 82.0258,
      radius_meters INT DEFAULT 250,
      card_theme_color VARCHAR(20) DEFAULT '#991b1b',
      card_accent_color VARCHAR(20) DEFAULT '#f59e0b',
      is_active BOOLEAN DEFAULT true,
      updated_at TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await sql`
    ALTER TABLE loyalty_programs
      ADD COLUMN IF NOT EXISTS reward_type VARCHAR(30) DEFAULT 'free_item',
      ADD COLUMN IF NOT EXISTS reward_value NUMERIC(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS reward_menu_item_id INT,
      ADD COLUMN IF NOT EXISTS reward_description TEXT,
      ADD COLUMN IF NOT EXISTS review_bonus_stamps INT DEFAULT 1,
      ADD COLUMN IF NOT EXISTS referral_bonus_stamps INT DEFAULT 1
  `.catch(() => {});

  await sql`
    CREATE TABLE IF NOT EXISTS loyalty_cards (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      customer_id INT REFERENCES customers(id) ON DELETE CASCADE,
      card_code VARCHAR(36) UNIQUE NOT NULL,
      card_token VARCHAR(80) UNIQUE NOT NULL,
      stamps_count INT DEFAULT 0,
      lifetime_stamps INT DEFAULT 0,
      rewards_available INT DEFAULT 0,
      rewards_redeemed INT DEFAULT 0,
      referral_code VARCHAR(36) UNIQUE NOT NULL,
      referred_by_card_id INT REFERENCES loyalty_cards(id) ON DELETE SET NULL,
      review_submitted BOOLEAN DEFAULT false,
      review_rewarded_at TIMESTAMP,
      wallet_platform VARCHAR(30) DEFAULT 'pwa',
      push_subscription_json TEXT,
      last_visit_at TIMESTAMP DEFAULT NOW(),
      last_reminded_at TIMESTAMP,
      reminder_count INT DEFAULT 0,
      status VARCHAR(30) DEFAULT 'active',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      card_id INT REFERENCES loyalty_cards(id) ON DELETE CASCADE,
      customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
      order_id INT,
      bill_id INT,
      tx_type VARCHAR(40) NOT NULL,
      stamps_delta INT DEFAULT 0,
      rewards_delta INT DEFAULT 0,
      notes TEXT,
      created_by INT,
      created_by_name VARCHAR(120),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_cards_rest_cust ON loyalty_cards(restaurant_id, customer_id)`.catch(() => {});
  await sql`CREATE INDEX IF NOT EXISTS idx_loyalty_tx_card ON loyalty_transactions(card_id, created_at DESC)`.catch(() => {});

  loyaltySchemaEnsured = true;
}

async function getOrCreateLoyaltyProgram(sql, restaurantId) {
  await ensureCustomerAndLoyaltySchema(sql);
  const restId = toSafeInt(restaurantId, 1);
  const existing = await sql`SELECT * FROM loyalty_programs WHERE restaurant_id = ${restId} LIMIT 1`;
  if (existing.length) return existing[0];

  const rRows = await sql`SELECT id, name, city FROM restaurants WHERE id = ${restId} LIMIT 1`;
  const defaults = buildDefaultProgramConfig(rRows[0] || {});
  const inserted = await sql`
    INSERT INTO loyalty_programs (
      restaurant_id, program_name, card_title, stamps_required, reward_item_name,
      min_bill_amount, visit_cadence_days, lapse_reminder_days, google_review_url,
      latitude, longitude, radius_meters, card_theme_color, card_accent_color, is_active
    ) VALUES (
      ${restId}, ${defaults.program_name}, ${defaults.card_title}, ${defaults.stamps_required}, ${defaults.reward_item_name},
      ${defaults.min_bill_amount}, ${defaults.visit_cadence_days}, ${defaults.lapse_reminder_days}, ${defaults.google_review_url},
      ${defaults.latitude}, ${defaults.longitude}, ${defaults.radius_meters}, ${defaults.card_theme_color}, ${defaults.card_accent_color}, true
    )
    ON CONFLICT (restaurant_id) DO UPDATE SET updated_at = NOW()
    RETURNING *
  `;
  return inserted[0];
}

async function upsertCustomerProfile(sql, restaurantId, data = {}) {
  await ensureCustomerAndLoyaltySchema(sql);
  const restId = toSafeInt(restaurantId, 1);
  const cleanPhone = String(data.phone || "").trim();
  const cleanName = String(data.name || "Guest").trim() || "Guest";
  const cleanEmail = data.email ? String(data.email).trim() : null;
  const cleanNotes = data.notes ? String(data.notes).trim() : null;
  const cleanAddress = data.address ? String(data.address).trim() : null;
  const cleanGstin = data.gstin ? String(data.gstin).trim() : null;
  const cleanTags = data.tags ? String(data.tags).trim() : null;
  const cleanBirthday = data.birthday && /^\d{4}-\d{2}-\d{2}$/.test(String(data.birthday).trim()) ? String(data.birthday).trim() : null;
  const cleanAnniv = data.anniversary && /^\d{4}-\d{2}-\d{2}$/.test(String(data.anniversary).trim()) ? String(data.anniversary).trim() : null;

  if (!cleanPhone) {
    throw new Error("Customer phone number is required");
  }

  let existing = [];
  if (toSafeInt(data.id)) {
    existing = await sql`
      SELECT * FROM customers WHERE id = ${toSafeInt(data.id)} AND restaurant_id = ${restId} LIMIT 1
    `;
  }
  if (!existing.length) {
    existing = await sql`
      SELECT * FROM customers WHERE restaurant_id = ${restId} AND phone = ${cleanPhone} LIMIT 1
    `;
  }

  const visitInc = toSafeInt(data.visitIncrement, 0);
  const spentInc = Math.max(0, toSafeNum(data.spentIncrement, 0));

  if (existing.length) {
    const cur = existing[0];
    const rows = await sql`
      UPDATE customers
      SET name = ${cleanName},
          phone = ${cleanPhone},
          email = COALESCE(${cleanEmail}, email),
          birthday = COALESCE(${cleanBirthday}::date, birthday),
          anniversary = COALESCE(${cleanAnniv}::date, anniversary),
          address = COALESCE(${cleanAddress}, address),
          gstin = COALESCE(${cleanGstin}, gstin),
          tags = COALESCE(${cleanTags}, tags),
          notes = COALESCE(${cleanNotes}, notes),
          visits_count = COALESCE(visits_count, 0) + ${visitInc},
          total_spent = COALESCE(total_spent, 0) + ${spentInc},
          last_visit_at = CASE WHEN ${visitInc > 0} THEN NOW() ELSE last_visit_at END
      WHERE id = ${cur.id}
      RETURNING *
    `;
    return rows[0];
  }

  const refCode = makeShortCode("REF");
  const rows = await sql`
    INSERT INTO customers (
      restaurant_id, name, phone, email, birthday, anniversary,
      address, gstin, tags, notes, referral_code,
      visits_count, total_spent, last_visit_at
    ) VALUES (
      ${restId}, ${cleanName}, ${cleanPhone}, ${cleanEmail}, ${cleanBirthday}::date, ${cleanAnniv}::date,
      ${cleanAddress}, ${cleanGstin}, ${cleanTags}, ${cleanNotes}, ${refCode},
      ${visitInc}, ${spentInc}, ${visitInc > 0 ? new Date().toISOString() : null}
    )
    RETURNING *
  `;
  return rows[0];
}

async function getOrCreateLoyaltyCard(sql, restaurantId, customerId) {
  await ensureCustomerAndLoyaltySchema(sql);
  const restId = toSafeInt(restaurantId, 1);
  const custId = toSafeInt(customerId);
  if (!custId) throw new Error("Customer ID required for loyalty card");

  const existing = await sql`
    SELECT * FROM loyalty_cards WHERE restaurant_id = ${restId} AND customer_id = ${custId} LIMIT 1
  `;
  if (existing.length) return { card: existing[0], created: false };

  const cardCode = makeShortCode("LC");
  const refCode = makeShortCode("BIR");
  const cardToken = generateRandomToken(16);

  const inserted = await sql`
    INSERT INTO loyalty_cards (
      restaurant_id, customer_id, card_code, card_token,
      stamps_count, lifetime_stamps, rewards_available, rewards_redeemed,
      referral_code, last_visit_at
    ) VALUES (
      ${restId}, ${custId}, ${cardCode}, ${cardToken},
      0, 0, 0, 0,
      ${refCode}, NOW()
    )
    RETURNING *
  `;
  return { card: inserted[0], created: true };
}

async function applyStampsToCard(sql, {
  restaurantId,
  cardId,
  stampsDelta = 1,
  txType = "visit_stamp",
  notes = "",
  orderId = null,
  billId = null,
  actorId = null,
  actorName = null,
  touchVisit = false
}) {
  const program = await getOrCreateLoyaltyProgram(sql, restaurantId);
  const reqStamps = Math.max(1, toSafeInt(program.stamps_required, 6));

  const cardRows = await sql`SELECT * FROM loyalty_cards WHERE id = ${cardId} LIMIT 1`;
  if (!cardRows.length) throw new Error("Loyalty card not found");
  const card = cardRows[0];

  const added = Math.max(0, toSafeInt(stampsDelta, 0));
  const rawStamps = Number(card.stamps_count || 0) + added;
  const newlyEarnedRewards = Math.floor(rawStamps / reqStamps);
  const nextStamps = rawStamps % reqStamps;
  const nextRewardsAvail = Number(card.rewards_available || 0) + newlyEarnedRewards;
  const nextLifetime = Number(card.lifetime_stamps || 0) + added;

  const updated = await sql`
    UPDATE loyalty_cards
    SET stamps_count = ${nextStamps},
        lifetime_stamps = ${nextLifetime},
        rewards_available = ${nextRewardsAvail},
        last_visit_at = CASE WHEN ${Boolean(touchVisit)} THEN NOW() ELSE last_visit_at END
    WHERE id = ${card.id}
    RETURNING *
  `;

  await sql`
    INSERT INTO loyalty_transactions (
      restaurant_id, card_id, customer_id, order_id, bill_id, tx_type,
      stamps_delta, rewards_delta, notes, created_by, created_by_name
    ) VALUES (
      ${restaurantId}, ${card.id}, ${card.customer_id}, ${toSafeInt(orderId)}, ${toSafeInt(billId)},
      ${txType}, ${added}, ${newlyEarnedRewards},
      ${notes || (newlyEarnedRewards > 0 ? `Unlocked ${newlyEarnedRewards}x ${program.reward_item_name}!` : `Added ${added} stamp(s)`)},
      ${toSafeInt(actorId)}, ${actorName || null}
    )
  `;

  return { card: updated[0], program, newlyEarnedRewards };
}

async function redeemCardReward(sql, {
  restaurantId,
  cardId,
  orderId = null,
  billId = null,
  actorId = null,
  actorName = null,
  notes = ""
}) {
  const program = await getOrCreateLoyaltyProgram(sql, restaurantId);
  const rows = await sql`SELECT * FROM loyalty_cards WHERE id = ${cardId} AND restaurant_id = ${restaurantId} LIMIT 1`;
  if (!rows.length) throw new Error("Loyalty card not found");
  const card = rows[0];
  if (Number(card.rewards_available || 0) < 1) {
    throw new Error(`No ${program.reward_item_name || "Free Reward"} available to redeem yet (${card.stamps_count}/${program.stamps_required} stamps).`);
  }

  const updated = await sql`
    UPDATE loyalty_cards
    SET rewards_available = rewards_available - 1,
        rewards_redeemed = COALESCE(rewards_redeemed, 0) + 1
    WHERE id = ${card.id}
    RETURNING *
  `;

  await sql`
    INSERT INTO loyalty_transactions (
      restaurant_id, card_id, customer_id, order_id, bill_id, tx_type,
      stamps_delta, rewards_delta, notes, created_by, created_by_name
    ) VALUES (
      ${restaurantId}, ${card.id}, ${card.customer_id}, ${toSafeInt(orderId)}, ${toSafeInt(billId)},
      'reward_redeemed', 0, -1,
      ${notes || `Redeemed ${program.reward_item_name}`},
      ${toSafeInt(actorId)}, ${actorName || null}
    )
  `;

  return { card: updated[0], program };
}

async function processLoyaltyOnBillSettlement(sql, {
  restaurantId,
  customerId,
  orderId,
  billId,
  billNumber,
  grandTotal,
  redeemReward = false,
  actorId = null,
  actorName = null
}) {
  const program = await getOrCreateLoyaltyProgram(sql, restaurantId);
  if (!program.is_active) return null;

  const { card, created } = await getOrCreateLoyaltyCard(sql, restaurantId, customerId);
  let currentCard = card;
  let rewardRedeemed = false;

  if (redeemReward && Number(currentCard.rewards_available || 0) > 0) {
    const red = await redeemCardReward(sql, {
      restaurantId,
      cardId: currentCard.id,
      orderId,
      billId,
      actorId,
      actorName,
      notes: `Redeemed ${program.reward_item_name} on Bill ${billNumber}`
    });
    currentCard = red.card;
    rewardRedeemed = true;
  }

  let stampEarned = false;
  let newlyUnlocked = 0;
  if (Number(grandTotal || 0) >= Number(program.min_bill_amount || 0)) {
    const stamped = await applyStampsToCard(sql, {
      restaurantId,
      cardId: currentCard.id,
      stampsDelta: 1,
      txType: "visit_stamp",
      notes: `Visit stamp earned on Bill ${billNumber} (₹${Number(grandTotal).toFixed(0)})`,
      orderId,
      billId,
      actorId,
      actorName,
      touchVisit: true
    });
    currentCard = stamped.card;
    newlyUnlocked = stamped.newlyEarnedRewards;
    stampEarned = true;
  }

  return {
    program,
    card: currentCard,
    is_new_card: created,
    stamp_earned: stampEarned,
    reward_redeemed: rewardRedeemed,
    newly_unlocked_rewards: newlyUnlocked
  };
}

module.exports = {
  ensureCustomerAndLoyaltySchema,
  getOrCreateLoyaltyProgram,
  upsertCustomerProfile,
  getOrCreateLoyaltyCard,
  applyStampsToCard,
  redeemCardReward,
  processLoyaltyOnBillSettlement
};
