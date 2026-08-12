const pool = require("../config/db");
const { GLOBAL_ROLES, SHOP_PERMISSIONS } = require("../config/permissions");

// Requires the user to have ONE specific permission (e.g., 'manage_inventory')
const requireShopPermission = (permission) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({
          error: "Unauthorized",
        });
      }

      const shopCode =
        req.user?.shopCode ||
        req.headers["x-shop-code"] ||
        req.body?.shopCode ||
        req.params?.shopCode;

      if (!shopCode) {
        return res.status(400).json({
          error: "No shop specified for this action.",
        });
      }

      // ------------------------------------------------
      // 1. CHECK IF USER OWNS THIS SHOP
      // ------------------------------------------------

      const ownerResult = await pool.query(
        `
        SELECT id
        FROM shops
        WHERE shop_code = $1
          AND owner_id = $2
        `,
        [shopCode, userId]
      );

      if (ownerResult.rows.length > 0) {
        req.shopRole = "Owner";
        req.shopCode = shopCode;

        return next();
      }

      // ------------------------------------------------
      // 2. CHECK EMPLOYEE ACCESS
      // ------------------------------------------------

      const roleResult = await pool.query(
        `
        SELECT us.role
        FROM user_shops us
        JOIN shops s
          ON us.shop_id = s.id
        WHERE us.user_id = $1
          AND s.shop_code = $2
        `,
        [userId, shopCode]
      );

      if (roleResult.rows.length === 0) {
        return res.status(403).json({
          error: "You do not have access to this shop.",
        });
      }

      const shopRole = roleResult.rows[0].role;

      const permissions =
        SHOP_PERMISSIONS[shopRole] || [];

      if (!permissions.includes(permission)) {
        return res.status(403).json({
          error: `Access denied. Requires '${permission}' permission.`,
        });
      }

      req.shopRole = shopRole;
      req.shopCode = shopCode;

      next();

    } catch (error) {
      console.error("Shop authorization error:", error);

      return res.status(500).json({
        error: "Server error during authorization",
      });
    }
  };
};

// Requires the user to have AT LEAST ONE of the listed permissions
// (Useful for shared routes, like viewing sales where Managers see all, but Salesmen see their own)
const requireAnyShopPermission = (permissionsArray) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id;

      if (!userId) {
        return res.status(401).json({
          error: "Unauthorized",
        });
      }

      const shopCode =
        req.user?.shopCode ||
        req.headers["x-shop-code"] ||
        req.body?.shopCode ||
        req.params?.shopCode;

      if (!shopCode) {
        return res.status(400).json({
          error: "No shop specified.",
        });
      }

      // ------------------------------------------------
      // OWNER CHECK
      // ------------------------------------------------

      const ownerResult = await pool.query(
        `
        SELECT id
        FROM shops
        WHERE shop_code = $1
          AND owner_id = $2
        `,
        [shopCode, userId]
      );

      if (ownerResult.rows.length > 0) {
        req.shopRole = "Owner";
        req.shopCode = shopCode;

        return next();
      }

      // ------------------------------------------------
      // EMPLOYEE CHECK
      // ------------------------------------------------

      const roleResult = await pool.query(
        `
        SELECT us.role
        FROM user_shops us
        JOIN shops s
          ON us.shop_id = s.id
        WHERE us.user_id = $1
          AND s.shop_code = $2
        `,
        [userId, shopCode]
      );

      if (roleResult.rows.length === 0) {
        return res.status(403).json({
          error: "You do not have access to this shop.",
        });
      }

      const shopRole = roleResult.rows[0].role;

      const permissions =
        SHOP_PERMISSIONS[shopRole] || [];

      const hasPermission = permissionsArray.some(
        permission => permissions.includes(permission)
      );

      if (!hasPermission) {
        return res.status(403).json({
          error: "Access denied. Insufficient permissions.",
        });
      }

      req.shopRole = shopRole;
      req.shopCode = shopCode;

      next();

    } catch (error) {
      console.error("Shop authorization error:", error);

      return res.status(500).json({
        error: "Server error during authorization",
      });
    }
  };
};
// Requires the user to have a specific GLOBAL role (e.g., 'owner' or 'admin')
const requireGlobalRole = (allowedRolesArray) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id || req.user?.userId;

      console.log("\n========== GLOBAL ROLE DEBUG ==========");
      console.log("REQ USER:", req.user);
      console.log("USER ID:", userId);
      console.log("JWT ROLE:", req.user?.role);
      console.log("ALLOWED ROLES:", allowedRolesArray);

      if (!userId) {
        return res.status(401).json({
          error: "Invalid token payload: User ID missing.",
        });
      }

      const { rows } = await pool.query(
        `
        SELECT id, username, user_role
        FROM users
        WHERE id = $1
        `,
        [userId]
      );

      console.log("DATABASE USER:", rows[0]);

      if (!rows || rows.length === 0) {
        return res.status(404).json({
          error: "User not found in database",
        });
      }

      const globalRole = rows[0].user_role;

      console.log("DATABASE ROLE:", globalRole);
      console.log(
        "ROLE MATCH:",
        allowedRolesArray.includes(globalRole)
      );

      if (!allowedRolesArray.includes(globalRole)) {
        console.log("❌ GLOBAL ROLE DENIED");

        return res.status(403).json({
          error:
            "You do not have permission to perform this account-level action.",
        });
      }

      console.log("✅ GLOBAL ROLE ALLOWED");
      console.log("======================================\n");

      next();
    } catch (error) {
      console.error("Global Authorization error:", error);

      res.status(500).json({
        error: "Server error during authorization",
      });
    }
  };
};
module.exports = { requireShopPermission, requireAnyShopPermission ,requireGlobalRole};
