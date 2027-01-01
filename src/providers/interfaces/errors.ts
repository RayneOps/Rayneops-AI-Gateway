import { GatewayError, ErrorType } from "../../lib/errors.js";

export interface ProviderErrorInfo {
  code: string;
  message: string;
  category:
    "auth" | "rate_limit" | "invalid_request" | "server_error" | "timeout" | "unavailable" | "unknown";
  retryable: boolean;
  providerRequestId?: string;
  statusCode?: number;
}

/**
 * Error thrown when a provider request fails.
 * Normalizes provider-specific errors into a common format.
 */
export class ProviderError extends GatewayError {
  public readonly category: ProviderErrorInfo["category"];
  retryAfterMs = 0;
  public readonly retryable: boolean;
  public readonly providerRequestId?: string;
  public override readonly statusCode: number;

  constructor(info: ProviderErrorInfo) {
    const httpStatus = mapCategoryToHttpStatus(info.category, info.statusCode);
    const errorCode = mapCategoryToErrorCode(info.category);
    super(httpStatus, errorCode, info.code, info.message);
    this.category = info.category;
    this.retryable = info.retryable;
    this.providerRequestId = info.providerRequestId;
    this.statusCode = httpStatus;
  }

  static fromResponse(
    providerId: string,
    statusCode: number,
    body: unknown,
    providerRequestId?: string,
  ): ProviderError {
    const normalized = normalizeProviderError(providerId, statusCode, body, providerRequestId);
    return new ProviderError(normalized);
  }

  static timeout(providerRequestId?: string): ProviderError {
    return new ProviderError({
      code: "timeout",
      message: "Provider request timed out",
      category: "timeout",
      retryable: true,
      providerRequestId,
    });
  }

  static unavailable(providerId: string, providerRequestId?: string): ProviderError {
    return new ProviderError({
      code: "provider_unavailable",
      message: `${providerId} is currently unavailable`,
      category: "unavailable",
      retryable: true,
      providerRequestId,
    });
  }

  static configurationError(providerId: string): ProviderError {
    return new ProviderError({
      code: "provider_not_configured",
      message: `${providerId} is not configured`,
      category: "unavailable",
      retryable: false,
    });
  }
}

function mapCategoryToHttpStatus(category: ProviderErrorInfo["category"], statusCode?: number): number {
  if (statusCode && statusCode >= 400 && statusCode < 600) {
    return statusCode;
  }
  switch (category) {
    case "auth":
      return 401;
    case "rate_limit":
      return 429;
    case "invalid_request":
      return 400;
    case "server_error":
      return 502;
    case "timeout":
      return 504;
    case "unavailable":
      return 503;
    default:
      return 502;
  }
}

function mapCategoryToErrorCode(category: ProviderErrorInfo["category"]): ErrorType {
  switch (category) {
    case "auth":
      return "authentication_error";
    case "rate_limit":
      return "rate_limit_error";
    case "invalid_request":
      return "invalid_request_error";
    case "server_error":
      return "upstream_error";
    case "timeout":
      return "service_unavailable_error";
    case "unavailable":
      return "service_unavailable_error";
    default:
      return "upstream_error";
  }
}

function normalizeProviderError(
  providerId: string,
  statusCode: number,
  body: unknown,
  providerRequestId?: string,
): ProviderErrorInfo {
  const base = { providerRequestId, statusCode };

  if (statusCode === 401 || statusCode === 403) {
    return {
      code: "authentication_failed",
      message: "Provider authentication failed",
      category: "auth",
      retryable: false,
      ...base,
    };
  }

  if (statusCode === 429) {
    return {
      code: "rate_limited",
      message: "Provider rate limit exceeded",
      category: "rate_limit",
      retryable: true,
      ...base,
    };
  }

  if (statusCode >= 400 && statusCode < 500) {
    const message = extractErrorMessage(body);
    return {
      code: "invalid_request",
      message: message || "Invalid request to provider",
      category: "invalid_request",
      retryable: false,
      ...base,
    };
  }

  if (statusCode >= 500) {
    return {
      code: "server_error",
      message: "Provider server error",
      category: "server_error",
      retryable: true,
      ...base,
    };
  }

  return {
    code: "unknown_error",
    message: "Unknown provider error",
    category: "unknown",
    retryable: false,
    ...base,
  };
}

function extractErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  if (typeof obj.error === "string") return obj.error;
  if (
    obj.error &&
    typeof obj.error === "object" &&
    typeof (obj.error as Record<string, unknown>).message === "string"
  ) {
    return (obj.error as Record<string, unknown>).message as string;
  }
  if (typeof obj.message === "string") return obj.message;
  return null;
}
