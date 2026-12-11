
const express = require("express");
const router = express.Router();

const {
  searchPublicProducts
} = require("../controllers/publicSearchController");

router.get("/publicSearch", searchPublicProducts);

module.exports = router;
