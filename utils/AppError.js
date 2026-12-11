// utils/AppError.js
// An error that carries an HTTP status code, so controllers never have to
// guess the status by matching on message text.

class AppError extends Error {
  constructor(message, statusCode = 400, extra = {}) {
    super(message);
    this.name = "AppError";
    Object.assign(this, extra);
    this.statusCode = statusCode;
  }

  // Shared catch-block helper:
  //   - known errors (statusCode set) -> sent to the client as-is
  //   - anything else -> logged, and the client only sees a generic message
  static respond(res, error, fallbackMessage, logLabel = "Unhandled error") {
    if (
      error &&
      Number.isInteger(error.statusCode) &&
      error.statusCode >= 400 &&
      error.statusCode < 600
    ) {
      return res.status(error.statusCode).json({ error: error.message });
    }

    console.error(`${logLabel}:`, error);
    return res.status(500).json({ error: fallbackMessage });
  }
}

module.exports = AppError;