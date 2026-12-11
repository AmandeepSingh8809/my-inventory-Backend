
const pool = require("../config/db.js");
const crypto = require("crypto");
const AppError = require("../utils/AppError.js");

const COST_REGEX = /^\d{1,8}(?:\.\d{1,2})?$/;
const MAX_TOTAL_COST = 9999999999.99;

const normalizeCost = (value) => {
  const raw = String(value ?? "").trim();

  if (!COST_REGEX.test(raw)) {
    throw new AppError(
      "New unit cost must be a valid non-negative amount with up to 2 decimal places.",
      400
    );
  }

  const cost = Number(raw);

  if (!Number.isFinite(cost) || cost < 0 || cost > 99999999.99) {
    throw new AppError("New unit cost is outside the allowed range.", 400);
  }

  return cost.toFixed(2);
};

const generateAdjustmentCode = () => {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = crypto.randomBytes(5).toString("hex").toUpperCase();

  return `SCA-${date}-${suffix}`;
};

// ---------------------------------------------------------------------------
// CORRECT ONE PURCHASE BATCH
// ---------------------------------------------------------------------------

const correctPurchaseBatchCost = async ({
  purchaseId,
  shopCode,
  newUnitCost,
  reason,
  userId = null,
}) => {
  if (!purchaseId || !shopCode) {
    throw new AppError("Purchase and shop information are required.", 400);
  }

  const correctedCost = normalizeCost(newUnitCost);
  const cleanReason = String(reason ?? "").trim();

  if (cleanReason.length < 5 || cleanReason.length > 1000) {
    throw new AppError(
      "Please provide a correction reason between 5 and 1000 characters.",
      400
    );
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Lock the purchase batch.
    // A concurrent sale using this batch must wait until this correction commits.
    const batchResult = await client.query(
      `SELECT
          id,
          product_id,
          quantity,
          remaining_qty,
          unit_cost,
          total_cost,
          shop_code
       FROM purchase
       WHERE id = $1
         AND shop_code = $2
       FOR UPDATE`,
      [purchaseId, shopCode]
    );

    if (batchResult.rows.length === 0) {
      throw new AppError("Purchase batch not found in this shop.", 404);
    }

    const batch = batchResult.rows[0];

    const oldUnitCost = Number(batch.unit_cost);
    const oldTotalCost = Number(batch.total_cost);

    if (
      !Number.isFinite(oldUnitCost) ||
      !Number.isFinite(oldTotalCost)
    ) {
      throw new AppError("Purchase batch contains invalid cost data.", 409);
    }

    if (oldUnitCost.toFixed(2) === correctedCost) {
      throw new AppError(
        "The new cost is the same as the existing purchase cost.",
        400
      );
    }

    // 2. Calculate the corrected total using PostgreSQL numeric arithmetic.
    const totalResult = await client.query(
      `SELECT ROUND(quantity * $2::numeric, 2) AS new_total_cost
       FROM purchase
       WHERE id = $1
         AND shop_code = $3`,
      [purchaseId, correctedCost, shopCode]
    );

    const newTotalCost = totalResult.rows[0].new_total_cost;

    if (
      !Number.isFinite(Number(newTotalCost)) ||
      Number(newTotalCost) > MAX_TOTAL_COST
    ) {
      throw new AppError(
        "Corrected purchase total exceeds the allowed database amount.",
        400
      );
    }

    // 3. Lock every sale affected by this purchase batch.
    // The sale may also contain allocations from other purchase batches.
    const affectedSalesResult = await client.query(
      `SELECT s.id
       FROM sale s
       WHERE s.shop_code = $1
         AND EXISTS (
           SELECT 1
           FROM sale_purchase_allocations a
           WHERE a.sale_id = s.id
             AND a.purchase_id = $2
             AND a.shop_code = $1
         )
       ORDER BY s.id
       FOR UPDATE`,
      [shopCode, purchaseId]
    );

    const affectedSaleIds = affectedSalesResult.rows.map(
      (row) => row.id
    );

    // 4. Update the purchase batch cost.
    // quantity and remaining_qty are deliberately unchanged.
    const updateBatchResult = await client.query(
      `UPDATE purchase
       SET unit_cost = $1::numeric,
           total_cost = $2::numeric
       WHERE id = $3
         AND shop_code = $4
       RETURNING id, product_id, quantity, remaining_qty,
                 unit_cost, total_cost, shop_code`,
      [correctedCost, newTotalCost, purchaseId, shopCode]
    );

    if (updateBatchResult.rowCount !== 1) {
      throw new AppError("Could not update the purchase batch.", 409);
    }

    // 5. Recalculate every affected sale from ALL its purchase allocations.
    // This is important when a sale consumed multiple purchase batches.
    let recalculatedSales = [];

    if (affectedSaleIds.length > 0) {
      const recalculationResult = await client.query(
        `UPDATE sale s
         SET total_cost = COALESCE(
           (
             SELECT ROUND(
               SUM(a.quantity * p.unit_cost),
               2
             )
             FROM sale_purchase_allocations a
             INNER JOIN purchase p
               ON p.id = a.purchase_id
              AND p.shop_code = a.shop_code
             WHERE a.sale_id = s.id
               AND a.shop_code = s.shop_code
           ),
           0
         )
         WHERE s.id = ANY($1::text[])
           AND s.shop_code = $2
         RETURNING s.id, s.total_cost`,
        [affectedSaleIds, shopCode]
      );

      recalculatedSales = recalculationResult.rows;

      if (recalculatedSales.length !== affectedSaleIds.length) {
        throw new AppError(
          "Not all affected sales could be recalculated. Correction cancelled.",
          409
        );
      }
    }

    // 6. Generate a unique audit code and save the correction.
    const adjustmentCode = generateAdjustmentCode();
    const adjustmentId = crypto.randomUUID();

    const adjustmentResult = await client.query(
      `INSERT INTO stock_cost_adjustments (
          id,
          adjustment_code,
          purchase_id,
          product_id,
          shop_code,
          old_unit_cost,
          new_unit_cost,
          old_total_cost,
          new_total_cost,
          reason,
          created_by
       )
       VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10, $11
       )
       RETURNING *`,
      [
        adjustmentId,
        adjustmentCode,
        purchaseId,
        batch.product_id,
        shopCode,
        oldUnitCost.toFixed(2),
        correctedCost,
        oldTotalCost.toFixed(2),
        newTotalCost,
        cleanReason,
        userId,
      ]
    );

    await client.query("COMMIT");

    return {
      adjustment: adjustmentResult.rows[0],
      purchase: updateBatchResult.rows[0],
      affectedSales: recalculatedSales.length,
      recalculatedSales,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Cost correction rollback failed:", rollbackError);
    }

    if (!error.statusCode) {
      console.error("Purchase cost correction error:", error);
    }

    throw error;
  } finally {
    client.release();
  }
};

// ---------------------------------------------------------------------------
// GET COST CORRECTION HISTORY FOR A PURCHASE BATCH
// ---------------------------------------------------------------------------

const getPurchaseCostAdjustmentHistory = async ({
  purchaseId,
  shopCode,
}) => {
  const result = await pool.query(
    `SELECT
        id,
        adjustment_code,
        purchase_id,
        product_id,
        shop_code,
        old_unit_cost,
        new_unit_cost,
        old_total_cost,
        new_total_cost,
        reason,
        created_by,
        created_at
     FROM stock_cost_adjustments
     WHERE purchase_id = $1
       AND shop_code = $2
     ORDER BY created_at DESC, id DESC`,
    [purchaseId, shopCode]
  );

  return result.rows;
};

module.exports = {
  correctPurchaseBatchCost,
  getPurchaseCostAdjustmentHistory,
};
