
const pool = require("../config/db");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const OTP_EXPIRY_MINUTES = 10;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;

const emailTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: String(process.env.SMTP_SECURE).toLowerCase() === "true",
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

const hashOtp = (otp) =>
  crypto
    .createHash("sha256")
    .update(`${otp}:${process.env.JWT_SECRET}`)
    .digest("hex");

const createToken = (user) => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured");
  }

  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.user_role,
      shopCode: user.shop_code || null,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
};

const publicUser = (user) => ({
  id: user.id,
  firstName: user.first_name,
  lastName: user.last_name,
  username: user.username,
  email: user.email,
  mobile: user.mobile,
  role: user.user_role,
  shopCode: user.shop_code || null,
});

const sendEmailOtp = async (email, purpose) => {
  const recent = await pool.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE created_at > NOW() - INTERVAL '1 hour'
       )::int AS hourly_count,
       MAX(created_at) AS last_sent
     FROM email_otps
     WHERE email = $1 AND purpose = $2`,
    [email, purpose]
  );

  const stats = recent.rows[0];

  if (Number(stats.hourly_count) >= OTP_MAX_PER_HOUR) {
    const error = new Error("OTP sending limit reached. Try again later.");
    error.statusCode = 429;
    throw error;
  }

  if (
    stats.last_sent &&
    Date.now() - new Date(stats.last_sent).getTime() <
      OTP_RESEND_SECONDS * 1000
  ) {
    const error = new Error("Please wait before requesting another OTP.");
    error.statusCode = 429;
    throw error;
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(otp);

  const inserted = await pool.query(
    `INSERT INTO email_otps
       (email, purpose, otp_hash, expires_at)
     VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 minute'))
     RETURNING id`,
    [email, purpose, otpHash, OTP_EXPIRY_MINUTES]
  );

  try {
    await emailTransporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: email,
      subject:
        purpose === "registration"
          ? "Verify your email address"
          : "Password reset OTP",
      text:
        `Your OTP is ${otp}. ` +
        `It expires in ${OTP_EXPIRY_MINUTES} minutes. ` +
        "Do not share this code with anyone.",
    });
  } catch (error) {
    await pool.query("DELETE FROM email_otps WHERE id = $1", [
      inserted.rows[0].id,
    ]);
    throw error;
  }
};

const consumeOtp = async (email, purpose, otp) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT id, otp_hash, attempts
       FROM email_otps
       WHERE email = $1
         AND purpose = $2
         AND consumed_at IS NULL
         AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [email, purpose]
    );

    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return { success: false, message: "Invalid or expired OTP" };
    }

    const record = result.rows[0];

    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      await client.query("ROLLBACK");
      return {
        success: false,
        message: "Too many incorrect attempts. Request a new OTP.",
      };
    }

    const suppliedHash = hashOtp(String(otp).trim());
    const storedBuffer = Buffer.from(record.otp_hash, "hex");
    const suppliedBuffer = Buffer.from(suppliedHash, "hex");

    const matches =
      storedBuffer.length === suppliedBuffer.length &&
      crypto.timingSafeEqual(storedBuffer, suppliedBuffer);

    if (!matches) {
      await client.query(
        "UPDATE email_otps SET attempts = attempts + 1 WHERE id = $1",
        [record.id]
      );
      await client.query("COMMIT");

      return { success: false, message: "Invalid or expired OTP" };
    }

    await client.query(
      "UPDATE email_otps SET consumed_at = NOW() WHERE id = $1",
      [record.id]
    );

    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

// ============================================================
// LOGIN
// ============================================================

const login = async (req, res) => {
  const username = String(req.body.username || "").trim().toLowerCase();
  const password = req.body.password;

  if (!username) {
    return res.status(400).json({ error: "Username is required" });
  }

  if (!password) {
    return res.status(400).json({ error: "Password is required" });
  }

  try {
    const result = await pool.query(
      `SELECT
         id, first_name, last_name, username, email, mobile,
         password, user_role, shop_code, is_email_verified
       FROM users
       WHERE username = $1
       LIMIT 1`,
      [username]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Invalid username or password",
      });
    }

    const user = result.rows[0];

    if (!user.password) {
      return res.status(401).json({
        error: "This account uses Google sign-in. Please sign in with Google.",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        error: "Invalid username or password",
      });
    }

    if (user.is_email_verified === false) {
      return res.status(403).json({
        error: "Please verify your email before logging in.",
        code: "EMAIL_NOT_VERIFIED",
        email: user.email,
      });
    }

    const token = createToken(user);

    return res.status(200).json({
      message: "Login successful",
      token,
      user: publicUser(user),
    });
  } catch (error) {
    console.error("Login Error:", error);
    return res.status(500).json({
      error: "Server error during login",
    });
  }
};

// ============================================================
// REGISTER - CREATE ACCOUNT AND SEND OTP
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

  if (!String(firstName || "").trim()) {
    return res.status(400).json({ error: "First name is required" });
  }

  if (!String(lastName || "").trim()) {
    return res.status(400).json({ error: "Last name is required" });
  }

  if (!String(username || "").trim()) {
    return res.status(400).json({ error: "Username is required" });
  }

  if (!normalizeEmail(email)) {
    return res.status(400).json({ error: "Email is required" });
  }

  if (!String(mobile || "").trim()) {
    return res.status(400).json({ error: "Mobile number is required" });
  }

  if (!password || password.length < 6) {
    return res.status(400).json({
      error: "Password must be at least 6 characters",
    });
  }

  const cleanFirstName = firstName.trim();
  const cleanLastName = lastName.trim();
  const cleanUsername = username.trim().toLowerCase();
  const cleanEmail = normalizeEmail(email);
  const cleanMobile = mobile.trim();

  try {
    const existing = await pool.query(
      `SELECT id FROM users
       WHERE username = $1 OR email = $2
       LIMIT 1`,
      [cleanUsername, cleanEmail]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        error: "Username or email already taken",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const result = await pool.query(
      `INSERT INTO users
         (first_name, last_name, username, email, mobile,
          password, user_role, is_email_verified)
       VALUES ($1, $2, $3, $4, $5, $6, 'owner', FALSE)
       RETURNING id, first_name, last_name, username, email,
                 mobile, user_role`,
      [
        cleanFirstName,
        cleanLastName,
        cleanUsername,
        cleanEmail,
        cleanMobile,
        hashedPassword,
      ]
    );

    try {
      await sendEmailOtp(cleanEmail, "registration");
    } catch (mailError) {
      console.error("Registration OTP email error:", mailError);
      return res.status(503).json({
        message: "Account created, but the verification email could not be sent.",
        code: "OTP_EMAIL_FAILED",
        email: cleanEmail,
      });
    }

    return res.status(201).json({
      message: "Account created. Check your email for the verification OTP.",
      requiresEmailVerification: true,
      email: cleanEmail,
      user: publicUser(result.rows[0]),
    });
  } catch (error) {
    console.error("Registration Error:", error);

    if (error.code === "23505") {
      return res.status(409).json({
        error: "Username or email already exists",
      });
    }

    return res.status(500).json({
      error: "Server error during registration",
    });
  }
};

// ============================================================
// VERIFY REGISTRATION EMAIL
// ============================================================

const verifyEmail = async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const otp = String(req.body.otp || "").trim();

  if (!email || !otp) {
    return res.status(400).json({
      error: "Email and OTP are required",
    });
  }

  try {
    const userResult = await pool.query(
      `SELECT id FROM users WHERE email = $1 LIMIT 1`,
      [email]
    );

    if (!userResult.rows.length) {
      return res.status(400).json({ error: "Invalid or expired OTP" });
    }

    const verification = await consumeOtp(email, "registration", otp);

    if (!verification.success) {
      return res.status(400).json({ error: verification.message });
    }

    await pool.query(
      `UPDATE users
       SET is_email_verified = TRUE
       WHERE email = $1`,
      [email]
    );

    return res.status(200).json({
      message: "Email verified successfully. You can now log in.",
    });
  } catch (error) {
    console.error("Email Verification Error:", error);
    return res.status(500).json({ error: "Email verification failed" });
  }
};

// ============================================================
// RESEND REGISTRATION OTP
// ============================================================

const resendOtp = async (req, res) => {
  const email = normalizeEmail(req.body.email);

  if (!email) {
    return res.status(400).json({ error: "Email is required" });
  }

  try {
    const result = await pool.query(
      `SELECT is_email_verified FROM users WHERE email = $1`,
      [email]
    );

    if (!result.rows.length || result.rows[0].is_email_verified) {
      return res.status(400).json({
        error: "No pending email verification was found.",
      });
    }

    await sendEmailOtp(email, "registration");

    return res.status(200).json({
      message: "A new verification OTP has been sent.",
    });
  } catch (error) {
    console.error("Resend OTP Error:", error);
    return res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : "Could not send OTP",
    });
  }
};

// ============================================================
// GOOGLE SIGN-IN
// Frontend sends the Google ID token as idToken.
// ============================================================

const googleLogin = async (req, res) => {
  const idToken = req.body.idToken;

  if (!idToken) {
    return res.status(400).json({ error: "Google ID token is required" });
  }

  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(500).json({
      error: "Google sign-in is not configured",
    });
  }

  try {
    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();

    if (!payload || !payload.email || payload.email_verified !== true) {
      return res.status(401).json({
        error: "Google account email is not verified",
      });
    }

    const email = normalizeEmail(payload.email);
    let result = await pool.query(
      `SELECT id, first_name, last_name, username, email, mobile,
              user_role, shop_code, google_id, is_email_verified
       FROM users
       WHERE email = $1 OR google_id = $2
       LIMIT 1`,
      [email, payload.sub]
    );

    let user;

    if (result.rows.length) {
      user = result.rows[0];

      if (user.google_id && user.google_id !== payload.sub) {
        return res.status(409).json({
          error: "This email is already linked to another Google account.",
        });
      }

      await pool.query(
        `UPDATE users
         SET google_id = COALESCE(google_id, $1),
             is_email_verified = TRUE
         WHERE id = $2`,
        [payload.sub, user.id]
      );

      user.google_id = payload.sub;
      user.is_email_verified = true;
    } else {
      const baseUsername =
        String(email.split("@")[0])
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, "")
          .slice(0, 35) || "googleuser";

      const username = `${baseUsername}_${crypto.randomBytes(3).toString("hex")}`;

      result = await pool.query(
        `INSERT INTO users
           (first_name, last_name, username, email, google_id,
            password, user_role, is_email_verified)
         VALUES ($1, $2, $3, $4, $5, NULL, 'owner', TRUE)
         RETURNING id, first_name, last_name, username, email,
                   mobile, user_role, shop_code, is_email_verified`,
        [
          payload.given_name || payload.name || "Google",
          payload.family_name || "",
          username,
          email,
          payload.sub,
        ]
      );

      user = result.rows[0];
    }

    const token = createToken(user);

    return res.status(200).json({
      message: "Google sign-in successful",
      token,
      user: publicUser(user),
    });
  } catch (error) {
    console.error("Google Login Error:", error);

    if (error.code === "23505") {
      return res.status(409).json({
        error: "This Google account could not be linked. Please contact support.",
      });
    }

    return res.status(401).json({
      error: "Google authentication failed",
    });
  }
};

// ============================================================
// FORGOT PASSWORD - SEND OTP
// ============================================================

const forgotPassword = async (req, res) => {
  const email = normalizeEmail(req.body.email);

  if (!email) {
    return res.status(400).json({ error: "Email is required" });
  }

  try {
    const result = await pool.query(
      `SELECT id FROM users WHERE email = $1 LIMIT 1`,
      [email]
    );

    // Do not reveal whether an email exists.
    if (result.rows.length) {
      try {
        await sendEmailOtp(email, "password_reset");
      } catch (mailError) {
        console.error("Password reset email error:", mailError);
      }
    }

    return res.status(200).json({
      message: "If the account exists, a password reset OTP will be sent.",
    });
  } catch (error) {
    console.error("Forgot Password Error:", error);
    return res.status(500).json({
      error: "Could not process password reset request",
    });
  }
};

// ============================================================
// RESET PASSWORD - VERIFY OTP AND SAVE NEW PASSWORD
// ============================================================

const resetPassword = async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const otp = String(req.body.otp || "").trim();
  const newPassword = req.body.newPassword;

  if (!email || !otp || !newPassword) {
    return res.status(400).json({
      error: "Email, OTP and new password are required",
    });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({
      error: "Password must be at least 6 characters",
    });
  }

  try {
    const userResult = await pool.query(
      `SELECT id FROM users WHERE email = $1 LIMIT 1`,
      [email]
    );

    if (!userResult.rows.length) {
      return res.status(400).json({ error: "Invalid or expired OTP" });
    }

    const verification = await consumeOtp(email, "password_reset", otp);

    if (!verification.success) {
      return res.status(400).json({ error: verification.message });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await pool.query(
      `UPDATE users SET password = $1 WHERE email = $2`,
      [hashedPassword, email]
    );

    return res.status(200).json({
      message: "Password reset successfully. Please log in again.",
    });
  } catch (error) {
    console.error("Reset Password Error:", error);
    return res.status(500).json({
      error: "Could not reset password",
    });
  }
};

module.exports = {
  login,
  register,
  verifyEmail,
  resendOtp,
  googleLogin,
  forgotPassword,
  resetPassword,
};
