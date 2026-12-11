// middleware/authorize.js
//
// Same exports and same call style as before:
//   requireShopPermission('create_sale')
//   requireAnyShopPermission(['view_sales', 'view_own_sales'])
//   requireGlobalRole(['owner'])
//
// What is new: after the check passes, req.shopAccess is set, so controllers can
// ask "what may THIS user do in THIS shop?" via getShopAccess(req).can('give_discount').
// It is always built from the database (shops.owner_id + user_shops.role),
// never from anything the client sends about permissions.

const pool = require("../config/db");
const AppError = require("../utils/AppError");
const { SHOP_PERMISSIONS } = require("../config/permissions");

// ---------------------------------------------------------------------------
// Resolve the active shop + the caller's access in it (once per request)
// ---------------------------------------------------------------------------

const resolveShopAccess = async (req) => {
  if (req.shopAccess) return req.shopAccess;

  const userId = req.user?.id || req.user?.userId;
  if (!userId) throw new AppError("Unauthorized", 401);

  const shopCode =
  req.user?.shopCode ||
  req.user?.shop_code ||
  req.headers["x-shop-code"] ||
  req.body?.shopCode ||
  req.body?.shop_code ||
  req.params?.shopCode ||
  req.params?.shop_code;
  
  if (!shopCode) throw new AppError("No shop specified for this action.", 400);
  if (typeof shopCode !== "string") throw new AppError("Invalid shop code.", 400);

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
    [userId, shopCode.trim()]
  );

  if (rows.length === 0) {
    throw new AppError("You do not have access to this shop.", 403);
  }

  const row = rows[0];
  const isOwner = row.is_owner === true;
  const role = isOwner ? "Owner" : row.role;

  // Owners can do everything in their own shop.
  // Everyone else gets exactly what their role has in SHOP_PERMISSIONS.
  const granted = isOwner ? null : new Set(SHOP_PERMISSIONS[role] || []);

  const access = Object.freeze({
    userId,
    shopId: row.id,
    shopCode: row.shop_code,
    role,
    isOwner,
    can: (permission) => isOwner || granted.has(permission),
  });

  req.shopAccess = access;

  // Same fields the rest of your code already reads
  req.shopRole = access.role;
  req.shopCode = access.shopCode;
  req.shopId = access.shopId;

  return access;
};

const respondWithError = (res, error) => {
  if (error && Number.isInteger(error.statusCode)) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  console.error("Shop authorization error:", error);
  return res.status(500).json({ error: "Server error during authorization" });
};

// ---------------------------------------------------------------------------
// Requires ONE specific permission (e.g. 'manage_inventory')
// ---------------------------------------------------------------------------

const requireShopPermission = (permission) => {
  return async (req, res, next) => {
    try {
      const access = await resolveShopAccess(req);

      if (!access.can(permission)) {
        return res.status(403).json({
          error: `Access denied. Requires '${permission}' permission.`,
        });
      }
    } catch (error) {
      return respondWithError(res, error);
    }

    return next();
  };
};

// ---------------------------------------------------------------------------
// Requires AT LEAST ONE of the listed permissions
// (e.g. Managers see all sales, Salesmen see their own)
// ---------------------------------------------------------------------------

const requireAnyShopPermission = (permissionsArray) => {
  return async (req, res, next) => {
    try {
      const access = await resolveShopAccess(req);

      if (!permissionsArray.some((permission) => access.can(permission))) {
        return res.status(403).json({
          error: "Access denied. Insufficient permissions.",
        });
      }
    } catch (error) {
      return respondWithError(res, error);
    }

    return next();
  };
};

// ---------------------------------------------------------------------------
// Requires a specific GLOBAL role (e.g. 'owner'), checked against the database
// ---------------------------------------------------------------------------

const requireGlobalRole = (allowedRolesArray) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id || req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          error: "Invalid token payload: User ID missing.",
        });
      }

      const { rows } = await pool.query(
        `SELECT id, user_role FROM users WHERE id = $1`,
        [userId]
      );

      if (!rows || rows.length === 0) {
        return res.status(404).json({
          error: "User not found in database",
        });
      }

      if (!allowedRolesArray.includes(rows[0].user_role)) {
        return res.status(403).json({
          error: "You do not have permission to perform this account-level action.",
        });
      }
    } catch (error) {
      console.error("Global Authorization error:", error);
      return res.status(500).json({
        error: "Server error during authorization",
      });
    }

    return next();
  };
};

// Used inside controllers. Fails closed if a route forgot the middleware.
const getShopAccess = (req) => {
  if (!req.shopAccess) {
    throw new AppError("Shop access was not resolved for this route.", 500);
  }
  return req.shopAccess;
};

module.exports = {
  requireShopPermission,
  requireAnyShopPermission,
  requireGlobalRole,
  getShopAccess,
};