/**
 * Documented error envelope used by every API response.
 *
 * Shape: { error: { type, code, message, request_id } }
 * - `type` groups errors (e.g. "invalid_request_error", "authentication_error").
 * - `code` is a stable machine-readable identifier clients can branch on.
 * - `message` is safe to show to a caller. It never contains stack traces,
 *   provider secrets, or raw keys.
 */
export type ErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "upstream_error"
  | "service_unavailable_error"
  | "internal_error";

export class GatewayError extends Error {
  readonly statusCode: number;
  readonly type: ErrorType;
  readonly code: string;

  constructor(statusCode: number, type: ErrorType, code: string, message: string) {
    super(message);
    this.name = "GatewayError";
    this.statusCode = statusCode;
    this.type = type;
    this.code = code;
  }
}

export interface ErrorEnvelope {
  error: {
    type: ErrorType;
    code: string;
    message: string;
    request_id: string;
  };
}

export function toErrorEnvelope(
  type: ErrorType,
  code: string,
  message: string,
  requestId: string,
): ErrorEnvelope {
  return { error: { type, code, message, request_id: requestId } };
}
