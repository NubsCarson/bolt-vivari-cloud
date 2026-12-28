import {
  BillingError,
  isBillingError,
  type BillingService,
  type PaidSubscriptionTier,
} from "@repo/billing";
import type { FreeStarterStatus, TopUpPackId } from "@repo/contracts";
import type { DbRepositories } from "@repo/db";
import { z } from "zod";
import {
  jsonResponse,
  resolveSession,
  type AuthenticatedSession,
} from "../middleware/index.ts";

const PaidTierSchema = z.enum(["pro", "scale"]);
const TopUpPackIdSchema = z.enum([
  "pack_1000",
  "pack_2500",
  "pack_10000",
  "pack_5000",
  "topup_10",
  "topup_25",
  "topup_100",
]);

function normalizeTopUpPackId(
  value: z.infer<typeof TopUpPackIdSchema>,
): TopUpPackId {
  if (value === "topup_10") return "pack_1000";
  if (value === "topup_25") return "pack_2500";
  if (value === "topup_100") return "pack_10000";
  return value;
}

const SpendCapBodySchema = z.object({
  monthlyCapCents: z.union([z.number().int().min(0).max(10_000_000), z.null()]),
});

const SubscriptionCheckoutSchema = z
  .object({
    kind: z.literal("subscription"),
    tier: PaidTierSchema.optional(),
    targetId: PaidTierSchema.optional(),
    returnUrl: z.string().trim().min(1).max(2048).optional(),
    successUrl: z.string().trim().min(1).max(2048).optional(),
    cancelUrl: z.string().trim().min(1).max(2048).optional(),
  })
  .refine((data) => Boolean(data.tier ?? data.targetId), {
    message: "Subscription checkout requires tier or targetId.",
  });

const TopUpCheckoutSchema = z
  .object({
    kind: z.literal("topup"),
    packId: TopUpPackIdSchema.optional(),
    targetId: TopUpPackIdSchema.optional(),
    returnUrl: z.string().trim().min(1).max(2048).optional(),
    successUrl: z.string().trim().min(1).max(2048).optional(),
    cancelUrl: z.string().trim().min(1).max(2048).optional(),
  })
  .refine((data) => Boolean(data.packId ?? data.targetId), {
    message: "Top-up checkout requires packId or targetId.",
  });

const CheckoutBodySchema = z.union([SubscriptionCheckoutSchema, TopUpCheckoutSchema]);

const PlanChangeBodySchema = z.object({
  tier: PaidTierSchema,
  quotedAt: z.number().int().positive(),
  dueTodayCents: z.number().int().min(0).max(1_000_000),
});

const PortalBodySchema = z
  .object({
    returnUrl: z.string().trim().min(1).max(2048).optional(),
  })
  .optional();

export interface BillingRouteDeps {
  readonly billingService: BillingService;
  readonly repos?: DbRepositories;
  readonly resolveSession?: (request: Request) => AuthenticatedSession | null;
  readonly appBaseUrl?: string;
  readonly webhookSecret?: string | null;
  readonly getFreeStarterStatus?: (userId: string) => FreeStarterStatus | null;
}

export interface BillingRoutesHandler {
  handle(request: Request, session?: AuthenticatedSession | null): Promise<Response | null>;
  handleWebhook(request: Request): Promise<Response>;
}

function methodNotAllowedResponse(allowedMethods: readonly string[]): Response {
  const response = jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405);
  response.headers.set("allow", allowedMethods.join(", "));
  return response;
}

function errorToResponse(error: unknown): Response {
  if (isBillingError(error)) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  return jsonResponse({ error: "Billing request failed", code: "BILLING_INTERNAL_ERROR" }, 500);
}

function resolveBaseOrigin(request: Request, configuredBaseUrl?: string): URL {
  if (configuredBaseUrl) {
    return new URL(configuredBaseUrl);
  }
  return new URL(new URL(request.url).origin);
}

function resolveSafeRedirectUrl(
  candidate: string | undefined,
  fallbackPath: string,
  baseOrigin: URL,
): string {
  if (!candidate) {
    return new URL(fallbackPath, baseOrigin).toString();
  }
  if (candidate.startsWith("/") && !candidate.startsWith("//")) {
    return new URL(candidate, baseOrigin).toString();
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BillingError("INVALID_RETURN_URL", "Return URL must be a valid URL or path.", 400);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== baseOrigin.origin) {
    throw new BillingError(
      "INVALID_RETURN_URL",
      "Return URL must match the application origin.",
      400,
    );
  }
  return parsed.toString();
}

