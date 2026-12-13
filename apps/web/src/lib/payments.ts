/**
 * Checkout across payment gateways. Which gateways a buyer may use comes from
 * the API (admin config + region/currency), never from the frontend.
 */

export type PaymentProviderId = "dodo" | "razorpay";
export type PaymentOption = { id: PaymentProviderId; label: string; description: string; paymentType: "subscription" | "one_time" };
export type PaymentOptions = { providers: PaymentOption[]; default: PaymentProviderId | null; choose: boolean; message: string | null };
type Period = "monthly" | "yearly";

const API = () => `${process.env.NEXT_PUBLIC_API_URL}/api/v1`;

function apiError(body: any, fallback: string): Error {
  const m = body?.error?.message ?? body?.message;
  return new Error(Array.isArray(m) ? m.join(", ") : m ?? fallback);
}

export async function fetchPaymentOptions(token: string, planId: string, period: Period, country?: string): Promise<PaymentOptions> {
  const qs = new URLSearchParams({ planId, billingPeriod: period, ...(country ? { country } : {}) });
  const res = await fetch(`${API()}/billing/payment-options?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data) throw apiError(body, "Could not load payment options. Please try again.");
  return body.data as PaymentOptions;
}

type RazorpayOrder = {
  provider: "razorpay";
  orderId: string;
  keyId: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill: { email: string };
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (e: string, cb: (r: any) => void) => void };
  }
}

let scriptPromise: Promise<void> | null = null;
function loadRazorpay(): Promise<void> {
  if (typeof window !== "undefined" && window.Razorpay) return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("Could not load Razorpay. Check your connection and try again."));
    };
    document.body.appendChild(s);
  });
  return scriptPromise;
}

async function verifyRazorpay(token: string, r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) {
  const res = await fetch(`${API()}/billing/razorpay/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(r),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data) throw apiError(body, "We could not confirm your payment. If you were charged, it will be applied shortly.");
  return body.data as { status: "activated" | "pending" };
}

/** Opens Razorpay Checkout; resolves when the modal is closed or the payment is verified. */
async function openRazorpay(token: string, order: RazorpayOrder): Promise<void> {
  await loadRazorpay();
  if (!window.Razorpay) throw new Error("Razorpay is unavailable right now. Please try again.");
  return new Promise<void>((resolve, reject) => {
    const rzp = new window.Razorpay!({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: order.name,
      description: order.description,
      prefill: order.prefill,
      theme: { color: "#54D045" },
      handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        try {
          const result = await verifyRazorpay(token, resp);
          // Not "success": that value triggers the Dodo activation fallback on the dashboard.
          window.location.href = `/dashboard?payment=${result.status === "activated" ? "confirmed" : "pending"}`;
          resolve();
        } catch (e) {
          reject(e);
        }
      },
      modal: { ondismiss: () => resolve() },
    });
    rzp.on("payment.failed", (r) => reject(new Error(r?.error?.description ?? "Payment failed. Please try again.")));
    rzp.open();
  });
}

/** Starts checkout with the chosen (or default) gateway. Throws with the API's message on failure. */
export async function startCheckout(
  token: string,
  opts: { planId: string; period: Period; couponCode?: string; country?: string; provider?: PaymentProviderId | null },
) {
  const res = await fetch(`${API()}/billing/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      planId: opts.planId,
      billingPeriod: opts.period,
      ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
      ...(opts.country ? { country: opts.country } : {}),
      ...(opts.provider ? { provider: opts.provider } : {}),
    }),
  });
  const body = await res.json().catch(() => null);
  const data = body?.data;
  if (data?.provider === "razorpay" && data.orderId) {
    await openRazorpay(token, data as RazorpayOrder);
    return;
  }
  const url = data?.url as string | undefined;
  if (!url) throw apiError(body, "Could not start checkout. Please try again.");
  window.location.href = url;
}
