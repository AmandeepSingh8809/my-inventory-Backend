const express = require("express");
const router = express.Router();
const employeeController = require("../controllers/employeeController");
const verifyToken = require("../middleware/authMiddleware");
const { requireShopPermission } = require("../middleware/authorize");

// ==========================================
// 1. STATIC ROUTES (Must go first!)
// ==========================================

// Get employees for active shop
router.get(
  "/employees",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.getShopEmployees
);

// Create employee
router.post(
  "/employees/create",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.addEmployee
);

// Get manageable shops (CRITICAL: Must be above /:id)
// Note: Make sure you actually have a getManageableShops function in your employeeController!
router.get(
  "/employees/manageable-shops",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.getManageableShops 
);

// ==========================================
// 2. DYNAMIC ROUTES (Must go last!)
// ==========================================

// Get one employee
router.get(
  "/employees/:id",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.getEmployeeDetails
);

// Update employee
router.put(
  "/employees/:id",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.updateEmployee
);

module.exports = router;