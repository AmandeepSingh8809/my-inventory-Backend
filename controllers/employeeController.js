const EmployeeModel = require("../models/employeeModel");
const pool = require("../config/db");
// ============================================================
// GET EMPLOYEES FOR ACTIVE SHOP
// ============================================================

const getShopEmployees = async (req, res) => {
  try {
    const shopCode = req.user?.shopCode;

    if (!shopCode) {
      return res.status(400).json({
        error: "No active shop selected",
      });
    }

    const employees =
      await EmployeeModel.getEmployeesByShopCode(shopCode);

    return res.status(200).json(employees);

  } catch (error) {
    console.error("Get employees error:", error);

    return res.status(500).json({
      error: "Server error fetching employees",
    });
  }
};


// ============================================================
// GET EMPLOYEE DETAILS
// ============================================================

const getEmployeeDetails = async (req, res) => {
  try {
    const employeeId = req.params.id;
    const shopCode = req.user?.shopCode;

    if (!employeeId) {
      return res.status(400).json({
        error: "Employee ID is required",
      });
    }

    if (!shopCode) {
      return res.status(400).json({
        error: "No active shop selected",
      });
    }

    const employee =
      await EmployeeModel.getEmployeeDetails(
        employeeId,
        shopCode
      );

    if (!employee) {
      return res.status(404).json({
        error: "Employee not found",
      });
    }

    return res.status(200).json(employee);

  } catch (error) {
    console.error(
      "Get employee details error:",
      error
    );

    return res.status(500).json({
      error: "Failed to fetch employee",
    });
  }
};


// ============================================================
// UPDATE EMPLOYEE
// ============================================================

