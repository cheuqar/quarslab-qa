export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requiredText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new RequestError(400, `${label} must be 1 to ${limit} characters long.`);
  }
  return value.trim();
}
