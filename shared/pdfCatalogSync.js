const { SEED_CATEGORIES, SEED_DISHES } = require("./seedMenuData");
const { DISH_IMAGE_BANK, resolveDishImageKey } = require("./seedDishImages");
const { toSafeInt } = require("./sqlSafety");

/**
 * Idempotently syncs all Sree Akshaya Inn PDF categories & dishes into menu_items
 * and attaches visually-lossless WebP compressed photos from DISH_IMAGE_BANK in DB.
 */
async function syncPdfMenuCatalog(sql, restaurantId, options = {}) {
  const restId = toSafeInt(restaurantId);
  if (!restId || !sql) {
    return { categoriesAdded: 0, dishesAdded: 0, imagesAttached: 0 };
  }

  const overwriteImages = Boolean(options.overwriteImages);
  const userId = toSafeInt(options.userId);
  const username = options.username ? String(options.username).slice(0, 140) : null;

  const [existingCats, existingDishes] = await Promise.all([
    sql`
      SELECT id, name
      FROM dish_categories
      WHERE restaurant_id = ${restId} AND is_active = true
    `,
    sql`
      SELECT id, sku, LOWER(name) AS lower_name,
             (has_image = false OR image_data IS NULL OR image_data = '') AS needs_image
      FROM menu_items
      WHERE restaurant_id = ${restId} AND is_active = true
    `
  ]);

  const catIdByLower = new Map(
    existingCats.map((c) => [String(c.name || "").trim().toLowerCase(), c.id])
  );
  const missingCats = SEED_CATEGORIES.filter(
    (c) => !catIdByLower.has(c.name.toLowerCase())
  );

  let categoriesAdded = 0;
  if (missingCats.length > 0) {
    const insertedCats = await sql`
      INSERT INTO dish_categories (restaurant_id, name, icon, food_type, sort_order)
      SELECT ${restId}, v.name, v.icon, v.food_type, v.sort_order
      FROM unnest(
        ${missingCats.map((c) => c.name)}::text[],
        ${missingCats.map((c) => c.icon)}::text[],
        ${missingCats.map((c) => c.food_type)}::text[],
        ${missingCats.map((c) => c.sort_order)}::int[]
      ) AS v(name, icon, food_type, sort_order)
      RETURNING id, name
    `;
    insertedCats.forEach((row) => {
      catIdByLower.set(String(row.name || "").trim().toLowerCase(), row.id);
    });
    categoriesAdded = missingCats.length;
  }

  const existingSkus = new Set(existingDishes.map((d) => String(d.sku || "").trim().toUpperCase()));
  const existingNames = new Set(existingDishes.map((d) => String(d.lower_name || "").trim()));

  const dRest = [];
  const dCat = [];
  const dSku = [];
  const dName = [];
  const dFood = [];
  const dSpice = [];
  const dPrice = [];
  const dFeat = [];
  const dSort = [];

  const allDishMappings = [];
  for (let i = 0; i < SEED_DISHES.length; i++) {
    const [catName, dishName, price, foodType, isFeatured, spiceLevel] = SEED_DISHES[i];
    const sku = `SAK-${String(i + 1).padStart(3, "0")}`;
    const imgKey = resolveDishImageKey(catName, dishName, foodType);
    allDishMappings.push({ sku, dishName, imgKey });

    if (!existingSkus.has(sku.toUpperCase()) && !existingNames.has(dishName.toLowerCase())) {
      dRest.push(restId);
      dCat.push(catIdByLower.get(catName.toLowerCase()) || null);
      dSku.push(sku);
      dName.push(dishName);
      dFood.push(foodType);
      dSpice.push(spiceLevel);
      dPrice.push(price);
      dFeat.push(Boolean(isFeatured));
      dSort.push(i + 1);
    }
  }

  let dishesAdded = 0;
  if (dName.length > 0) {
    await sql`
      INSERT INTO menu_items (
        restaurant_id, category_id, sku, name, food_type, spice_level,
        price, gst_rate, prep_time_mins, is_available, is_featured, show_on_landing, sort_order
      )
      SELECT v.restaurant_id, v.category_id, v.sku, v.name, v.food_type, v.spice_level,
             v.price, 5.00, 15, true, v.is_featured, true, v.sort_order
      FROM unnest(
        ${dRest}::int[],
        ${dCat}::int[],
        ${dSku}::text[],
        ${dName}::text[],
        ${dFood}::text[],
        ${dSpice}::text[],
        ${dPrice}::numeric[],
        ${dFeat}::boolean[],
        ${dSort}::int[]
      ) AS v(restaurant_id, category_id, sku, name, food_type, spice_level, price, is_featured, sort_order)
    `;
    dishesAdded = dName.length;
  }

  const needsBackfill = overwriteImages || dishesAdded > 0 || existingDishes.some((d) => d.needs_image);
  let imagesAttached = 0;

  if (needsBackfill) {
    const bankEntries = Object.entries(DISH_IMAGE_BANK);
    const midpoint = Math.ceil(bankEntries.length / 2);
    const chunks = [bankEntries.slice(0, midpoint), bankEntries.slice(midpoint)].filter((c) => c.length > 0);

    const chunkResults = await Promise.all(
      chunks.map((chunk) => {
        const chunkKeys = new Set(chunk.map(([k]) => k));
        const chunkMappings = allDishMappings.filter((m) => chunkKeys.has(m.imgKey));
        if (!chunkMappings.length) return Promise.resolve([]);

        return sql`
          UPDATE menu_items AS mi
          SET has_image = true,
              image_data = src.image_data,
              image_thumb = src.image_thumb,
              image_mime = src.image_mime,
              image_width = src.image_width,
              image_height = src.image_height,
              image_bytes = src.image_bytes,
              image_original_bytes = src.image_original_bytes,
              modified_by = COALESCE(${userId}, mi.modified_by),
              modified_by_name = COALESCE(${username}, mi.modified_by_name),
              modified_at = NOW()
          FROM (
            SELECT dm.sku, dm.dish_name,
                   b.image_data, b.image_thumb, b.image_mime,
                   b.image_width, b.image_height, b.image_bytes, b.image_original_bytes
            FROM unnest(
              ${chunkMappings.map((m) => m.sku)}::text[],
              ${chunkMappings.map((m) => m.dishName)}::text[],
              ${chunkMappings.map((m) => m.imgKey)}::text[]
            ) AS dm(sku, dish_name, img_key)
            JOIN unnest(
              ${chunk.map(([k]) => k)}::text[],
              ${chunk.map(([, v]) => v.fullDataUrl)}::text[],
              ${chunk.map(([, v]) => v.thumbDataUrl)}::text[],
              ${chunk.map(([, v]) => v.mime)}::text[],
              ${chunk.map(([, v]) => v.width)}::int[],
              ${chunk.map(([, v]) => v.height)}::int[],
              ${chunk.map(([, v]) => v.fullBytes)}::int[],
              ${chunk.map(([, v]) => v.origBytes)}::int[]
            ) AS b(img_key, image_data, image_thumb, image_mime, image_width, image_height, image_bytes, image_original_bytes)
              ON b.img_key = dm.img_key
          ) AS src
          WHERE mi.restaurant_id = ${restId}
            AND mi.is_active = true
            AND (mi.sku = src.sku OR LOWER(mi.name) = LOWER(src.dish_name))
            AND (${overwriteImages} OR mi.has_image = false OR mi.image_data IS NULL OR mi.image_data = '')
          RETURNING mi.id
        `;
      })
    );

    for (const rows of chunkResults) {
      imagesAttached += Array.isArray(rows) ? rows.length : 0;
    }
  }

  return { categoriesAdded, dishesAdded, imagesAttached };
}

module.exports = { syncPdfMenuCatalog };
