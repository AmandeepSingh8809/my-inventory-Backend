const pool = require("../config/db");
const bcrypt = require("bcrypt");

const {
  SHOP_PERMISSIONS,
} = require("../config/permissions");

const EmployeeModel = {
  // ============================================================
  // GET EMPLOYEES FOR ACTIVE SHOP
  // ============================================================

  getEmployeesByShopCode: async (shopCode) => {
    const query = `
      SELECT
        u.id,
        u.first_name,
        u.last_name,
        u.username,
        u.email,
        u.mobile,
        us.role,
        us.is_primary,
        s.shop_code,
        s.shop_name
      FROM user_shops us
      JOIN users u
        ON us.user_id = u.id
      JOIN shops s
        ON us.shop_id = s.id
      WHERE s.shop_code = $1
      ORDER BY u.first_name ASC;
    `;

    const result = await pool.query(query, [shopCode]);

    return result.rows;
  },

  // ============================================================
  // GET EMPLOYEE DETAILS
  // ============================================================

  getEmployeeDetails: async (employeeId, shopCode) => {
    const query = `
      SELECT
        u.id,
        u.first_name,
        u.last_name,
        u.username,
        u.email,
        u.mobile,
        COALESCE(
          json_agg(
            json_build_object(
              'shopCode', s.shop_code,
              'shopName', s.shop_name,
              'role', us.role,
              'isPrimary', us.is_primary
            )
          ) FILTER (WHERE s.id IS NOT NULL),
          '[]'
        ) AS shops
      FROM users u
      LEFT JOIN user_shops us
        ON us.user_id = u.id
      LEFT JOIN shops s
        ON s.id = us.shop_id
      WHERE u.id = $1
        AND EXISTS (
          SELECT 1
          FROM user_shops active_us
          JOIN shops active_s
            ON active_s.id = active_us.shop_id
          WHERE active_us.user_id = u.id
            AND active_s.shop_code = $2
        )
      GROUP BY u.id;
    `;

    const result = await pool.query(query, [
      employeeId,
      shopCode,
    ]);

    return result.rows[0] || null;
  },

  // ============================================================
  // ADD EMPLOYEE
  // ============================================================

  addEmployee: async ({
    firstName,
    lastName,
    username, // optional from frontend, falls back to mobile
    email,
    mobile,
    password,
    assignments, // Array of { shopCode, role }
    requesterId,
    activeShopCode,
  }) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // 1. Generate username if not provided (DB requires it to be NOT NULL and UNIQUE)
      const finalUsername = username ? username.trim().toLowerCase() : mobile.trim();

      // 2. Hash the password
      const hashedPassword = await bcrypt.hash(password, 10);

      // 3. Insert into the `users` table
      const userResult = await client.query(
        `
        INSERT INTO users 
          (first_name, last_name, username, email, mobile, password, user_role)
        VALUES 
          ($1, $2, $3, $4, $5, $6, 'user'::user_role_type)
        RETURNING id, first_name, last_name, username, email, mobile
        `,
        [
          firstName,
          lastName,
          finalUsername,
          email || null, // Handle empty strings as proper nulls
          mobile,
          hashedPassword,
        ]
      );

      const newUser = userResult.rows[0];

      // 4. Assign the user to the requested shops in `user_shops`
      for (const assignment of assignments) {
        // Find the shop's UUID using the shop_code provided by the frontend
        const shopResult = await client.query(
          `SELECT id FROM shops WHERE shop_code = $1 LIMIT 1`,
          [assignment.shopCode]
        );

        if (shopResult.rows.length === 0) {
          const error = new Error(`Shop with code ${assignment.shopCode} does not exist.`);
          error.statusCode = 404;
          throw error;
        }

        const shopId = shopResult.rows[0].id;

        // Insert into the junction table
        await client.query(
          `
          INSERT INTO user_shops (user_id, shop_id, role)
          VALUES ($1, $2, $3)
          `,
          [newUser.id, shopId, assignment.role]
        );
      }

      await client.query("COMMIT");
      return newUser;

    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  // ============================================================
  // UPDATE EMPLOYEE
  // ============================================================

  updateEmployee: async ({
    employeeId,
    firstName,
    lastName,
    email,
    mobile,
    password,
    assignments,

    // SECURITY CONTEXT
    requesterId,
    activeShopCode,
  }) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // ========================================================
      // 1. BASIC SECURITY VALIDATION
      // ========================================================

      if (!requesterId) {
        const error = new Error(
          "Requester identity is missing"
        );

        error.statusCode = 401;
        throw error;
      }

      if (!activeShopCode) {
        const error = new Error(
          "Active shop is required"
        );

        error.statusCode = 400;
        throw error;
      }

      if (!Array.isArray(assignments)) {
        const error = new Error(
          "Assignments must be an array"
        );

        error.statusCode = 400;
        throw error;
      }

      // ========================================================
      // 2. PREVENT DUPLICATE SHOP ASSIGNMENTS
      // ========================================================

      const requestedShopCodes = assignments.map(
        (assignment) => assignment.shopCode
      );

      const uniqueShopCodes = [
        ...new Set(requestedShopCodes),
      ];

      if (
        uniqueShopCodes.length !==
        requestedShopCodes.length
      ) {
        const error = new Error(
          "Duplicate shop assignments are not allowed"
        );

        error.statusCode = 400;
        throw error;
      }

      // ========================================================
      // 3. VERIFY EMPLOYEE BELONGS TO ACTIVE SHOP
      // ========================================================

      const employeeShopResult = await client.query(
        `
        SELECT
          us.shop_id,
          s.shop_code
        FROM user_shops us
        JOIN shops s
          ON s.id = us.shop_id
        WHERE us.user_id = $1
          AND s.shop_code = $2
        LIMIT 1
        `,
        [
          employeeId,
          activeShopCode,
        ]
      );

      if (employeeShopResult.rows.length === 0) {
        const error = new Error(
          "Employee does not belong to the active shop"
        );

        error.statusCode = 403;
        throw error;
      }

      // ========================================================
      // 4. FIND SHOP ROLES THAT HAVE manage_employees
      // ========================================================

      const manageableRoles = Object.entries(
        SHOP_PERMISSIONS
      )
        .filter(
          ([role, permissions]) =>
            permissions.includes("manage_employees")
        )
        .map(([role]) => role);

      // ========================================================
      // 5. FIND ALL SHOPS REQUESTER CAN MANAGE
      //
      // Owner:
      //     s.owner_id = requesterId
      //
      // Employee:
      //     Their shop role contains manage_employees
      // ========================================================

      const manageableShopsResult =
        await client.query(
          `
          SELECT DISTINCT
            s.id,
            s.shop_code
          FROM shops s
          LEFT JOIN user_shops us
            ON us.shop_id = s.id
           AND us.user_id = $1
          WHERE
            s.owner_id = $1
            OR us.role = ANY($2::text[])
          `,
          [
            requesterId,
            manageableRoles,
          ]
        );

      const manageableShops =
        manageableShopsResult.rows;

      const manageableShopCodes =
        manageableShops.map(
          (shop) => shop.shop_code
        );

      // ========================================================
      // 6. VERIFY EVERY REQUESTED SHOP
      // ========================================================

      const unauthorizedShops =
        uniqueShopCodes.filter(
          (shopCode) =>
            !manageableShopCodes.includes(shopCode)
        );

      if (unauthorizedShops.length > 0) {
        const error = new Error(
          `You do not have permission to manage these shops: ${unauthorizedShops.join(
            ", "
          )}`
        );

        error.statusCode = 403;
        error.unauthorizedShops =
          unauthorizedShops;

        throw error;
      }

      // ========================================================
      // 7. VERIFY ALL REQUESTED SHOP CODES EXIST
      // ========================================================

      if (uniqueShopCodes.length > 0) {
        const shopExistenceResult =
          await client.query(
            `
            SELECT shop_code
            FROM shops
            WHERE shop_code = ANY($1::text[])
            `,
            [uniqueShopCodes]
          );

        const existingShopCodes =
          shopExistenceResult.rows.map(
            (row) => row.shop_code
          );

        const missingShops =
          uniqueShopCodes.filter(
            (shopCode) =>
              !existingShopCodes.includes(shopCode)
          );

        if (missingShops.length > 0) {
          const error = new Error(
            `These shops do not exist: ${missingShops.join(
              ", "
            )}`
          );

          error.statusCode = 400;
          error.missingShops = missingShops;

          throw error;
        }
      }

      // ========================================================
      // 8. UPDATE USER INFORMATION
      // ========================================================

      if (password && password.trim()) {
        const hashedPassword =
          await bcrypt.hash(
            password.trim(),
            10
          );

        await client.query(
          `
          UPDATE users
          SET
            first_name = $1,
            last_name = $2,
            email = $3,
            mobile = $4,
            password = $5
          WHERE id = $6
          `,
          [
            firstName,
            lastName,
            email,
            mobile,
            hashedPassword,
            employeeId,
          ]
        );
      } else {
        await client.query(
          `
          UPDATE users
          SET
            first_name = $1,
            last_name = $2,
            email = $3,
            mobile = $4
          WHERE id = $5
          `,
          [
            firstName,
            lastName,
            email,
            mobile,
            employeeId,
          ]
        );
      }

      // ========================================================
      // 9. REMOVE EXISTING ACCESS ONLY FROM SHOPS
      //    REQUESTER IS ALLOWED TO MANAGE
      // ========================================================

      const manageableShopIds =
        manageableShops.map(
          (shop) => shop.id
        );

      if (manageableShopIds.length > 0) {
        await client.query(
          `
          DELETE FROM user_shops
          WHERE user_id = $1
            AND shop_id = ANY($2::uuid[])
          `,
          [
            employeeId,
            manageableShopIds,
          ]
        );
      }

      // ========================================================
      // 10. ADD NEW SHOP ASSIGNMENTS
      // ========================================================

      for (const assignment of assignments) {
        const shopResult =
          await client.query(
            `
            SELECT id
            FROM shops
            WHERE shop_code = $1
            `,
            [assignment.shopCode]
          );

        if (
          shopResult.rows.length === 0
        ) {
          const error = new Error(
            `Shop ${assignment.shopCode} does not exist`
          );

          error.statusCode = 400;

          throw error;
        }

        const shopId =
          shopResult.rows[0].id;

        await client.query(
          `
          INSERT INTO user_shops
            (
              user_id,
              shop_id,
              role
            )
          VALUES
            ($1, $2, $3)
          ON CONFLICT (user_id, shop_id)
          DO UPDATE SET
            role = EXCLUDED.role
          `,
          [
            employeeId,
            shopId,
            assignment.role,
          ]
        );
      }

      // ========================================================
      // 11. COMMIT
      // ========================================================

      await client.query("COMMIT");

      return {
        id: employeeId,
        firstName,
        lastName,
        email,
        mobile,
        assignments,
      };

    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },
};

module.exports = EmployeeModel;