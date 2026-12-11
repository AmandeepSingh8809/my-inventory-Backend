
const express = require("express");
const router = express.Router();

const purchaseController = require("../controllers/purchaseController");
const verifyToken = require("../middleware/authMiddleware");
const {
  requireShopPermission,
} = require("../middleware/authorize");

// Purchase history
router.get(
  "/purchases/history",
  verifyToken,
  requireShopPermission("manage_inventory"),
  purchaseController.fetchPurchases
);

// Correct the cost of one purchase batch
router.post(
  "/purchases/:purchaseId/correct-cost",
  verifyToken,
  requireShopPermission("manage_inventory"),
  purchaseController.correctPurchaseCost
);

// View cost correction history for one purchase batch
router.get(
  "/purchases/:purchaseId/cost-adjustments",
  verifyToken,
  requireShopPermission("manage_inventory"),
  purchaseController.fetchPurchaseCostAdjustments
);

module.exports = router;
