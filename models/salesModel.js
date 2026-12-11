// models/salesModel.js
const pool = require("../config/db.js");
const crypto = require("crypto");
const AppError = require("../utils/AppError.js");
const { buildDateClause, buildSearchClause } = require("../utils/historyQuery.js");

const MAX_CART_LINES = 100;
const MAX_QUANTITY = 1000000;
const MAX_UNIT_PRICE = 10000000;
const INTEGER_ONLY_UNIT_IDS = [6, 7, 8]; // pcs, dozen, pack (same list the app uses)
const PAYMENT_METHODS = ["CASH", "UPI", "CARD", "BANK_TRANSFER"]; // match your DB values
const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EPSILON = 1e-9;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const hasMaxDecimals = (n, decimals) => {
  const f = 10 ** decimals;
  return Math.abs(n * f - Math.round(n * f)) < 1e-6;
};

// ---------------------------------------------------------------------------
// INPUT VALIDATION (runs before a DB connection is taken)
// ---------------------------------------------------------------------------

const normalizeCart = (items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError("Cart is empty.", 400);
  }
  if (items.length > MAX_CART_LINES) {
    throw new AppError(`Cart cannot have more than ${MAX_CART_LINES} items.`, 400);
  }

  const seen = new Set();

  const cart = items.map((item, i) => {
    if (!item || typeof item !== "object") {
      throw new AppError(`Invalid item at position ${i + 1}.`, 400);
    }

    const { productId } = item;
    if (
      productId === undefined ||
      productId === null ||
      typeof productId === "object" ||
      String(productId).trim() === ""
    ) {
      throw new AppError(`Invalid product at position ${i + 1}.`, 400);
    }

    const key = String(productId);
    if (seen.has(key)) {
      throw new AppError("Invalid cart: the same product appears more than once.", 400);
    }
    seen.add(key);

    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > MAX_QUANTITY ||
      !hasMaxDecimals(quantity, 3)
    ) {
      throw new AppError("Invalid quantity.", 400);
    }

    if (
      !Number.isFinite(unitPrice) ||
      unitPrice < 0 ||
      unitPrice > MAX_UNIT_PRICE ||
      !hasMaxDecimals(unitPrice, 2)
    ) {
      throw new AppError("Invalid price.", 400);
    }

    return { productId, quantity, unitPrice };
  });

  // Always lock products in the same order so two checkouts running at the
  // same time can never deadlock on each other.
  cart.sort((a, b) => (String(a.productId) < String(b.productId) ? -1 : 1));

  return cart;
};

// The app sends customerInfo as a JSON string. Validate it and store a clean copy.
const normalizeCustomerInfo = (raw) => {
  if (raw === undefined || raw === null || raw === "") return null;

  let obj = raw;
  if (typeof raw === "string") {
    if (raw.length > 2000) throw new AppError("Customer info is too long.", 400);
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      throw new AppError("Invalid customer info.", 400);
    }
  }

  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new AppError("Invalid customer info.", 400);
  }

  const name = String(obj.name ?? "").trim();
  let phone = String(obj.phone ?? "").replace(/\D/g, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  const gst = String(obj.gst ?? "").trim().toUpperCase();

  if (!name || name.length > 100) {
    throw new AppError("Customer name is required (max 100 characters).", 400);
  }
  if (!/^\d{10}$/.test(phone)) {
    throw new AppError("Customer mobile number must be 10 digits.", 400);
  }
  if (gst && !GSTIN_REGEX.test(gst)) {
    throw new AppError("Invalid GST number.", 400);
  }

  return JSON.stringify({ name, phone, gst });
};

// ---------------------------------------------------------------------------
// ROW SHAPING: what a given user is allowed to see
// ---------------------------------------------------------------------------

const shapeSaleRow = (row, canViewProfit) => {
  const out = { ...row };

  if (typeof out.customer_info === "string") {
    try {
      out.customer_info = JSON.parse(out.customer_info);
    } catch (e) {
      /* keep the raw string */
    }
  }

  if (canViewProfit) {
    const cost = parseFloat(out.total_cost);
    out.profit = round2(parseFloat(out.total_amount) - (Number.isFinite(cost) ? cost : 0));
  } else {
    // Cost price and profit are owner/manager data, not for salesmen.
    delete out.total_cost;
    delete out.profit;
  }

  return out;
};

// ---------------------------------------------------------------------------
// RECORD A SALE
// ---------------------------------------------------------------------------

