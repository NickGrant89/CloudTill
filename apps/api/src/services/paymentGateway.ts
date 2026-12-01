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
