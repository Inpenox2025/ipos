const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { validateAndNormalizeUpload, parseStoredDataUrlForDownload, applyNoIndexSecurityHeaders } = require("../shared/uploadSecurity");
const { parsePaginationParams, buildPaginationMeta, buildSafeIlikePattern } = require("../shared/pagination");
const { toSafeInt, toSafeNum, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables } = require("../shared/auditTrail");
const { safeEmitNotification } = require("../shared/notificationCenter");
const { syncPdfMenuCatalog } = require("../shared/pdfCatalogSync");
const { DISH_IMAGE_BANK, getDishImagePayload } = require("../shared/seedDishImages");

module.exports = withRequestMonitor("inventory", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  const action = String(req.query.action || req.body?.action || "items-list").toLowerCase();

  // PUBLIC IMAGE STREAMING FROM DB + STUDIO WEBP FALLBACK
  if (action === "dish-image") {
    const size = String(req.query.size || "full").toLowerCase();
    const key = String(req.query.key || "").trim();
    if (key && DISH_IMAGE_BANK[key]) {
      const bankEntry = DISH_IMAGE_BANK[key];
      const rawUrl = size === "thumb" && bankEntry.thumbDataUrl ? bankEntry.thumbDataUrl : bankEntry.fullDataUrl;
      const parsed = parseStoredDataUrlForDownload(rawUrl, "image");
      if (parsed) {
        applyNoIndexSecurityHeaders(res, `dish-${key}`, parsed.mime, false);
        res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=2592000");
        res.setHeader("ETag", `"dish-key-${key}-${size}-${parsed.buffer.length}"`);
        return res.status(200).send(parsed.buffer);
      }
    }

    const id = toSafeInt(req.query.id);
    if (!id) return res.status(400).json({ error: "Invalid dish id" });
    try {
      const sql = getSQL();
      const rows = await sql`
        SELECT mi.name, mi.food_type, mi.image_data, mi.image_thumb, dc.name AS category_name
        FROM menu_items mi
        LEFT JOIN dish_categories dc ON mi.category_id = dc.id
        WHERE mi.id = ${id} AND mi.is_active = true
        LIMIT 1
      `;
      if (!rows.length) return res.status(404).end();
      const row = rows[0];
      let rawUrl = size === "thumb" && row.image_thumb ? row.image_thumb : row.image_data;
      if (!rawUrl) {
        const fallback = getDishImagePayload(row.category_name, row.name, row.food_type);
        rawUrl = size === "thumb" && fallback.thumbDataUrl ? fallback.thumbDataUrl : fallback.fullDataUrl;
      }
      if (!rawUrl) return res.status(404).end();
      const parsed = parseStoredDataUrlForDownload(rawUrl, "image");
      if (!parsed) return res.status(404).end();
      applyNoIndexSecurityHeaders(res, `dish-${id}`, parsed.mime, false);
      res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
      res.setHeader("ETag", `"dish-${id}-${size}-${parsed.buffer.length}"`);
      return res.status(200).send(parsed.buffer);
    } catch (_) {
      return res.status(500).end();
    }
  }

  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
  const sql = getSQL();
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });
  await ensureAuditColumnsForTables(sql, "inventory", MODULE_AUDIT_TABLES.inventory);

  const isSuper = isSuperadminUser(user);
  const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));

  try {
    // 1. CATEGORIES
    if (action === "categories-list") {
      const categories = restId
        ? await sql`
            SELECT dc.*, r.name AS restaurant_name,
                   (SELECT COUNT(*)::int FROM menu_items mi WHERE mi.category_id = dc.id AND mi.is_active = true) AS items_count
            FROM dish_categories dc
            LEFT JOIN restaurants r ON dc.restaurant_id = r.id
            WHERE dc.restaurant_id = ${restId} AND dc.is_active = true
            ORDER BY dc.sort_order ASC, dc.id ASC
          `
        : await sql`
            SELECT dc.*, r.name AS restaurant_name,
                   (SELECT COUNT(*)::int FROM menu_items mi WHERE mi.category_id = dc.id AND mi.is_active = true) AS items_count
            FROM dish_categories dc
            LEFT JOIN restaurants r ON dc.restaurant_id = r.id
            WHERE dc.is_active = true
            ORDER BY dc.restaurant_id ASC, dc.sort_order ASC, dc.id ASC
          `;
      return res.status(200).json({ success: true, categories });
    }

    if (action === "category-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) {
        return res.status(403).json({ error: "Restaurant access denied" });
      }
      if (!b.name || !String(b.name).trim()) {
        return res.status(400).json({ error: "Category name is required" });
      }
      const id = toSafeInt(b.id);
      if (id) {
        const rows = await sql`
          UPDATE dish_categories
          SET name = ${String(b.name).trim()},
              icon = ${b.icon || "🍲"},
              food_type = ${b.food_type || "mixed"},
              description = ${b.description || null},
              sort_order = ${toSafeInt(b.sort_order, 0)},
              modified_by = ${user.id},
              modified_by_name = ${user.username},
              modified_at = NOW()
          WHERE id = ${id} AND restaurant_id = ${targetRest}
          RETURNING *
        `;
        return res.status(200).json({ success: true, category: rows[0], message: "Category updated" });
      }
      const rows = await sql`
        INSERT INTO dish_categories (restaurant_id, name, icon, food_type, description, sort_order, modified_by, modified_by_name, modified_at)
        VALUES (${targetRest}, ${String(b.name).trim()}, ${b.icon || "🍲"}, ${b.food_type || "mixed"}, ${b.description || null}, ${toSafeInt(b.sort_order, 10)}, ${user.id}, ${user.username}, NOW())
        RETURNING *
      `;
      return res.status(200).json({ success: true, category: rows[0], message: "Category created" });
    }

    if (action === "category-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Category ID required" });
      const cat = await sql`SELECT restaurant_id FROM dish_categories WHERE id = ${id} LIMIT 1`;
      if (!cat.length) return res.status(404).json({ error: "Category not found" });
      if (!(await canAccessRestaurant(sql, user, cat[0].restaurant_id))) {
        return res.status(403).json({ error: "Access denied" });
      }
      await sql`UPDATE dish_categories SET is_active = false, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Category removed" });
    }

    // 2. MENU ITEMS / DISHES (WITHOUT BLOB IN LIST PAYLOAD)
    if (action === "items-list") {
      const pg = parsePaginationParams(req, 12, 300);
      const searchPattern = buildSafeIlikePattern(req);
      const categoryId = toSafeInt(req.query.category_id);
      const foodType = String(req.query.food_type || "").trim().toLowerCase();
      const availFilter = String(req.query.available || "").trim().toLowerCase();

      const noRest = !restId;
      const noCat = !categoryId;
      const noFood = !foodType || foodType === "all";
      const onlyAvail = availFilter === "true";
      const onlyUnavail = availFilter === "false";
      const noSearch = !searchPattern;
      const searchPat = searchPattern || "";

      if (!pg.isPaged) {
        const items = await sql`
          SELECT mi.id, mi.restaurant_id, mi.category_id, mi.sku, mi.name, mi.description,
                 mi.food_type, mi.spice_level, mi.price, mi.half_price, mi.gst_rate,
                 mi.prep_time_mins, mi.stock_qty, mi.track_stock, mi.is_available,
                 mi.is_featured, mi.show_on_landing, mi.has_image, mi.image_mime,
                 mi.image_width, mi.image_height, mi.image_bytes, mi.image_original_bytes,
                 mi.sort_order, mi.created_at,
                 dc.name AS category_name, dc.icon AS category_icon, r.name AS restaurant_name
          FROM menu_items mi
          LEFT JOIN dish_categories dc ON mi.category_id = dc.id
          LEFT JOIN restaurants r ON mi.restaurant_id = r.id
          WHERE mi.is_active = true
            AND (${noRest} OR mi.restaurant_id = ${restId})
            AND (${noCat} OR mi.category_id = ${categoryId})
            AND (${noFood} OR LOWER(mi.food_type) = ${foodType})
            AND (${!onlyAvail} OR mi.is_available = true)
            AND (${!onlyUnavail} OR mi.is_available = false)
            AND (${noSearch} OR mi.name ILIKE ${searchPat} OR mi.sku ILIKE ${searchPat} OR dc.name ILIKE ${searchPat})
          ORDER BY dc.sort_order ASC NULLS LAST, mi.sort_order ASC, mi.id ASC
        `;
        const mapped = items.map((it) => ({
          ...it,
          image_url: `/api/inventory?action=dish-image&id=${it.id}&size=thumb`,
          full_image_url: `/api/inventory?action=dish-image&id=${it.id}&size=full`
        }));
        return res.status(200).json({ success: true, items: mapped });
      }

      const [cntRows, items] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS cnt
          FROM menu_items mi
          LEFT JOIN dish_categories dc ON mi.category_id = dc.id
          WHERE mi.is_active = true
            AND (${noRest} OR mi.restaurant_id = ${restId})
            AND (${noCat} OR mi.category_id = ${categoryId})
            AND (${noFood} OR LOWER(mi.food_type) = ${foodType})
            AND (${!onlyAvail} OR mi.is_available = true)
            AND (${!onlyUnavail} OR mi.is_available = false)
            AND (${noSearch} OR mi.name ILIKE ${searchPat} OR mi.sku ILIKE ${searchPat} OR dc.name ILIKE ${searchPat})
        `,
        sql`
          SELECT mi.id, mi.restaurant_id, mi.category_id, mi.sku, mi.name, mi.description,
                 mi.food_type, mi.spice_level, mi.price, mi.half_price, mi.gst_rate,
                 mi.prep_time_mins, mi.stock_qty, mi.track_stock, mi.is_available,
                 mi.is_featured, mi.show_on_landing, mi.has_image, mi.image_mime,
                 mi.image_width, mi.image_height, mi.image_bytes, mi.image_original_bytes,
                 mi.sort_order, mi.created_at,
                 dc.name AS category_name, dc.icon AS category_icon, r.name AS restaurant_name
          FROM menu_items mi
          LEFT JOIN dish_categories dc ON mi.category_id = dc.id
          LEFT JOIN restaurants r ON mi.restaurant_id = r.id
          WHERE mi.is_active = true
            AND (${noRest} OR mi.restaurant_id = ${restId})
            AND (${noCat} OR mi.category_id = ${categoryId})
            AND (${noFood} OR LOWER(mi.food_type) = ${foodType})
            AND (${!onlyAvail} OR mi.is_available = true)
            AND (${!onlyUnavail} OR mi.is_available = false)
            AND (${noSearch} OR mi.name ILIKE ${searchPat} OR mi.sku ILIKE ${searchPat} OR dc.name ILIKE ${searchPat})
          ORDER BY dc.sort_order ASC NULLS LAST, mi.sort_order ASC, mi.id ASC
          LIMIT ${pg.limit} OFFSET ${pg.offset}
        `
      ]);

      const mapped = items.map((it) => ({
        ...it,
        image_url: `/api/inventory?action=dish-image&id=${it.id}&size=thumb`,
        full_image_url: `/api/inventory?action=dish-image&id=${it.id}&size=full`
      }));
      return res.status(200).json({
        success: true,
        items: mapped,
        pagination: buildPaginationMeta(cntRows[0]?.cnt || 0, pg.page, pg.limit)
      });
    }

    if (action === "item-get") {
      const id = toSafeInt(req.query.id);
      if (!id) return res.status(400).json({ error: "Item ID required" });
      const rows = await sql`
        SELECT id, restaurant_id, category_id, sku, name, description, food_type, spice_level,
               price, half_price, gst_rate, prep_time_mins, stock_qty, track_stock,
               is_available, is_featured, show_on_landing, has_image, image_data, image_mime,
               image_width, image_height, image_bytes, image_original_bytes, sort_order
        FROM menu_items WHERE id = ${id} AND is_active = true LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "Dish not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) {
        return res.status(403).json({ error: "Access denied" });
      }
      return res.status(200).json({ success: true, item: rows[0] });
    }

    if (action === "item-save") {
      const b = req.body || {};
      const editId = toSafeInt(b.id);
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) {
        return res.status(403).json({ error: "Access denied" });
      }
      if (!b.name || !String(b.name).trim()) {
        return res.status(400).json({ error: "Dish name is required" });
      }

      let imgData = undefined;
      let imgThumb = undefined;
      let imgMime = undefined;
      let imgW = undefined;
      let imgH = undefined;
      let imgBytes = undefined;
      let imgOrigBytes = undefined;

      if (b.remove_image === true) {
        imgData = null;
        imgThumb = null;
        imgMime = null;
        imgW = null;
        imgH = null;
        imgBytes = null;
        imgOrigBytes = null;
      } else if (b.image_data && String(b.image_data).trim() !== "") {
        const chk = validateAndNormalizeUpload(b.image_data, { mode: "image", allowEmpty: false, label: "Dish Image" });
        if (!chk.ok) return res.status(400).json({ error: chk.error });
        imgData = chk.value;
        imgMime = chk.mime;
        imgW = chk.width;
        imgH = chk.height;
        imgBytes = chk.bytes;
        imgOrigBytes = toSafeInt(b.image_original_bytes, chk.bytes);

        if (b.image_thumb && String(b.image_thumb).trim() !== "") {
          const thumbChk = validateAndNormalizeUpload(b.image_thumb, { mode: "image", allowEmpty: true, label: "Dish Thumbnail" });
          if (thumbChk.ok) imgThumb = thumbChk.value;
        } else {
          imgThumb = chk.value;
        }
      }

      const categoryId = toSafeInt(b.category_id);
      const price = Math.max(0, toSafeNum(b.price, 0));
      const halfPrice = b.half_price !== undefined && b.half_price !== "" && b.half_price !== null ? Math.max(0, toSafeNum(b.half_price, 0)) : null;
      const gstRate = Math.max(0, Math.min(28, toSafeNum(b.gst_rate, 5)));
      const prepMins = Math.max(1, toSafeInt(b.prep_time_mins, 15));
      const stockQty = Math.max(0, toSafeInt(b.stock_qty, 100));
      const foodType = ["veg", "non_veg", "egg"].includes(String(b.food_type || "").toLowerCase())
        ? String(b.food_type).toLowerCase()
        : "veg";
      const spiceLevel = ["mild", "medium", "spicy"].includes(String(b.spice_level || "").toLowerCase())
        ? String(b.spice_level).toLowerCase()
        : "medium";

      if (editId) {
        const existing = await sql`SELECT restaurant_id FROM menu_items WHERE id = ${editId} LIMIT 1`;
        if (!existing.length) return res.status(404).json({ error: "Dish not found" });
        if (!(await canAccessRestaurant(sql, user, existing[0].restaurant_id))) {
          return res.status(403).json({ error: "Access denied" });
        }

        const rows = await sql`
          UPDATE menu_items
          SET category_id = ${categoryId},
              sku = COALESCE(${b.sku || null}, sku),
              name = ${String(b.name).trim()},
              description = ${b.description || null},
              food_type = ${foodType},
              spice_level = ${spiceLevel},
              price = ${price},
              half_price = ${halfPrice},
              gst_rate = ${gstRate},
              prep_time_mins = ${prepMins},
              stock_qty = ${stockQty},
              track_stock = ${Boolean(b.track_stock)},
              is_available = ${b.is_available !== false},
              is_featured = ${Boolean(b.is_featured)},
              show_on_landing = ${b.show_on_landing !== false},
              has_image = CASE WHEN ${imgData !== undefined} THEN ${Boolean(imgData)} ELSE has_image END,
              image_data = CASE WHEN ${imgData !== undefined} THEN ${imgData || null} ELSE image_data END,
              image_thumb = CASE WHEN ${imgData !== undefined} THEN ${imgThumb || null} ELSE image_thumb END,
              image_mime = CASE WHEN ${imgData !== undefined} THEN ${imgMime || null} ELSE image_mime END,
              image_width = CASE WHEN ${imgData !== undefined} THEN ${imgW || null} ELSE image_width END,
              image_height = CASE WHEN ${imgData !== undefined} THEN ${imgH || null} ELSE image_height END,
              image_bytes = CASE WHEN ${imgData !== undefined} THEN ${imgBytes || null} ELSE image_bytes END,
              image_original_bytes = CASE WHEN ${imgData !== undefined} THEN ${imgOrigBytes || null} ELSE image_original_bytes END,
              modified_by = ${user.id},
              modified_by_name = ${user.username},
              modified_at = NOW()
          WHERE id = ${editId}
          RETURNING id, restaurant_id, category_id, sku, name, price, has_image, image_bytes, image_original_bytes
        `;
        return res.status(200).json({ success: true, message: "Dish updated successfully", item: rows[0] });
      }

      const sku = b.sku ? String(b.sku).trim() : `DISH-${Date.now().toString().slice(-6)}`;
      const rows = await sql`
        INSERT INTO menu_items (
          restaurant_id, category_id, sku, name, description, food_type, spice_level,
          price, half_price, gst_rate, prep_time_mins, stock_qty, track_stock,
          is_available, is_featured, show_on_landing,
          has_image, image_data, image_thumb, image_mime, image_width, image_height, image_bytes, image_original_bytes,
          modified_by, modified_by_name, modified_at
        ) VALUES (
          ${targetRest}, ${categoryId}, ${sku}, ${String(b.name).trim()}, ${b.description || null},
          ${foodType}, ${spiceLevel}, ${price}, ${halfPrice}, ${gstRate}, ${prepMins}, ${stockQty}, ${Boolean(b.track_stock)},
          ${b.is_available !== false}, ${Boolean(b.is_featured)}, ${b.show_on_landing !== false},
          ${Boolean(imgData)}, ${imgData || null}, ${imgThumb || null}, ${imgMime || null},
          ${imgW || null}, ${imgH || null}, ${imgBytes || null}, ${imgOrigBytes || null},
          ${user.id}, ${user.username}, NOW()
        )
        RETURNING id, restaurant_id, category_id, sku, name, price, has_image, image_bytes, image_original_bytes
      `;
      return res.status(200).json({ success: true, message: "Dish added to menu & showcase", item: rows[0] });
    }

    if (action === "item-toggle-availability") {
      const id = toSafeInt(req.body?.id);
      const isAvail = Boolean(req.body?.is_available);
      if (!id) return res.status(400).json({ error: "Item ID required" });
      const rows = await sql`SELECT restaurant_id FROM menu_items WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Item not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) {
        return res.status(403).json({ error: "Access denied" });
      }
      await sql`UPDATE menu_items SET is_available = ${isAvail}, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: `Marked ${isAvail ? "Available" : "Out of Stock"}` });
    }

    if (action === "item-toggle-featured") {
      const id = toSafeInt(req.body?.id);
      const feat = Boolean(req.body?.is_featured);
      if (!id) return res.status(400).json({ error: "Item ID required" });
      const rows = await sql`SELECT restaurant_id FROM menu_items WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Item not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) {
        return res.status(403).json({ error: "Access denied" });
      }
      await sql`UPDATE menu_items SET is_featured = ${feat}, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true });
    }

    if (action === "item-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Item ID required" });
      const rows = await sql`SELECT restaurant_id FROM menu_items WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Item not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) {
        return res.status(403).json({ error: "Access denied" });
      }
      await sql`UPDATE menu_items SET is_active = false, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Dish deleted" });
    }

    if (action === "sync-pdf-catalog") {
      if (!["superadmin", "storeadmin", "inventory"].includes(String(user.role || "").toLowerCase())) {
        return res.status(403).json({ error: "Only Superadmin, Store Admin, or Inventory Manager can sync PDF catalog" });
      }
      const targetRest = isSuper ? (toSafeInt(req.body?.restaurant_id || req.query?.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) {
        return res.status(403).json({ error: "Restaurant access denied" });
      }
      const stats = await syncPdfMenuCatalog(sql, targetRest, {
        overwriteImages: Boolean(req.body?.overwrite_images),
        userId: user.id,
        username: user.username
      });
      return res.status(200).json({
        success: true,
        ...stats,
        message: `PDF Menu Synced: ${stats.categoriesAdded} new categories, ${stats.dishesAdded} new dishes, ${stats.imagesAttached} compressed HD dish photos stored in DB.`
      });
    }

    // 3. KITCHEN RAW MATERIALS STOCK
    if (action === "stock-list") {
      const rows = restId
        ? await sql`SELECT rm.*, r.name AS restaurant_name FROM raw_materials rm LEFT JOIN restaurants r ON rm.restaurant_id = r.id WHERE rm.restaurant_id = ${restId} AND rm.is_active = true ORDER BY (rm.current_qty <= rm.min_alert_qty) DESC, rm.name ASC`
        : await sql`SELECT rm.*, r.name AS restaurant_name FROM raw_materials rm LEFT JOIN restaurants r ON rm.restaurant_id = r.id WHERE rm.is_active = true ORDER BY (rm.current_qty <= rm.min_alert_qty) DESC, rm.name ASC`;
      return res.status(200).json({ success: true, items: rows });
    }

    if (action === "stock-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.name) return res.status(400).json({ error: "Material name required" });
      const id = toSafeInt(b.id);
      if (id) {
        await sql`
          UPDATE raw_materials
          SET name = ${String(b.name).trim()}, unit = ${b.unit || "kg"},
              current_qty = ${toSafeNum(b.current_qty, 0)}, min_alert_qty = ${toSafeNum(b.min_alert_qty, 5)},
              unit_cost = ${toSafeNum(b.unit_cost, 0)}, last_restocked_at = NOW(),
              modified_by = ${user.id}, modified_at = NOW()
          WHERE id = ${id} AND restaurant_id = ${targetRest}
        `;
        return res.status(200).json({ success: true, message: "Stock updated" });
      }
      await sql`
        INSERT INTO raw_materials (restaurant_id, name, unit, current_qty, min_alert_qty, unit_cost, last_restocked_at, modified_by, modified_at)
        VALUES (${targetRest}, ${String(b.name).trim()}, ${b.unit || "kg"}, ${toSafeNum(b.current_qty, 0)}, ${toSafeNum(b.min_alert_qty, 5)}, ${toSafeNum(b.unit_cost, 0)}, NOW(), ${user.id}, NOW())
      `;
      return res.status(200).json({ success: true, message: "Stock item added" });
    }

    if (action === "stock-adjust") {
      const id = toSafeInt(req.body?.id);
      const delta = toSafeNum(req.body?.delta, 0);
      if (!id) return res.status(400).json({ error: "ID required" });
      const rows = await sql`SELECT * FROM raw_materials WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      const nextQty = Math.max(0, Number(rows[0].current_qty || 0) + delta);
      await sql`UPDATE raw_materials SET current_qty = ${nextQty}, last_restocked_at = CASE WHEN ${delta > 0} THEN NOW() ELSE last_restocked_at END WHERE id = ${id}`;
      if (nextQty <= Number(rows[0].min_alert_qty || 0)) {
        await safeEmitNotification(sql, {
          restaurantId: rows[0].restaurant_id,
          priority: "high",
          module: "inventory",
          category: "low_stock",
          icon: "⚠️",
          title: `Low Kitchen Stock: ${rows[0].name}`,
          message: `Remaining quantity is ${nextQty} ${rows[0].unit} (threshold ${rows[0].min_alert_qty}).`,
          targetRoute: "inv_stock",
          dedupKey: `low_stk_${id}_${new Date().toISOString().slice(0, 13)}`
        });
      }
      return res.status(200).json({ success: true, current_qty: nextQty });
    }

    if (action === "stock-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Stock ID required" });
      const rows = await sql`SELECT restaurant_id FROM raw_materials WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`UPDATE raw_materials SET is_active = false, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Raw material deleted" });
    }

    // 4. SUPPLIERS & PURCHASES
    if (action === "suppliers-list") {
      const rows = restId
        ? await sql`SELECT * FROM suppliers WHERE restaurant_id = ${restId} AND is_active = true ORDER BY name ASC`
        : await sql`SELECT * FROM suppliers WHERE is_active = true ORDER BY name ASC`;
      return res.status(200).json({ success: true, suppliers: rows });
    }

    if (action === "supplier-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.name) return res.status(400).json({ error: "Supplier name required" });
      const id = toSafeInt(b.id);
      if (id) {
        await sql`
          UPDATE suppliers SET name = ${String(b.name).trim()}, contact_person = ${b.contact_person || null},
          phone = ${b.phone || null}, email = ${b.email || null}, gstin = ${b.gstin || null}, address = ${b.address || null}
          WHERE id = ${id} AND restaurant_id = ${targetRest}
        `;
        return res.status(200).json({ success: true, message: "Supplier updated" });
      }
      await sql`
        INSERT INTO suppliers (restaurant_id, name, contact_person, phone, email, gstin, address)
        VALUES (${targetRest}, ${String(b.name).trim()}, ${b.contact_person || null}, ${b.phone || null}, ${b.email || null}, ${b.gstin || null}, ${b.address || null})
      `;
      return res.status(200).json({ success: true, message: "Supplier created" });
    }

    if (action === "supplier-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Supplier ID required" });
      const rows = await sql`SELECT restaurant_id FROM suppliers WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`UPDATE suppliers SET is_active = false WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Supplier removed" });
    }

    if (action === "purchases-list") {
      const rows = restId
        ? await sql`SELECT p.*, s.name AS supplier_name FROM purchases p LEFT JOIN suppliers s ON p.supplier_id = s.id WHERE p.restaurant_id = ${restId} ORDER BY p.id DESC LIMIT 100`
        : await sql`SELECT p.*, s.name AS supplier_name FROM purchases p LEFT JOIN suppliers s ON p.supplier_id = s.id ORDER BY p.id DESC LIMIT 100`;
      return res.status(200).json({ success: true, purchases: rows });
    }

    if (action === "purchase-create" || action === "purchase-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      const id = toSafeInt(b.id);
      if (id) {
        const cur = await sql`SELECT restaurant_id FROM purchases WHERE id = ${id} LIMIT 1`;
        if (!cur.length) return res.status(404).json({ error: "Purchase bill not found" });
        if (!(await canAccessRestaurant(sql, user, cur[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
        await sql`
          UPDATE purchases
          SET supplier_id = ${toSafeInt(b.supplier_id)},
              bill_no = ${b.bill_no || null},
              purchase_date = ${b.purchase_date || new Date().toISOString().slice(0, 10)},
              total_amount = ${toSafeNum(b.total_amount, 0)},
              paid_amount = ${toSafeNum(b.paid_amount, 0)},
              notes = ${b.notes || null}
          WHERE id = ${id}
        `;
        return res.status(200).json({ success: true, message: "Purchase bill updated" });
      }
      await sql`
        INSERT INTO purchases (restaurant_id, supplier_id, bill_no, purchase_date, total_amount, paid_amount, notes, created_by)
        VALUES (${targetRest}, ${toSafeInt(b.supplier_id)}, ${b.bill_no || null}, ${b.purchase_date || new Date().toISOString().slice(0, 10)}, ${toSafeNum(b.total_amount, 0)}, ${toSafeNum(b.paid_amount, 0)}, ${b.notes || null}, ${user.id})
      `;
      return res.status(200).json({ success: true, message: "Purchase bill recorded" });
    }

    if (action === "purchase-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Purchase ID required" });
      const cur = await sql`SELECT restaurant_id FROM purchases WHERE id = ${id} LIMIT 1`;
      if (!cur.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, cur[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`DELETE FROM purchases WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Purchase bill deleted" });
    }

    return res.status(400).json({ error: `Unknown inventory action: ${action}` });
  } catch (err) {
    console.error("Inventory API error:", err);
    return res.status(500).json(safeErrorPayload("Inventory operation failed", err));
  }
});
