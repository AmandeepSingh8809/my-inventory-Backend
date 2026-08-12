const jwt = require("jsonwebtoken");
const pool = require("../config/db.js");

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers["authorization"];

    if (!authHeader) {
      return res.status(403).json({
        error: "No token provided"
      });
    }

    const parts = authHeader.split(" ");

    if (parts.length !== 2 || parts[0] !== "Bearer") {
      return res.status(403).json({
        error: "Invalid authorization header"
      });
    }

    const token = parts[1];

    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || "super_secret_inventory_key"
    );

    req.user = decoded;

    console.log("Authenticated user:", decoded);

    // -----------------------------------------
    // ACTIVE SHOP CHECK
    // -----------------------------------------

    const rawShopCode = req.headers["x-shop-code"];

    const activeShopCode =
      rawShopCode &&
      rawShopCode !== "null" &&
      rawShopCode !== "undefined" &&
      rawShopCode.trim() !== ""
        ? rawShopCode.trim()
        : null;

    // Only perform shop validation when an actual
    // shop code was supplied.
    if (activeShopCode) {
      const result = await pool.query(
        `
        SELECT s.id, s.shop_code
        FROM shops s
        LEFT JOIN user_shops us
          ON us.shop_id = s.id
          AND us.user_id = $1
        WHERE s.shop_code = $2
          AND (
            s.owner_id = $1
            OR us.user_id = $1
          )
        `,
        [decoded.id, activeShopCode]
      );

      if (result.rows.length === 0) {
        return res.status(403).json({
          error: "You do not have access to this shop."
        });
      }

      req.user.shopCode = activeShopCode;

      console.log(
        `User ${decoded.id} authenticated for shop ${activeShopCode}`
      );
    }

    next();

  } catch (error) {
    console.error("Authentication error:", error);

    if (error.name === "JsonWebTokenError") {
      return res.status(401).json({
        error: "Unauthorized - Invalid token"
      });
    }

    if (error.name === "TokenExpiredError") {
      return res.status(401).json({
        error: "Unauthorized - Token expired"
      });
    }

    return res.status(500).json({
      error: "Authentication server error"
    });
  }
};

module.exports = verifyToken;