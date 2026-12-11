// utils/historyQuery.js
// Shared helpers for the sales and purchase history screens.
// All user input goes through bind parameters. Column names passed to the
// builders are hard-coded by the models, never taken from the request.

const AppError = require("./AppError");

const FILTERS = ["Today", "1 Week", "1 Month", "6 Months", "1 Year", "Custom"];
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const MAX_SEARCH_LENGTH = 100;

const isValidDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

// Validates and normalises req.query for both history endpoints.
const parseHistoryQuery = (query = {}) => {
  // Unknown filter values behave like "no date filter" (same as before).
  const filter = FILTERS.includes(query.filter) ? query.filter : null;

  let startDate = null;
  let endDate = null;

  if (filter === "Custom") {
    if (!isValidDate(query.startDate) || !isValidDate(query.endDate)) {
      throw new AppError(
        "Custom filter needs a valid startDate and endDate (YYYY-MM-DD).",
        400
      );
    }
    if (query.startDate > query.endDate) {
      throw new AppError("startDate cannot be after endDate.", 400);
    }
    startDate = query.startDate;
    endDate = query.endDate;
  }

  let search = null;
  if (query.search !== undefined && query.search !== null && query.search !== "") {
    if (typeof query.search !== "string") {
      throw new AppError("Invalid search term.", 400);
    }
    search = query.search.trim().slice(0, MAX_SEARCH_LENGTH) || null;
  }

  const rawLimit = parseInt(query.limit, 10);
  const limit = Number.isInteger(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;

  const rawOffset = parseInt(query.offset, 10);
  const offset = Number.isInteger(rawOffset) ? Math.max(rawOffset, 0) : 0;

  return { filter, search, startDate, endDate, limit, offset };
};

// Appends date conditions. Pushes any needed values onto `params`.
const buildDateClause = (column, filter, startDate, endDate, params) => {
  const istDate = `DATE(${column} AT TIME ZONE 'Asia/Kolkata')`;

  switch (filter) {
    case "Today":
      return ` AND ${istDate} = DATE(NOW() AT TIME ZONE 'Asia/Kolkata')`;
    case "1 Week":
      return ` AND ${column} >= NOW() - INTERVAL '7 days'`;
    case "1 Month":
      return ` AND ${column} >= NOW() - INTERVAL '1 month'`;
    case "6 Months":
      return ` AND ${column} >= NOW() - INTERVAL '6 months'`;
    case "1 Year":
      return ` AND ${column} >= NOW() - INTERVAL '1 year'`;
    case "Custom":
      params.push(startDate, endDate);
      return ` AND ${istDate} >= $${params.length - 1}::date AND ${istDate} <= $${params.length}::date`;
    default:
      return "";
  }
};

// Appends an ILIKE search across the given columns. Escapes % and _ so a
// customer typing "50%" does not turn into a wildcard.
const buildSearchClause = (columns, search, params) => {
  if (!search) return "";
  const escaped = search.replace(/[\\%_]/g, "\\$&");
  params.push(`%${escaped}%`);
  const idx = params.length;
  return ` AND (${columns.map((c) => `${c} ILIKE $${idx}`).join(" OR ")})`;
};

module.exports = { parseHistoryQuery, buildDateClause, buildSearchClause };