const recordBulkSale = async ({
  items,
  paymentMethod = "CASH",
  customerInfo = null,
  shopCode,
  userId,
  canGiveDiscount = false,
  canSellBelowCost = false,
  canViewProfit = false,
}) => {
  if (!shopCode) throw new AppError("No active shop selected.", 400);
  if (!userId) throw new AppError("Unauthorized.", 401);

  const method = String(paymentMethod || "CASH").toUpperCase();

  if (!PAYMENT_METHODS.includes(method)) {
    throw new AppError(
      `Invalid payment method. Allowed: ${PAYMENT_METHODS.join(", ")}`,
      400
    );
  }

  const cart = normalizeCart(items);
  const customerJson = normalizeCustomerInfo(customerInfo);

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const completedSales = [];

    for (const item of cart) {
      const { productId, quantity, unitPrice } = item;

      // 1. Lock the product row.
      const productResult = await client.query(
        `SELECT id, name, price, quantity, unit_id
         FROM product
         WHERE id = $1 AND shop_code = $2
         FOR UPDATE`,
        [productId, shopCode]
      );

      if (productResult.rows.length === 0) {
        throw new AppError(
          "A product in the cart was not found in this shop.",
          404
        );
      }

      const product = productResult.rows[0];
      const listPrice = round2(parseFloat(product.price));

      if (
        INTEGER_ONLY_UNIT_IDS.includes(Number(product.unit_id)) &&
        !Number.isInteger(quantity)
      ) {
        throw new AppError(
          `${product.name} can only be sold in whole numbers.`,
          400
        );
      }

      if (round2(unitPrice * quantity) > 9999999999) {
        throw new AppError(
          `The total for ${product.name} is too large.`,
          400
        );
      }

      if (quantity > parseFloat(product.quantity) + EPSILON) {
        throw new AppError(
          `Insufficient stock for ${product.name}. Only ${product.quantity} available.`,
          400
        );
      }

      // 2. Selling below list price requires permission.
      if (round2(unitPrice) < listPrice && !canGiveDiscount) {
        throw new AppError(
          `You are not allowed to sell ${product.name} below its list price of ₹${listPrice}.`,
          403
        );
      }

      // 3. Fetch and lock FIFO purchase batches.
      const batches = await client.query(
        `SELECT id, remaining_qty, unit_cost
         FROM purchase
         WHERE product_id = $1
           AND remaining_qty > 0
           AND shop_code = $2
         ORDER BY created_at ASC, id ASC
         FOR UPDATE`,
        [productId, shopCode]
      );

      let qtyToDeduct = quantity;
      let fifoCost = 0;

      // Preserve exactly which purchase batches supplied this sale.
      const allocations = [];

      for (const batch of batches.rows) {
        if (qtyToDeduct <= EPSILON) break;

        const available = parseFloat(batch.remaining_qty);
        const batchCost = parseFloat(batch.unit_cost);

        if (
          !Number.isFinite(available) ||
          !Number.isFinite(batchCost) ||
          available <= 0 ||
          batchCost < 0
        ) {
          throw new AppError(
            `Invalid FIFO purchase batch found for ${product.name}.`,
            500
          );
        }

        const deduct = Math.min(qtyToDeduct, available);

        if (deduct <= EPSILON) continue;

        // Calculate the cost using the actual batch cost.
        fifoCost += deduct * batchCost;

        // Save the batch allocation for historical cost recalculation.
        allocations.push({
          purchaseId: String(batch.id),
          quantity: deduct,
          unitCost: batchCost,
        });

        // Deduct from this purchase batch.
        const updateBatch = await client.query(
          `UPDATE purchase
           SET remaining_qty = remaining_qty - $1
           WHERE id = $2
             AND shop_code = $3
             AND remaining_qty >= $1
           RETURNING id`,
          [deduct, batch.id, shopCode]
        );

        if (updateBatch.rowCount !== 1) {
          throw new AppError(
            `Could not safely deduct FIFO stock for ${product.name}. Please retry.`,
            409
          );
        }

        qtyToDeduct -= deduct;
      }

      if (qtyToDeduct > EPSILON) {
        throw new AppError(
          `Insufficient batch stock (FIFO) for ${product.name}. Purchase records do not cover the quantity being sold.`,
          400
        );
      }

      // 4. Calculate revenue and FIFO cost.
      const lineTotal = round2(unitPrice * quantity);
      const lineCost = round2(fifoCost);

      // 5. Selling below cost requires permission.
      if (lineTotal < lineCost && !canSellBelowCost) {
        throw new AppError(
          `${product.name} cannot be sold below cost price. Ask the owner to approve this price.`,
          403
        );
      }

      // 6. Deduct product-level stock.
      const updateProduct = await client.query(
        `UPDATE product
         SET quantity = quantity - $2
         WHERE id = $1
           AND shop_code = $3
           AND quantity >= $2
         RETURNING id`,
        [productId, quantity, shopCode]
      );

      if (updateProduct.rowCount !== 1) {
        throw new AppError(
          `Could not safely update stock for ${product.name}. Please retry.`,
          409
        );
      }

      // 7. Insert the sale.
      const saleId = crypto.randomUUID();

      const saleResult = await client.query(
        `INSERT INTO sale
           (id, product_id, quantity, unit_price, total_amount,
            payment_method, customer_info, total_cost, shop_code, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          saleId,
          productId,
          quantity,
          unitPrice,
          lineTotal,
          method,
          customerJson,
          lineCost,
          shopCode,
          userId,
        ]
      );

      // 8. Save every purchase-batch allocation against this sale.
      // This is essential for future batch cost corrections.
      for (const allocation of allocations) {
        await client.query(
          `INSERT INTO sale_purchase_allocations
             (sale_id, purchase_id, product_id, shop_code,
              quantity, unit_cost_at_sale)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            saleId,
            allocation.purchaseId,
            productId,
            shopCode,
            allocation.quantity,
            allocation.unitCost,
          ]
        );
      }

      completedSales.push(
        shapeSaleRow(saleResult.rows[0], canViewProfit)
      );
    }

    await client.query("COMMIT");

    return completedSales;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Rollback failed:", rollbackError);
    }

    if (!error.statusCode) {
      console.error("Bulk sale error:", error);
    }

    throw error;
  } finally {
    client.release();
  }
};


