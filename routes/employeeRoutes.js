const express = require("express");

const router = express.Router();

const employeeController = require("../controllers/employeeController");
const verifyToken = require("../middleware/authMiddleware");
const { requireShopPermission } = require("../middleware/authorize");

// Get employees for active shop
router.get(
  "/employees",
  verifyToken,
  requireShopPermission("manage_employees"),
  employeeController.getShopEmployees
);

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