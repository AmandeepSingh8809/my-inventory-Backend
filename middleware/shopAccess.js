// middleware/shopAccess.js
//
// Run this AFTER your existing JWT middleware (the one that sets req.user).
//
// Security model
// --------------
// The shopCode inside the JWT is only a CLAIM ("the shop I'm working in").
// It is verified against the database on every request:
//   - is this user the owner of that shop, OR
//   - do they have a user_shops row for it?
// So an employee who was removed from a shop loses access immediately, even
// though their 7-day token is still valid. Permissions then come from the
// role on that user's row for that shop only.

const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { SHOP_PERMISSIONS, OWNER_PERMISSIONS } = require("../config/permissions");

const loadShopAccess = async (req) => {
  if (req.shopAccess) return req.shopAccess; // resolved once per request

  const userId = req.user?.id || req.user?.userId;
  const shopCode = req.user?.shopCode;

  if (!userId) throw new AppError("Unauthorized. User ID is missing.", 401);
  if (!shopCode) throw new AppError("No active shop selected.", 400);

  const { rows } = await pool.query(
    `
    SELECT
      s.id,
      s.shop_code,
      (s.owner_id = $1) AS is_owner,
      us.role
    FROM shops s
    LEFT JOIN user_shops us
      ON us.shop_id = s.id
     AND us.user_id = $1
    WHERE s.shop_code = $2
      AND (s.owner_id = $1 OR us.user_id IS NOT NULL)
    LIMIT 1
    `,
    [userId, shopCode]
  );

  if (rows.length === 0) {
    throw new AppError("You do not have access to this shop.", 403);
  }

  const row = rows[0];
  const isOwner = row.is_owner === true;
  const role = isOwner ? "Owner" : row.role;
  const granted = isOwner ? OWNER_PERMISSIONS : SHOP_PERMISSIONS[role];

  if (!granted) {
    throw new AppError("Your role has no permissions in this shop.", 403);
  }

  const permissions = new Set(granted);

  const access = Object.freeze({
    userId,
    shopId: row.id,
    shopCode: row.shop_code,
    role,
    isOwner,
    permissions,
    can: (permission) => permissions.has(permission),
  });

  req.shopAccess = access;

  // Kept for compatibility with your existing code (req.shopRole / req.shopCode)
  req.shopCode = access.shopCode;
  req.shopId = access.shopId;
  req.shopRole = access.role;

  return access;
};

const reject = (res, error) => {
  if (error && error.statusCode) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  console.error("Shop access error:", error);
  return res.status(500).json({ error: "Failed to verify shop access" });
};

// The user needs ALL of the listed permissions.
const requirePermission = (...required) => async (req, res, next) => {
  try {
    const access = await loadShopAccess(req);
    if (!required.every((p) => access.can(p))) {
      throw new AppError("You do not have permission to perform this action.", 403);
    }
  } catch (error) {
    return reject(res, error);
  }
  return next();
};

// The user needs AT LEAST ONE of the listed permissions.
const requireAnyPermission = (...options) => async (req, res, next) => {
  try {
    const access = await loadShopAccess(req);
    if (!options.some((p) => access.can(p))) {
      throw new AppError("You do not have permission to perform this action.", 403);
    }
  } catch (error) {
    return reject(res, error);
  }
  return next();
};

// Used inside controllers. Fails closed if a route forgot the middleware.
const getShopAccess = (req) => {
  if (!req.shopAccess) {
    throw new AppError("Shop access was not resolved for this route.", 500);
  }
  return req.shopAccess;
};

module.exports = {
  requirePermission,
  requireAnyPermission,
  getShopAccess,
};