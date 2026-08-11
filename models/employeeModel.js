const pool = require("../config/db");
const bcrypt = require("bcrypt");

const EmployeeModel = {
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

    const result = await pool.query(query, [employeeId, shopCode]);

    return result.rows[0] || null;
  },

  updateEmployee: async ({
    employeeId,
    firstName,
    lastName,
    email,
    mobile,
    password,
    assignments,
  }) => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // -------------------------
      // Update user information
      // -------------------------

      if (password && password.trim()) {
        const hashedPassword = await bcrypt.hash(password.trim(), 10);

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
          [firstName, lastName, email, mobile, hashedPassword, employeeId],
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
          [firstName, lastName, email, mobile, employeeId],
        );
      }

      // -------------------------
      // Remove existing shop access
      // -------------------------

      await client.query(
        `
        DELETE FROM user_shops
        WHERE user_id = $1
        `,
        [employeeId],
      );

      // -------------------------
      // Add new shop access
      // -------------------------

      for (const assignment of assignments) {
        const shopResult = await client.query(
          `
          SELECT id
          FROM shops
          WHERE shop_code = $1
          `,
          [assignment.shopCode],
        );

        if (shopResult.rows.length === 0) {
          throw new Error(`Shop ${assignment.shopCode} does not exist`);
        }

        const shopId = shopResult.rows[0].id;

        await client.query(
          `
          INSERT INTO user_shops
            (user_id, shop_id, role)
          VALUES
            ($1, $2, $3)
          ON CONFLICT (user_id, shop_id)
          DO UPDATE SET role = EXCLUDED.role
          `,
          [employeeId, shopId, assignment.role],
        );
      }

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