const updateEmployee = async (req, res) => {
  try {
    // ========================================================
    // 1. GET REQUESTER FROM VERIFIED JWT
    // ========================================================

    const requesterId =
      req.user?.id || req.user?.userId;

    if (!requesterId) {
      return res.status(401).json({
        error: "Unauthorized. User ID is missing.",
      });
    }


    // ========================================================
    // 2. GET ACTIVE SHOP
    //
    // This MUST come from authentication/authorization.
    // Do NOT trust a shop code supplied by the frontend
    // for the security decision.
    // ========================================================

    const activeShopCode =
      req.user?.shopCode || req.shopCode;

    if (!activeShopCode) {
      return res.status(400).json({
        error: "No active shop selected.",
      });
    }


    // ========================================================
    // 3. EMPLOYEE ID
    // ========================================================

    const employeeId = req.params.id;

    if (!employeeId) {
      return res.status(400).json({
        error: "Employee ID is required.",
      });
    }


    // ========================================================
    // 4. GET BODY
    // ========================================================

    const {
      first_name,
      last_name,
      email,
      mobile,
      password,
      role,
      shop_codes,
    } = req.body;


    // ========================================================
    // 5. VALIDATE FIRST NAME
    // ========================================================

    if (!first_name || !first_name.trim()) {
      return res.status(400).json({
        error: "First name is required.",
      });
    }


    // ========================================================
    // 6. VALIDATE MOBILE
    // ========================================================

    if (!mobile || !mobile.trim()) {
      return res.status(400).json({
        error: "Mobile number is required.",
      });
    }


    // ========================================================
    // 7. VALIDATE SHOP CODES
    // ========================================================

    if (!Array.isArray(shop_codes)) {
      return res.status(400).json({
        error: "shop_codes must be an array.",
      });
    }

    if (shop_codes.length === 0) {
      return res.status(400).json({
        error: "At least one shop must be assigned.",
      });
    }


    // ========================================================
    // 8. CLEAN SHOP CODES
    // ========================================================

    const cleanedShopCodes = shop_codes
      .map((shopCode) =>
        typeof shopCode === "string"
          ? shopCode.trim()
          : ""
      )
      .filter(Boolean);


    if (cleanedShopCodes.length === 0) {
      return res.status(400).json({
        error: "At least one valid shop code is required.",
      });
    }


    // ========================================================
    // 9. PREVENT DUPLICATE SHOP CODES
    // ========================================================

    const uniqueShopCodes = [
      ...new Set(cleanedShopCodes),
    ];

    if (
      uniqueShopCodes.length !==
      cleanedShopCodes.length
    ) {
      return res.status(400).json({
        error: "Duplicate shop codes are not allowed.",
      });
    }


    // ========================================================
    // 10. VALIDATE ROLE
    // ========================================================

    const allowedRoles = [
      "Manager",
      "Salesman",
      "Stockist",
    ];

    if (!role) {
      return res.status(400).json({
        error: "Role is required.",
      });
    }

    if (!allowedRoles.includes(role)) {
      return res.status(400).json({
        error:
          `Invalid role. Allowed roles: ${allowedRoles.join(
            ", "
          )}`,
      });
    }


    // ========================================================
    // 11. BUILD ASSIGNMENTS
    // ========================================================

    const assignments = uniqueShopCodes.map(
      (shopCode) => ({
        shopCode,
        role,
      })
    );


    // ========================================================
    // 12. UPDATE EMPLOYEE
    //
    // SECURITY:
    //
    // requesterId + activeShopCode are obtained from the
    // authenticated request.
    //
    // EmployeeModel will verify:
    //
    // - employee belongs to active shop
    // - requester owns the requested shops OR
    //   has manage_employees permission there
    // - requested shops actually exist
    // ========================================================

    const updatedEmployee =
      await EmployeeModel.updateEmployee({
        employeeId,

        firstName: first_name.trim(),

        lastName: last_name
          ? last_name.trim()
          : "",

        email: email
          ? email.trim()
          : "",

        mobile: mobile.trim(),

        password,

        assignments,

        // SECURITY CONTEXT
        requesterId,
        activeShopCode,
      });


    // ========================================================
    // 13. SUCCESS
    // ========================================================

    return res.status(200).json({
      message: "Employee updated successfully",
      employee: updatedEmployee,
    });

  } catch (error) {
    console.error(
      "Update employee error:",
      error
    );


    // ========================================================
    // SECURITY / VALIDATION ERRORS FROM MODEL
    // ========================================================

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,

        ...(error.unauthorizedShops && {
          unauthorizedShops:
            error.unauthorizedShops,
        }),

        ...(error.missingShops && {
          missingShops:
            error.missingShops,
        }),
      });
    }


    // ========================================================
    // DATABASE CONSTRAINT ERROR
    // ========================================================

    if (error.code === "23505") {
      return res.status(409).json({
        error:
          "A duplicate employee shop assignment was detected.",
      });
    }


    // ========================================================
    // SERVER ERROR
    // ========================================================

    return res.status(500).json({
      error: "Failed to update employee",
    });
  }
};

// ============================================================
// ADD EMPLOYEE
// ============================================================

