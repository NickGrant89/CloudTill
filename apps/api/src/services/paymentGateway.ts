import crypto from "node:crypto";
import { prisma } from "../db.js";

export const STRIPE_PUBLISHABLE_KEY = "payments.stripe.publishableKey";
export const STRIPE_SECRET_KEY = "payments.stripe.secretKey";

function maskSecret(value: string | null | undefined) {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v.length <= 8) return "••••";
  return `${v.slice(0, 7)}…${v.slice(-4)}`;
}

export async function readSetting(storeId: string, key: string) {
  const row = await prisma.setting.findUnique({
    where: { storeId_key: { storeId, key } },
  });
  return row?.value?.trim() || "";
}

export async function writeSetting(storeId: string, key: string, value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    await prisma.setting.deleteMany({ where: { storeId, key } });
    return;
  }
  await prisma.setting.upsert({
    where: { storeId_key: { storeId, key } },
    create: { storeId, key, value: trimmed },
    update: { value: trimmed },
  });
}

/** Store Stripe secret if set, otherwise the platform key. */
export async function resolveStripeSecretKey(storeId: string) {
  const storeKey = await readSetting(storeId, STRIPE_SECRET_KEY);
  if (storeKey) return storeKey;
  return process.env.STRIPE_SECRET_KEY?.trim() || "";
}

export async function resolveStripePublishableKey(storeId: string) {
  const storeKey = await readSetting(storeId, STRIPE_PUBLISHABLE_KEY);
  if (storeKey) return storeKey;
  return process.env.STRIPE_PUBLISHABLE_KEY?.trim() || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || "";
}

export async function storeStripeConfigured(storeId: string) {
  return Boolean(await readSetting(storeId, STRIPE_SECRET_KEY));
}

export function platformStripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

export async function stripeReadyForStore(storeId: string) {
  return Boolean(await resolveStripeSecretKey(storeId));
}

export async function paymentGatewayStatus(storeId: string) {
  const secret = await readSetting(storeId, STRIPE_SECRET_KEY);
  const publishable = await readSetting(storeId, STRIPE_PUBLISHABLE_KEY);
  const platform = platformStripeConfigured();
  return {
    provider: secret || platform ? ("stripe" as const) : ("none" as const),
    stripe: {
      storeConfigured: Boolean(secret),
      platformConfigured: platform,
      ready: Boolean(secret || platform),
      publishableKey: publishable || null,
      secretHint: maskSecret(secret),
      note: secret
        ? "This store uses its own Stripe account for card payments."
        : platform
          ? "Using the PurePOS platform Stripe account. Connect your own keys below to take payments into your Stripe."
          : "No Stripe keys yet — add yours below, or ask PurePOS to enable platform card payments.",
    },
  };
}

export function verifyStripeWebhookSignature(rawBody: Buffer, sigHeader: string, secret: string): boolean {
  if (!rawBody.length || !sigHeader || !secret) return false;
  const parts = sigHeader.split(",").map((p) => p.trim());
  const timestampStr = parts.find((p) => p.startsWith("t="))?.slice(2);
  const v1Sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!timestampStr || !v1Sigs.length) return false;
  const timestamp = Number(timestampStr);
  if (!Number.isFinite(timestamp)) return false;
  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - timestamp);
  if (ageSeconds > 300) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestampStr}.`)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  return v1Sigs.some((sig) => {
    try {
      const actualBuf = Buffer.from(sig, "hex");
      return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
    } catch {
      return false;
    }
  });
}

export async function fetchStripeCheckoutSession(sessionId: string, secretKey: string) {
  const secret = secretKey.trim();
  if (!secret || !sessionId.trim()) {
    throw new Error("Stripe session verification requires sessionId and secretKey");
  }
  const url = `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(
    sessionId
  )}?expand[]=payment_intent.latest_charge`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const data = (await res.json()) as {
    id?: string;
    payment_status?: string;
    status?: string;
    amount_total?: number | null;
    currency?: string | null;
    client_reference_id?: string | null;
    metadata?: Record<string, string> | null;
    payment_intent?: {
      latest_charge?: {
        payment_method_details?: {
          card?: { brand?: string | null; last4?: string | null };
        };
      };
    } | null;
    error?: { message?: string };
  };
  if (!res.ok || !data.id) {
    throw new Error(data.error?.message || "Could not verify Stripe Checkout session");
  }
  const card = data.payment_intent?.latest_charge?.payment_method_details?.card;
  const brandRaw = card?.brand?.trim();
  const brand = brandRaw ? brandRaw.charAt(0).toUpperCase() + brandRaw.slice(1) : "Card";
  return {
    id: data.id,
    paymentStatus: data.payment_status ?? "",
    status: data.status ?? "",
    amountTotal: typeof data.amount_total === "number" ? data.amount_total : null,
    currency: data.currency ?? null,
    clientReferenceId: data.client_reference_id ?? null,
    metadata: data.metadata ?? {},
    cardBrand: brand,
    cardLast4: card?.last4?.trim() || "••••",
  };
}

export async function createOnlineOrderStripeSession(opts: {
  secretKey: string;
  baseUrl: string;
  storeId: string;
  storeSlug: string;
  storeName: string;
  orderId: string;
  orderNumber: string;
  trackingToken: string;
  totalCents: number;
  currency: string;
  customerEmail?: string | null;
  lineSummary: string;
}) {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set(
    "success_url",
    `${base}/order/${encodeURIComponent(opts.storeSlug)}?checkout=success&token=${encodeURIComponent(
      opts.trackingToken
    )}&session_id={CHECKOUT_SESSION_ID}`
  );
  params.set(
    "cancel_url",
    `${base}/order/${encodeURIComponent(opts.storeSlug)}?checkout=cancelled&token=${encodeURIComponent(
      opts.trackingToken
    )}`
  );
  params.set("client_reference_id", opts.orderId);
  params.set("metadata[purepos_order_id]", opts.orderId);
  params.set("metadata[purepos_order_token]", opts.trackingToken);
  params.set("metadata[purepos_store_id]", opts.storeId);
  if (opts.customerEmail?.trim()) params.set("customer_email", opts.customerEmail.trim());
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", (opts.currency || "gbp").toLowerCase());
  params.set("line_items[0][price_data][unit_amount]", String(opts.totalCents));
  params.set("line_items[0][price_data][product_data][name]", `Order ${opts.orderNumber} · ${opts.storeName}`);
  params.set("line_items[0][price_data][product_data][description]", opts.lineSummary.slice(0, 400));

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.secretKey.trim()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  const data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data.id || !data.url) {
    throw new Error(data.error?.message || "Could not start Stripe Checkout");
  }
  return { sessionId: data.id, url: data.url };
}
