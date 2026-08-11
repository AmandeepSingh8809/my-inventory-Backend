const pool = require('../config/db');
const bcrypt = require('bcrypt');
const EmployeeModel = require('../models/employeeModel');

const getShopEmployees = async (req, res) => {
  try {
    const shopCode = req.user?.shopCode;

    if (!shopCode) {
      return res.status(400).json({
        error: "No active shop selected"
      });
    }

    const employees = await EmployeeModel.getEmployeesByShopCode(shopCode);

    res.status(200).json(employees);

  } catch (error) {
    console.error("Get employees error:", error);

    res.status(500).json({
      error: "Server error fetching employees"
    });
  }
};


const getEmployeeDetails = async (req, res) => {
  try {
    const employeeId = req.params.id;
    const shopCode = req.user?.shopCode;

    const employee =
      await EmployeeModel.getEmployeeDetails(employeeId, shopCode);

    if (!employee) {
      return res.status(404).json({
        error: "Employee not found"
      });
    }

    res.status(200).json(employee);

  } catch (error) {
    console.error("Get employee details error:", error);

    res.status(500).json({
      error: "Failed to fetch employee"
    });
  }
};


const updateEmployee = async (req, res) => {
  try {
    const employeeId = req.params.id;

    const {
      firstName,
      lastName,
      email,
      mobile,
      password,
      assignments
    } = req.body;

    /*
      assignments example:

      [
        {
          shopCode: "SHOP_BFF240",
          role: "Salesman"
        },
        {
          shopCode: "SHOP_ABC123",
          role: "Stockist"
        }
      ]
    */

    if (!Array.isArray(assignments)) {
      return res.status(400).json({
        error: "assignments must be an array"
      });
    }

    const allowedRoles = [
      'Manager',
      'Salesman',
      'Stockist'
    ];

    for (const assignment of assignments) {
      if (!assignment.shopCode || !assignment.role) {
        return res.status(400).json({
          error: "Each shop assignment requires shopCode and role"
        });
      }

      if (!allowedRoles.includes(assignment.role)) {
        return res.status(400).json({
          error:
            `Invalid shop role. Allowed roles: ${allowedRoles.join(", ")}`
        });
      }
    }

    const updatedEmployee =
      await EmployeeModel.updateEmployee({
        employeeId,
        firstName,
        lastName,
        email,
        mobile,
        password,
        assignments
      });

    res.status(200).json({
      message: "Employee updated successfully",
      employee: updatedEmployee
    });

  } catch (error) {
    console.error("Update employee error:", error);

    res.status(500).json({
      error: "Failed to update employee"
    });
  }
};


module.exports = {
  getShopEmployees,
  getEmployeeDetails,
  updateEmployee
};