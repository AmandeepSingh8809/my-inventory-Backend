const EmployeeModel = require("../models/employeeModel");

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
// EXPORT
// ============================================================

module.exports = {
  getShopEmployees,
  getEmployeeDetails,
  updateEmployee,
};