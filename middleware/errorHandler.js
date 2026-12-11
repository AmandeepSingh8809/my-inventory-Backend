// middleware/errorHandler.js
//
// Catch-all for errors that reach Express (thrown or passed to next(err)).
// Register it LAST in app.js, after all routes:
//
//   const errorHandler = require("./middleware/errorHandler");
//   ...
//   app.use(errorHandler);

const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  // Known errors (AppError or anything with a valid statusCode)
  if (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // Malformed JSON in the request body
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON in request body." });
  }

  // Anything else: log it, but never leak internals to the client
  console.error("Unhandled error:", err);
  return res.status(500).json({ error: "Something went wrong on the server." });
};

module.exports = errorHandler;