/**
 * Domain errors carry a stable `code`. The API layer maps codes to HTTP status
 * and the UI switches on them, so the strings are part of the contract.
 */
export class DomainError extends Error {
  constructor(code, message, details = {}) {
    super(message ?? code);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

export function invalidTime(value, field = "now") {
  return new DomainError(
    "INVALID_TIME",
    `${field} must be a finite epoch-milliseconds number (got ${String(value)})`,
  );
}
