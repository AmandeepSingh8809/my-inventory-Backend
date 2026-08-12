const pool = require("../config/db");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

// ============================================================
// LOGIN
// ============================================================

const login = async (req, res) => {
  const { username, password } = req.body;

  try {
    // ========================================================
    // VALIDATION
    // ========================================================

    if (!username || !username.trim()) {
      return res.status(400).json({
        error: "Username is required",
      });
    }

    if (!password) {
      return res.status(400).json({
        error: "Password is required",
      });
    }

    // ========================================================
    // FIND USER
    // ========================================================

    const result = await pool.query(
      `
      SELECT
        id,
        first_name,
        last_name,
        username,
        email,
        mobile,
        password,
        user_role,
        shop_code
      FROM users
      WHERE username = $1
      LIMIT 1
      `,
      [username.trim().toLowerCase()]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: "Invalid username or password",
      });
    }

    const user = result.rows[0];

    // ========================================================
    // CHECK PASSWORD
    // ========================================================

    const isMatch = await bcrypt.compare(
      password,
      user.password
    );

    if (!isMatch) {
      return res.status(401).json({
        error: "Invalid username or password",
      });
    }

    // ========================================================
    // JWT SECRET
    // ========================================================

    if (!process.env.JWT_SECRET) {
      console.error(
        "FATAL ERROR: JWT_SECRET is not defined."
      );

      return res.status(500).json({
        error: "Internal server configuration error",
      });
    }

    // ========================================================
    // CREATE JWT
    // ========================================================

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,

        // Global role
        role: user.user_role,

        // Existing/default shop code if present
        shopCode: user.shop_code || null,
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "7d",
      }
    );

    // ========================================================
    // RESPONSE
    // ========================================================

    return res.status(200).json({
      message: "Login successful",

      token,

      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        username: user.username,
        email: user.email,
        mobile: user.mobile,

        // Global role
        role: user.user_role,

        // Existing/default shop
        shopCode: user.shop_code || null,
      },
    });
  } catch (error) {
    console.error("Login Error:", error);

    return res.status(500).json({
      error: "Server error during login",
    });
  }
};

// ============================================================
// REGISTER
// ============================================================

const register = async (req, res) => {
  const {
    firstName,
    lastName,
    username,
    email,
    mobile,
    password,
  } = req.body;

  // ==========================================================
  // VALIDATION BEFORE CONNECTING TO DATABASE
  // ==========================================================

  if (!firstName || !firstName.trim()) {
    return res.status(400).json({
      error: "First name is required",
    });
  }

  if (!lastName || !lastName.trim()) {
    return res.status(400).json({
      error: "Last name is required",
    });
  }

  if (!username || !username.trim()) {
    return res.status(400).json({
      error: "Username is required",
    });
  }

  if (!email || !email.trim()) {
    return res.status(400).json({
      error: "Email is required",
    });
  }

  if (!mobile || !mobile.trim()) {
    return res.status(400).json({
      error: "Mobile number is required",
    });
  }

  if (!password) {
    return res.status(400).json({
      error: "Password is required",
    });
  }

  if (password.length < 6) {
    return res.status(400).json({
      error: "Password must be at least 6 characters",
    });
  }

  const cleanFirstName = firstName.trim();
  const cleanLastName = lastName.trim();
  const cleanUsername = username.trim().toLowerCase();
  const cleanEmail = email.trim().toLowerCase();
  const cleanMobile = mobile.trim();

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // ========================================================
    // CHECK EXISTING USER
    // ========================================================

    const userCheck = await client.query(
      `
      SELECT id
      FROM users
      WHERE username = $1
         OR email = $2
      LIMIT 1
      `,
      [
        cleanUsername,
        cleanEmail,
      ]
    );

    if (userCheck.rows.length > 0) {
      await client.query("ROLLBACK");

      return res.status(409).json({
        error: "Username or email already taken",
      });
    }

    // ========================================================
    // HASH PASSWORD
    // ========================================================

    const hashedPassword =
      await bcrypt.hash(password, 10);

    // ========================================================
    // CREATE OWNER
    //
    // Public registration creates an OWNER.
    //
    // It does NOT create:
    // Manager
    // Salesman
    // Stockist
    //
    // Those roles belong to user_shops.
    // ========================================================

    const result = await client.query(
      `
      INSERT INTO users
        (
          first_name,
          last_name,
          username,
          email,
          mobile,
          password,
          user_role
        )
      VALUES
        ($1, $2, $3, $4, $5, $6, $7)
      RETURNING
        id,
        first_name,
        last_name,
        username,
        email,
        mobile,
        user_role
      `,
      [
        cleanFirstName,
        cleanLastName,
        cleanUsername,
        cleanEmail,
        cleanMobile,
        hashedPassword,
        "owner",
      ]
    );

    const newUser = result.rows[0];

    // ========================================================
    // COMMIT
    // ========================================================

    await client.query("COMMIT");

    return res.status(201).json({
      message:
        "Account created successfully! You can now log in and create a store.",

      user: {
        id: newUser.id,
        firstName: newUser.first_name,
        lastName: newUser.last_name,
        username: newUser.username,
        email: newUser.email,
        mobile: newUser.mobile,
        role: newUser.user_role,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");

    console.error(
      "Registration Error:",
      error
    );

    // ========================================================
    // POSTGRES UNIQUE CONSTRAINT
    // ========================================================

    if (error.code === "23505") {
      return res.status(409).json({
        error: "Username or email already exists",
      });
    }

    return res.status(500).json({
      error: "Server error during registration",
    });
  } finally {
    client.release();
  }
};

// ============================================================
// EXPORT
// ============================================================

module.exports = {
  login,
  register,
};