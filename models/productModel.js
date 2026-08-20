const pool = require("../config/db.js");
const crypto = require("crypto"); // Built-in Node.js module to generate IDs

const fetchAllProduct = async (shopCode, limit = 20, offset = 0) => {
  const result = await pool.query(
    `SELECT 
        p.*, 
        u.name AS unit_name 
     FROM product p
     LEFT JOIN unit u ON p.unit_id = u.id
     WHERE p.shop_code = $1
     ORDER BY p.id DESC 
     LIMIT $2 OFFSET $3;`,
    [shopCode, limit, offset]
  );
  return result.rows;  
};

const searchProducts = async (filters) => {
  const { query, category, minPrice, maxPrice, inStockOnly, shopCode } = filters;
  const cleanQuery = query ? query.trim() : '';
  
  let sql = `
    SELECT p.*, u.name AS unit_name,
           CASE WHEN p.carton_code = $1 THEN p.carton_multiplier ELSE 1 END AS scan_qty,
           ps.serial_number AS scanned_serial 
    FROM product p
    LEFT JOIN unit u ON p.unit_id = u.id
    LEFT JOIN product_serial ps ON ps.product_id = p.id AND ps.serial_number = $1
    WHERE p.shop_code = $2
  `;

  const params = [cleanQuery, shopCode];
  let paramIdx = 3; 

  if (cleanQuery) {
    sql += ` AND (
      p.code::text ILIKE $${paramIdx} OR 
      p.carton_code::text ILIKE $${paramIdx} OR 
      ps.serial_number::text ILIKE $${paramIdx} OR 
      p.name ILIKE $${paramIdx}
    )`;
    params.push(`%${cleanQuery}%`);
    paramIdx += 1;
  }

  if (category && category !== 'All') {
    sql += ` AND p.category = $${paramIdx}`;
    params.push(category);
    paramIdx++;
  }

  if (minPrice) {
    sql += ` AND p.price >= $${paramIdx}`;
    params.push(Number(minPrice));
    paramIdx++;
  }

  if (maxPrice) {
    sql += ` AND p.price <= $${paramIdx}`;
    params.push(Number(maxPrice));
    paramIdx++;
  }

  if (inStockOnly === 'true') {
    sql += ` AND p.quantity > 0`;
  }

  sql += ` ORDER BY p.name ASC LIMIT 50;`;

  const result = await pool.query(sql, params);
  return result.rows;
};

