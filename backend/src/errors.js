/** An error that carries the HTTP status and a stable code for the client. */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

const unauthorized = (message = 'Authentication is required.') =>
  new HttpError(401, 'UNAUTHORIZED', message);

const forbidden = (message = 'You do not have permission for this operation.') =>
  new HttpError(403, 'FORBIDDEN', message);

const notFound = (message = 'Not found.') => new HttpError(404, 'NOT_FOUND', message);

module.exports = { HttpError, unauthorized, forbidden, notFound };