const addEmployee = async (req, res) => {
  try {
    // ========================================================
    // 1. GET REQUESTER FROM VERIFIED JWT
    // ========================================================

    const requesterId = req.user?.id || req.user?.userId;

    if (!requesterId) {
      return res.status(401).json({
        error: "Unauthorized. User ID is missing.",
      });
    }

    // ========================================================
    // 2. GET ACTIVE SHOP
    // ========================================================

    const activeShopCode = req.user?.shopCode || req.shopCode;

    if (!activeShopCode) {
      return res.status(400).json({
        error: "No active shop selected.",
      });
    }

    // ========================================================
    // 3. GET BODY
    // ========================================================

    const {
      first_name,
      last_name,
      email,
      mobile,
      password,
      role,
      shop_codes,
    } = req.body;

    // ========================================================
    // 4. VALIDATE REQUIRED FIELDS
    // ========================================================

    if (!first_name || !first_name.trim()) {
      return res.status(400).json({
        error: "First name is required.",
      });
    }

    if (!mobile || !mobile.trim()) {
      return res.status(400).json({
        error: "Mobile number is required.",
      });
    }

    if (!password || password.length < 6) {
      return res.status(400).json({
        error: "Password is required and must be at least 6 characters long.",
      });
    }

    // ========================================================
    // 5. VALIDATE SHOP CODES
    // ========================================================

    if (!Array.isArray(shop_codes) || shop_codes.length === 0) {
      return res.status(400).json({
        error: "At least one shop must be assigned.",
      });
    }

    const cleanedShopCodes = shop_codes
      .map((shopCode) => (typeof shopCode === "string" ? shopCode.trim() : ""))
      .filter(Boolean);

    if (cleanedShopCodes.length === 0) {
      return res.status(400).json({
        error: "At least one valid shop code is required.",
      });
    }

    // Prevent Duplicates
    const uniqueShopCodes = [...new Set(cleanedShopCodes)];

    if (uniqueShopCodes.length !== cleanedShopCodes.length) {
      return res.status(400).json({
        error: "Duplicate shop codes are not allowed.",
      });
    }

    // ========================================================
    // 6. VALIDATE ROLE
    // ========================================================

    const allowedRoles = ["Manager", "Salesman", "Stockist"];

    if (!role) {
      return res.status(400).json({
        error: "Role is required.",
      });
    }

    if (!allowedRoles.includes(role)) {
      return res.status(400).json({
        error: `Invalid role. Allowed roles: ${allowedRoles.join(", ")}`,
      });
    }

    // ========================================================
    // 7. BUILD ASSIGNMENTS
    // ========================================================

    const assignments = uniqueShopCodes.map((shopCode) => ({
      shopCode,
      role,
    }));

    // ========================================================
    // 8. CREATE EMPLOYEE VIA MODEL
    // ========================================================

    const newEmployee = await EmployeeModel.addEmployee({
      firstName: first_name.trim(),
      lastName: last_name ? last_name.trim() : "",
      email: email ? email.trim() : "",
      mobile: mobile.trim(),
      password,
      assignments,

      // SECURITY CONTEXT
      requesterId,
      activeShopCode,
    });

    // ========================================================
    // 9. SUCCESS
    // ========================================================

    return res.status(201).json({
      message: "Employee added successfully",
      employee: newEmployee,
    });

  } catch (error) {
    console.error("Add employee error:", error);

    // ========================================================
    // SECURITY / VALIDATION ERRORS FROM MODEL
    // ========================================================

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        error: error.message,
        ...(error.unauthorizedShops && {
          unauthorizedShops: error.unauthorizedShops,
        }),
        ...(error.missingShops && {
          missingShops: error.missingShops,
        }),
      });
    }

    // ========================================================
    // DATABASE UNIQUE CONSTRAINT ERROR (e.g., duplicate mobile)
    // ========================================================

    if (error.code === "23505") {
      return res.status(409).json({
        error: "An employee with this mobile number or email already exists.",
      });
    }

    // ========================================================
    // SERVER ERROR
    // ========================================================

    return res.status(500).json({
      error: "Failed to add employee",
    });
  }
};





// Add this inside employeeController.js

const getManageableShops = async (req, res) => {
  try {
    const requesterId = req.user?.id || req.user?.userId;

    if (!requesterId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    // Query to find shops this user owns OR manages
    const query = `
      SELECT DISTINCT s.id, s.shop_code, s.shop_name
      FROM shops s
      LEFT JOIN user_shops us ON us.shop_id = s.id AND us.user_id = $1
      WHERE s.owner_id = $1 
         OR us.role IN ('Manager', 'Admin') -- Adjust roles based on your permissions
    `;

    const result = await pool.query(query, [requesterId]);
    
    return res.status(200).json(result.rows);
  } catch (error) {
    console.error("Fetch manageable shops error:", error);
    return res.status(500).json({ error: "Server error fetching manageable shops" });
  }
};


// ============================================================
// EXPORT
// ============================================================

module.exports = {
  getManageableShops,
  addEmployee,
  getShopEmployees,
  getEmployeeDetails,
  updateEmployee,
};