// models/purchaseModel.js
const pool = require("../config/db.js");
const { buildDateClause, buildSearchClause } = require("../utils/historyQuery.js");

const getPurchaseHistory = async ({
  shopCode,
  filter = null,
  search = null,
  startDate = null,
  endDate = null,
  limit = 100,
  offset = 0,
}) => {
  const params = [shopCode];

  // Always locked to one shop, on both the purchase and the product side.
  let sql = `
    SELECT
      pr.*,
      p.name AS product_name,
      p.code AS product_code
    FROM purchase pr
    LEFT JOIN product p ON p.id = pr.product_id AND p.shop_code = pr.shop_code
    WHERE pr.shop_code = $1
  `;

  sql += buildDateClause("pr.created_at", filter, startDate, endDate, params);
  sql += buildSearchClause(["pr.supplier", "p.name", "p.code::text"], search, params);

  params.push(limit, offset);
  sql += ` ORDER BY pr.created_at DESC, pr.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

  const result = await pool.query(sql, params);
  return result.rows;
};

module.exports = { getPurchaseHistory };