// ---------------------------------------------------------------------------
// TODAY'S STATS
// scopeToUserId = null  -> whole shop
// scopeToUserId = <id>  -> only that user's sales
// ---------------------------------------------------------------------------

const getTodaySalesStats = async (shopCode, scopeToUserId = null) => {
  const params = [shopCode];

  let sql = `
    SELECT
      COALESCE(SUM(total_amount), 0) AS total_revenue,
      COALESCE(SUM(total_cost), 0) AS total_cost,
      COALESCE(SUM(total_amount) - SUM(total_cost), 0) AS total_profit,
      COALESCE(SUM(quantity), 0) AS total_items_sold,
      COUNT(id) AS total_lines
    FROM sale
    WHERE shop_code = $1
      AND DATE(created_at AT TIME ZONE 'Asia/Kolkata') = DATE(NOW() AT TIME ZONE 'Asia/Kolkata')
  `;

  if (scopeToUserId) {
    params.push(scopeToUserId);
    sql += ` AND user_id = $${params.length}`;
  }

  const result = await pool.query(sql, params);
  return result.rows[0];
};

// ---------------------------------------------------------------------------
// SALES HISTORY
// ---------------------------------------------------------------------------

const getSalesHistory = async ({
  shopCode,
  scopeToUserId = null,
  canViewProfit = false,
  filter = null,
  search = null,
  startDate = null,
  endDate = null,
  limit = 100,
  offset = 0,
}) => {
  const params = [shopCode];

  let sql = `
    SELECT
      s.*,
      p.name AS product_name,
      p.code AS product_code,
      TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS sold_by
    FROM sale s
    LEFT JOIN product p ON p.id = s.product_id AND p.shop_code = s.shop_code
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.shop_code = $1
  `;

  if (scopeToUserId) {
    params.push(scopeToUserId);
    sql += ` AND s.user_id = $${params.length}`;
  }

  sql += buildDateClause("s.created_at", filter, startDate, endDate, params);
  sql += buildSearchClause(
    ["s.id::text", "s.customer_info::text", "p.name", "p.code::text"],
    search,
    params
  );

  params.push(limit, offset);
  sql += ` ORDER BY s.created_at DESC, s.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

  const result = await pool.query(sql, params);
  return result.rows.map((row) => shapeSaleRow(row, canViewProfit));
};

module.exports = {
  recordBulkSale,
  getTodaySalesStats,
  getSalesHistory,
};