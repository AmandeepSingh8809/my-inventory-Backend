const pool = require("../config/db.js");
const productModel = require('../models/productModel.js');

const fetchAllProducts = async (req, res) => {
  try {
    const shopCode = req.user?.shopCode;
    
    // 🔥 FIX: Extract limit and offset from query for actual pagination
    const limit = parseInt(req.query.limit) || 20;
    const offset = parseInt(req.query.offset) || 0;

    const products = await productModel.fetchAllProduct(shopCode, limit, offset);
    res.json(products);
  } catch (error) {
    console.error("Error in fetchAllProducts:", error);
    res.status(500).json({ error: "Failed to fetch products" });
  }
};

const addProduct = async (req, res) => {
  try {
    const shopCode = req.user?.shopCode;
    const userId = req.user?.id || req.user?.userId;

    if (!shopCode) {
      return res.status(400).json({
        error: "No active shop selected."
      });
    }

    if (!userId) {
      return res.status(401).json({
        error: "User ID missing from token."
      });
    }

    const {
      code,
      name,
      price,
      costPrice,
      quantity,
      unit_id,
      supplier,
      invoiceNumber,
      cartonCode,
      cartonMultiplier
    } = req.body;

    // Validate required fields
    if (!code || !name || !price || !quantity || !unit_id) {
      return res.status(400).json({
        error: "code, name, price, quantity and unit_id are required."
      });
    }

    // Parse serials
    let serialsArray = [];

    if (req.body.serials) {
      try {
        serialsArray =
          typeof req.body.serials === "string"
            ? JSON.parse(req.body.serials)
            : req.body.serials;

        if (!Array.isArray(serialsArray)) {
          serialsArray = [];
        }
      } catch (error) {
        return res.status(400).json({
          error: "Invalid serials format."
        });
      }
    }

    const image_url = req.file
      ? `/uploads/${req.file.filename}`
      : null;

    const newProduct = await productModel.addProduct({
      code: code.trim(),
      name: name.trim(),
      price: Number(price),
      costPrice: costPrice ? Number(costPrice) : 0,
      quantity: Number(quantity),
      unit_id: Number(unit_id),
      supplier: supplier || "Walk-in / Unknown",
      invoiceNumber: invoiceNumber || null,
      cartonCode: cartonCode || null,
      cartonMultiplier: cartonMultiplier
        ? Number(cartonMultiplier)
        : 1,
      serials: serialsArray,
      image_url,
      shop_code: shopCode,
      user_id: userId
    });

    return res.status(201).json(newProduct);

  } catch (error) {
    console.error("ADD PRODUCT ERROR:", error);

    return res.status(500).json({
      error: "Failed to add product",
      details: process.env.NODE_ENV === "development"
        ? error.message
        : undefined
    });
  }
};

const searchProducts = async (req, res) => {
  try {
    // 🚨 UPGRADED: Grab the shopCode from the verified JWT token
    const shopCode = req.user?.shopCode;
    
    // 🚨 UPGRADED: Inject the shopCode into the query filters before sending to the model
    const filters = { ...req.query, shopCode };

    const products = await productModel.searchProducts(filters);
    res.json(products);
  } catch (error) {
    console.error("Search error:", error);
    res.status(500).json({ error: "Failed to search products" });
  }
};

module.exports = {
  fetchAllProducts,
  addProduct,
  searchProducts,
};