const addProduct = async ({ 
  code, name, price, costPrice, quantity, unit_id, 
  supplier = 'Walk-in / Unknown', invoiceNumber = null,
  cartonCode = null, cartonMultiplier = 1,
  serials = [],
  image_url = null,
  shop_code,
  user_id // 🔥 Received from the controller
}) => {
  const client = await pool.connect();

  const cleanCartonCode = cartonCode && cartonCode.trim() !== '' ? cartonCode.trim() : null;
  const cleanMultiplier = cartonMultiplier ? parseInt(cartonMultiplier) : 1;

  try {
    await client.query('BEGIN');
    let currentProduct;

    const checkResult = await client.query(
      `SELECT * FROM product 
       WHERE (code = $1 OR (carton_code = $2 AND carton_code IS NOT NULL)) 
       AND shop_code = $3`, 
      [code, cleanCartonCode, shop_code]
    );

    if (checkResult.rows.length > 0) {
      // 🟢 EXISTING PRODUCT (Restock)
      currentProduct = checkResult.rows[0];
      const updateResult = await client.query(
        `UPDATE product 
         SET quantity = quantity + $1, 
             price = $2, 
             "costPrice" = $3,
             carton_code = COALESCE($4, carton_code),
             carton_multiplier = COALESCE($5, carton_multiplier),
             image_url = COALESCE($6, image_url),
             user_id = COALESCE($7, user_id)
         WHERE id = $8 RETURNING *;`,
        [quantity, price, costPrice, cleanCartonCode, cleanMultiplier, image_url, user_id, currentProduct.id]
      );
      currentProduct = updateResult.rows[0];
    } else {
      // 🔵 NEW PRODUCT
      const newProductId = crypto.randomUUID();
      const insertResult = await client.query(
        `INSERT INTO product (id, code, name, price, "costPrice", quantity, unit_id, carton_code, carton_multiplier, image_url, shop_code, user_id) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *;`,
        [newProductId, code, name, price, costPrice, quantity, unit_id, cleanCartonCode, cleanMultiplier, image_url, shop_code, user_id]
      );
      currentProduct = insertResult.rows[0];
    }

    if (serials && Array.isArray(serials) && serials.length > 0) {
      for (const serial of serials) {
        if (serial && serial.trim() !== '') {
          await client.query(
            `INSERT INTO product_serial (product_id, serial_number, status) 
             VALUES ($1, $2, 'IN_STOCK') 
             ON CONFLICT (serial_number) DO NOTHING;`,
            [currentProduct.id, serial.trim()]
          );
        }
      }
    }

    if (quantity > 0) {
      const totalCost = quantity * costPrice;
      await client.query(
        `INSERT INTO purchase (product_id, quantity, remaining_qty, unit_cost, total_cost, supplier, invoice_number, shop_code, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
        [currentProduct.id, quantity, quantity, costPrice, totalCost, supplier, invoiceNumber, shop_code, user_id]
      );
    }

    await client.query('COMMIT');
    return currentProduct;

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};


// UPDATE PRODUCT (Used by EditItemScreen)


const updateProduct = async ({
  productId,
  shopCode,
  userId, // 👈 Added userId for logging
  code,
  name,
  price,
  costPrice,
  quantity, // This is the new TOTAL absolute quantity
  unit_id,
  cartonCode,
  cartonMultiplier,
  image_url,
  supplier, // 👈 Added for purchase log
  invoiceNumber, // 👈 Added for purchase log
  newSerials = []
}) => {
  const client = await pool.connect();
  const cleanCartonCode = cartonCode && cartonCode.trim() !== '' ? cartonCode.trim() : null;
  const cleanMultiplier = cartonMultiplier ? parseInt(cartonMultiplier) : 1;

  try {
    await client.query('BEGIN');

    // 1. Fetch current product state to calculate stock difference
    const currentRes = await client.query(
      `SELECT quantity FROM product WHERE id = $1 AND shop_code = $2`, 
      [productId, shopCode]
    );

    if (currentRes.rows.length === 0) {
      throw new Error("Product not found or unauthorized.");
    }

    const oldQuantity = currentRes.rows[0].quantity;
    const stockAdded = quantity - oldQuantity; // Math: New Total - Old Total

    // 2. Build and execute the dynamic update query
    let updateQuery = `
      UPDATE product 
      SET code = $1, name = $2, price = $3, "costPrice" = $4, quantity = $5, 
          unit_id = $6, carton_code = $7, carton_multiplier = $8
    `;
    let params = [code, name, price, costPrice || 0, quantity, unit_id, cleanCartonCode, cleanMultiplier];
    let paramIdx = 9;

    if (image_url) {
      updateQuery += `, image_url = $${paramIdx}`;
      params.push(image_url);
      paramIdx++;
    }

    updateQuery += ` WHERE id = $${paramIdx} AND shop_code = $${paramIdx + 1} RETURNING *;`;
    params.push(productId, shopCode);

    const updateResult = await client.query(updateQuery, params);
    const updatedProduct = updateResult.rows[0];

    // 3. Insert any newly scanned serial numbers
    if (newSerials && Array.isArray(newSerials) && newSerials.length > 0) {
      for (const serial of newSerials) {
        if (serial && serial.trim() !== '') {
          await client.query(
            `INSERT INTO product_serial (product_id, serial_number, status, shop_code) 
             VALUES ($1, $2, 'IN_STOCK', $3) 
             ON CONFLICT (serial_number) DO NOTHING;`,
            [updatedProduct.id, serial.trim(), shopCode]
          );
        }
      }
    }

    // 4. 📝 LOG THE RESTOCK TO PURCHASE HISTORY
    // If the new quantity is higher than the old quantity, log the addition!
    if (stockAdded > 0) {
      const totalCost = stockAdded * (costPrice || 0);
      await client.query(
        `INSERT INTO purchase (product_id, quantity, remaining_qty, unit_cost, total_cost, supplier, invoice_number, shop_code, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
        [
          updatedProduct.id, 
          stockAdded, 
          stockAdded, 
          costPrice || 0, 
          totalCost, 
          supplier || "Walk-in / Unknown", 
          invoiceNumber || null, 
          shopCode, 
          userId
        ]
      );
    }

    await client.query('COMMIT');
    return updatedProduct;

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  fetchAllProduct,
  addProduct,
  searchProducts,
  updateProduct, // 👈 Export the new function
};