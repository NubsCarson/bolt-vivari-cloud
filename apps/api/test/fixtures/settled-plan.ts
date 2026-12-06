import { createHmac } from "node:crypto";
import type { BillingService } from "@repo/billing";

export async function confirmTestPlan(billing: BillingService, userId: string): Promise<void> {
  const rawBody = JSON.stringify({
    id: `evt_paid_${userId}`,
    object: "event",
    type: "checkout.session.completed",
    data: { object: {
      id: `cs_test_${userId}`,
      mode: "subscription",
      payment_status: "paid",
      currency: "usd",
      amount_total: 2000,
      customer: `cus_test_${userId}`,
      subscription: `sub_test_${userId}`,
      metadata: { userId, kind: "subscription", targetId: "pro" },
    } },
  });
  const webhookSecret = "whsec_test_security_fixture";
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret).update(`${timestamp}.${rawBody}`).digest("hex");
  const result = await billing.handleStripeWebhook({
    rawBody, signatureHeader: `t=${timestamp},v1=${signature}`, webhookSecret,
  });
  if (!result.handled) throw new Error("Paid checkout fixture was rejected");
}
