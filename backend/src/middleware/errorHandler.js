const { HttpError } = require('../errors');

// Express recognises an error handler by its four parameters.
function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
    return;
  }
  // Unknown errors: log the details on the server only, never send them to the client (NFR-02).
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
}

module.exports = errorHandler;
