
const express = require("express");
const router = express.Router();

const {
  login,
  register,
  verifyEmail,
  resendOtp,
  googleLogin,
  forgotPassword,
  resetPassword,
} = require("../controllers/authController");

router.post("/auth/login", login);
router.post("/auth/register", register);

router.post("/auth/verify-email", verifyEmail);
router.post("/auth/resend-otp", resendOtp);

router.post("/auth/google", googleLogin);

router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/reset-password", resetPassword);

module.exports = router;