function appendQueryStatus(urlString: string, status: "success" | "canceled"): string {
  const parsed = new URL(urlString);
  if (!parsed.searchParams.has("status")) {
    parsed.searchParams.set("status", status);
  }
  return parsed.toString();
}

async function parseOptionalJsonBody(request: Request): Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false }> {
  const text = await request.text();
  if (text.trim().length === 0) {
    return { ok: true, data: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return { ok: true, data: parsed };
  } catch {
    return { ok: false };
  }
}

function resolveActiveSession(
  request: Request,
  deps: BillingRouteDeps,
  providedSession?: AuthenticatedSession | null,
): AuthenticatedSession | null {
  if (providedSession !== undefined) {
    return providedSession;
  }
  if (deps.resolveSession) {
    return deps.resolveSession(request);
  }
  if (deps.repos) {
    return resolveSession(request, deps.repos);
  }
  return null;
}

export function createBillingRoutes(deps: BillingRouteDeps): BillingRoutesHandler {
  const handleWebhook = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return methodNotAllowedResponse(["POST"]);
    }
    const signatureHeader = request.headers.get("stripe-signature")?.trim() ?? null;
    if (!signatureHeader) {
      return jsonResponse(
        {
          error: "Stripe webhook signature header is required.",
          code: "INVALID_WEBHOOK_SIGNATURE",
        },
        400,
      );
    }
    try {
      const rawBody = await request.text();
      const result = await deps.billingService.handleStripeWebhook({
        rawBody,
        signatureHeader,
        webhookSecret: deps.webhookSecret,
      });
      return jsonResponse(result, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  };

  const handleSummary = (request: Request, session: AuthenticatedSession): Response => {
    try {
      const url = new URL(request.url);
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
      const ledgerLimit =
        parsedLimit !== undefined && Number.isInteger(parsedLimit) && parsedLimit > 0
          ? parsedLimit
          : undefined;
      const rawSummary = deps.billingService.getBillingSummary(session.user.id, {
        isDemo: session.user.isDemo,
        ledgerLimit,
      });
      const freeStarter =
        session.user.isDemo || !deps.getFreeStarterStatus
          ? null
          : deps.getFreeStarterStatus(session.user.id);
      const enriched = freeStarter
        ? {
            ...rawSummary,
            summary: { ...rawSummary.summary, freeStarter },
            freeStarter,
          }
        : rawSummary;
      return jsonResponse(enriched, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  };

  const handleCheckout = async (
    request: Request,
    session: AuthenticatedSession,
  ): Promise<Response> => {
    const bodyResult = await parseOptionalJsonBody(request);
    if (!bodyResult.ok) {
      return jsonResponse({ error: "Invalid JSON payload", code: "INVALID_JSON" }, 400);
    }
    const parsed = CheckoutBodySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse(
        { error: "Invalid billing checkout payload", code: "INVALID_CHECKOUT_TARGET" },
        400,
      );
    }
    try {
      const baseOrigin = resolveBaseOrigin(request, deps.appBaseUrl);
      const data = parsed.data;
      let targetId: PaidSubscriptionTier | TopUpPackId;
      if (data.kind === "subscription") {
        const resolvedTier = data.tier ?? data.targetId;
        if (!resolvedTier) {
          return jsonResponse(
            { error: "Subscription checkout requires tier or targetId.", code: "INVALID_CHECKOUT_TARGET" },
            400,
          );
        }
        targetId = resolvedTier;
      } else {
        const resolvedPack = data.packId ?? data.targetId;
        if (!resolvedPack) {
          return jsonResponse(
            { error: "Top-up checkout requires packId or targetId.", code: "INVALID_CHECKOUT_TARGET" },
            400,
          );
        }
        targetId = normalizeTopUpPackId(resolvedPack);
      }
      const defaultReturn = resolveSafeRedirectUrl(data.returnUrl, "/billing/return", baseOrigin);
      const successUrl = data.successUrl
        ? resolveSafeRedirectUrl(data.successUrl, "/billing/return", baseOrigin)
        : appendQueryStatus(defaultReturn, "success");
      const cancelUrl = data.cancelUrl
        ? resolveSafeRedirectUrl(data.cancelUrl, "/billing/return", baseOrigin)
        : appendQueryStatus(defaultReturn, "canceled");

      const checkout = await deps.billingService.createCheckoutSession({
        userId: session.user.id,
        email: session.user.email,
        kind: data.kind,
        targetId,
        successUrl,
        cancelUrl,
        isDemo: session.user.isDemo,
      });
      return jsonResponse(checkout, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  };

  const handlePlanChange = async (
    request: Request,
    session: AuthenticatedSession,
  ): Promise<Response> => {
    const bodyResult = await parseOptionalJsonBody(request);
    if (!bodyResult.ok) {
      return jsonResponse({ error: "Invalid JSON payload", code: "INVALID_JSON" }, 400);
    }
    const parsed = PlanChangeBodySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse(
        { error: "Invalid plan change payload", code: "INVALID_CHECKOUT_TARGET" },
        400,
      );
    }
    try {
      return jsonResponse(
        await deps.billingService.confirmPlanChange({ userId: session.user.id, ...parsed.data }),
        200,
      );
    } catch (error) {
      return errorToResponse(error);
    }
  };

  const handlePortal = async (
    request: Request,
    session: AuthenticatedSession,
  ): Promise<Response> => {
    const bodyResult = await parseOptionalJsonBody(request);
    if (!bodyResult.ok) {
      return jsonResponse({ error: "Invalid JSON payload", code: "INVALID_JSON" }, 400);
    }
    const parsed = PortalBodySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid billing portal payload", code: "INVALID_PORTAL_BODY" }, 400);
    }
    try {
      const baseOrigin = resolveBaseOrigin(request, deps.appBaseUrl);
      const returnUrl = resolveSafeRedirectUrl(
        parsed.data?.returnUrl,
        "/billing/return",
        baseOrigin,
      );
      const portal = await deps.billingService.createBillingPortalSession({
        userId: session.user.id,
        returnUrl,
        isDemo: session.user.isDemo,
      });
      return jsonResponse(portal, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  };

  const handleSpendCap = async (
    request: Request,
    session: AuthenticatedSession,
  ): Promise<Response> => {
    const bodyResult = await parseOptionalJsonBody(request);
    if (!bodyResult.ok) {
      return jsonResponse({ error: "Invalid JSON payload", code: "INVALID_JSON" }, 400);
    }
    const parsed = SpendCapBodySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return jsonResponse(
        { error: "Invalid monthly spend cap payload", code: "INVALID_SPEND_CAP" },
        400,
      );
    }
    try {
      const updated = deps.billingService.setMonthlySpendCap(
        session.user.id,
        parsed.data.monthlyCapCents,
        { isDemo: session.user.isDemo },
      );
      return jsonResponse(updated, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  };

  return {
    handleWebhook,
    async handle(request: Request, session?: AuthenticatedSession | null): Promise<Response | null> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (url.pathname === "/api/billing/webhooks/stripe") {
        return handleWebhook(request);
      }

      if (
        url.pathname !== "/api/billing/summary" &&
        url.pathname !== "/api/billing/checkout" &&
        url.pathname !== "/api/billing/plan" &&
        url.pathname !== "/api/billing/portal" &&
        url.pathname !== "/api/billing/spend-cap"
      ) {
        return null;
      }

      const activeSession = resolveActiveSession(request, deps, session);
      if (!activeSession) {
        return jsonResponse({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
      }

      if (url.pathname === "/api/billing/summary") {
        if (method !== "GET") {
          return methodNotAllowedResponse(["GET"]);
        }
        return handleSummary(request, activeSession);
      }

      if (url.pathname === "/api/billing/checkout") {
        if (method !== "POST") {
          return methodNotAllowedResponse(["POST"]);
        }
        return handleCheckout(request, activeSession);
      }

      if (url.pathname === "/api/billing/plan") {
        if (method !== "POST") {
          return methodNotAllowedResponse(["POST"]);
        }
        return handlePlanChange(request, activeSession);
      }

      if (url.pathname === "/api/billing/spend-cap") {
        if (method !== "PUT" && method !== "PATCH") {
          return methodNotAllowedResponse(["PUT", "PATCH"]);
        }
        return handleSpendCap(request, activeSession);
      }

      if (method !== "POST") {
        return methodNotAllowedResponse(["POST"]);
      }
      return handlePortal(request, activeSession);
    },
  };
}
