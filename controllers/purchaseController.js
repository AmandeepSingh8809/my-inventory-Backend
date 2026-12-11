
// controllers/purchaseController.js

const purchaseModel = require("../models/purchaseModel");
const stockCostAdjustmentModel = require("../models/stockCostAdjustmentModel");
const AppError = require("../utils/AppError.js");
const { parseHistoryQuery } = require("../utils/historyQuery.js");
const { getShopAccess } = require("../middleware/authorize");

// Extract a UUID safely for stock_cost_adjustments.created_by.
const getCreatedBy = (req) => {
  const candidate =
    req.user?.id ??
    req.user?.userId ??
    req.user?.user_id ??
    null;

  if (
    typeof candidate === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate)
  ) {
    return candidate;
  }

  return null;
};

// GET /purchases/history
const fetchPurchases = async (req, res) => {
  try {
    const access = getShopAccess(req);

    if (!access.can("manage_inventory")) {
      throw new AppError(
        "You do not have permission to view purchases.",
        403
      );
    }

    const query = parseHistoryQuery(req.query);

    const purchases = await purchaseModel.getPurchaseHistory({
      shopCode: access.shopCode,
      ...query,
    });

    return res.status(200).json(purchases);
  } catch (error) {
    return AppError.respond(
      res,
      error,
      "Failed to fetch stock-in history",
      "Purchase history error"
    );
  }
};

// POST /purchases/:purchaseId/correct-cost
const correctPurchaseCost = async (req, res) => {
  try {
    const access = getShopAccess(req);

    if (!access.can("manage_inventory")) {
      throw new AppError(
        "You do not have permission to correct purchase costs.",
        403
      );
    }

    const { purchaseId } = req.params;
    const { newUnitCost, reason } = req.body || {};

    if (!purchaseId || !String(purchaseId).trim()) {
      throw new AppError("Purchase ID is required.", 400);
    }

    const result =
      await stockCostAdjustmentModel.correctPurchaseBatchCost({
        purchaseId: String(purchaseId),
        shopCode: access.shopCode,
        newUnitCost,
        reason,
        userId: getCreatedBy(req),
      });

    return res.status(200).json({
      message: "Purchase batch cost corrected successfully.",
      ...result,
    });
  } catch (error) {
    return AppError.respond(
      res,
      error,
      "Failed to correct purchase batch cost",
      "Purchase cost correction error"
    );
  }
};

// GET /purchases/:purchaseId/cost-adjustments
const fetchPurchaseCostAdjustments = async (req, res) => {
  try {
    const access = getShopAccess(req);

    if (!access.can("manage_inventory")) {
      throw new AppError(
        "You do not have permission to view purchase cost adjustments.",
        403
      );
    }

    const { purchaseId } = req.params;

    if (!purchaseId || !String(purchaseId).trim()) {
      throw new AppError("Purchase ID is required.", 400);
    }

    const adjustments =
      await stockCostAdjustmentModel.getPurchaseCostAdjustmentHistory({
        purchaseId: String(purchaseId),
        shopCode: access.shopCode,
      });

    return res.status(200).json(adjustments);
  } catch (error) {
    return AppError.respond(
      res,
      error,
      "Failed to fetch purchase cost adjustment history",
      "Purchase cost adjustment history error"
    );
  }
};

module.exports = {
  fetchPurchases,
  correctPurchaseCost,
  fetchPurchaseCostAdjustments,
};
