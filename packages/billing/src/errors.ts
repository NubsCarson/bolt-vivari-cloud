export type BillingErrorCode =
  | "HOLD_NOT_FOUND"
  | "PAID_PLAN_REQUIRED"
  | "ACCOUNT_DISPUTE_FROZEN"
  | "PROJECT_SPEND_CAP_REACHED"
  | "INVALID_CHECKOUT_TARGET"
  | "TOPUP_REQUIRES_PAID_PLAN"
  | "STRIPE_NOT_CONFIGURED"
  | "STRIPE_PRICE_NOT_CONFIGURED"
  | "STRIPE_UPSTREAM_ERROR"
  | "NO_STRIPE_CUSTOMER"
  | "INVALID_WEBHOOK_SIGNATURE"
  | "INVALID_WEBHOOK_PAYLOAD"
  | "INVALID_RETURN_URL";

export class BillingError extends Error {
  readonly code: BillingErrorCode;
  readonly statusCode: number;

  constructor(code: BillingErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = "BillingError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function isBillingError(value: unknown): value is BillingError {
  return value instanceof BillingError;
}
