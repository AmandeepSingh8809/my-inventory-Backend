// config/permissions.js

const GLOBAL_ROLES = {
  OWNER: 'owner', // check whether your DB/JWT uses 'owner' or 'OWNER'
  ADMIN: 'admin', // check whether your DB/JWT uses 'admin' or 'ADMIN'
};

const SHOP_PERMISSIONS = {
  Manager: [
    "manage_employees",

    // sales
    "create_sale",
    "view_own_sales",
    "view_all_sales",
    "give_discount",
    "view_profit",

    // purchases
    "view_purchases",
  ],

  Salesman: [
    "create_sale",
    "view_own_sales",
    "give_discount", // sell below list price (still blocked below cost)
  ],

  Stockist: [
    "view_purchases",
  ],
};

// Everything. Owners get all of it, including the dangerous ones.
const OWNER_PERMISSIONS = [
  "manage_employees",

  // sales
  "create_sale",
  "view_own_sales",
  "view_all_sales",
  "give_discount",
  "sell_below_cost", // owner only by default
  "view_profit",

  // purchases
  "view_purchases",
];

module.exports = { GLOBAL_ROLES, SHOP_PERMISSIONS, OWNER_PERMISSIONS };