// controllers/salesController.js
//
// Routes must run the shop-access middleware first (see routes example).
// Controllers read permissions from req.shopAccess, which is built from the
// database on each request, never from anything the client sends.

const saleModel = require("../models/salesModel");
const AppError = require("../utils/AppError.js");
const { parseHistoryQuery } = require("../utils/historyQuery.js");
const { getShopAccess } = require("../middleware/authorize");

// POST /sales/bulk        requires: create_sale
const processBulkSale = async (req, res) => {
  try {
    const access = getShopAccess(req);
    const { items, paymentMethod, customerInfo } = req.body || {};

    const result = await saleModel.recordBulkSale({
      items,
      paymentMethod,
      customerInfo,
      shopCode: access.shopCode,
      userId: access.userId,
      canGiveDiscount: access.can("give_discount"),
      canSellBelowCost: access.can("sell_below_cost"),
      canViewProfit: access.can("view_profit"),
    });

    return res.status(201).json({
      message: "Checkout successful",
      data: result,
    });
  } catch (error) {
    return AppError.respond(res, error, "Failed to process bulk checkout", "Bulk sale error");
  }
};

// GET /sales/today        requires: view_own_sales OR view_sales
const getTodayStats = async (req, res) => {
  try {
    const access = getShopAccess(req);

    // view_sales -> whole shop. Otherwise only this user's own sales.
    const scopeToUserId = access.can("view_sales") ? null : access.userId;

    const stats = await saleModel.getTodaySalesStats(access.shopCode, scopeToUserId);

    return res.status(200).json({
      message: "Today's sales fetched successfully",
      data: {
        totalRevenue: parseFloat(stats.total_revenue || 0),
        totalItemsSold: parseFloat(stats.total_items_sold || 0), // units sold
        totalSales: parseInt(stats.total_lines || 0, 10), // number of sale lines
        // Profit is hidden unless the role has view_profit
        totalProfit: access.can("view_profit") ? parseFloat(stats.total_profit || 0) : null,
      },
    });
  } catch (error) {
    return AppError.respond(res, error, "Failed to fetch dashboard sales stat", "Today stats error");
  }
};

// GET /sales/history      requires: view_own_sales OR view_sales
const fetchSalesHistory = async (req, res) => {
  try {
    const access = getShopAccess(req);
    const query = parseHistoryQuery(req.query);

    const sales = await saleModel.getSalesHistory({
      shopCode: access.shopCode,
      scopeToUserId: access.can("view_sales") ? null : access.userId,
      canViewProfit: access.can("view_profit"),
      ...query,
    });

    return res.status(200).json(sales);
  } catch (error) {
    return AppError.respond(res, error, "Failed to fetch sales history", "Sales history error");
  }
};

module.exports = {
  processBulkSale,
  getTodayStats,
  fetchSalesHistory,
};