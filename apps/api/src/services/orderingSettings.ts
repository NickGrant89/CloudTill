import { z } from "zod";
import { sanitizeDeliveryAreas, type DeliveryArea } from "@cloudtill/shared";
import { prisma } from "../db.js";
import { writeSetting } from "./deliveryOrder.js";

/** Per-store online ordering setup, stored as one JSON Setting row. */
const SETTINGS_KEY = "ordering.settings";

const deliveryAreaSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  enabled: z.boolean(),
  ruleType: z.enum(["postcode", "radius"]),
  postcodes: z.array(z.string().max(12)).max(80),
  radiusMiles: z.number().min(0.5).max(50),
  centerPostcode: z.string().max(12),
  feeCents: z.number().int().min(0).max(5000),
  minimumCents: z.number().int().min(0).max(100000),
});

export const orderingSettingsSchema = z.object({
  pickupEnabled: z.boolean(),
  dineInEnabled: z.boolean(),
  deliveryEnabled: z.boolean(),
  prepMinutes: z.number().int().min(1).max(180),
  deliveryMinutes: z.number().int().min(5).max(240),
  deliveryFeeCents: z.number().int().min(0).max(5000),
  freeDeliveryAboveCents: z.number().int().min(0).max(100000),
  /** ISO time online orders resume; "" = taking orders, "off" = paused until someone resumes. */
  pausedUntil: z.string(),
  /** Public path served by the API, or empty. */
  logoUrl: z
    .string()
    .max(300)
    .refine((value) => value === "" || value.startsWith("/api/public/ordering-media/"), "Invalid logo"),
  bannerUrl: z
    .string()
    .max(300)
    .refine((value) => value === "" || value.startsWith("/api/public/ordering-media/"), "Invalid banner"),
  /** Named delivery zones with postcode or radius rules. Empty = any address (legacy). */
  deliveryAreas: z.array(deliveryAreaSchema).max(40),
});

export type OrderingSettings = z.infer<typeof orderingSettingsSchema>;

export const ORDERING_DEFAULTS: OrderingSettings = {
  pickupEnabled: true,
  dineInEnabled: true,
  deliveryEnabled: true,
  prepMinutes: 15,
  deliveryMinutes: 30,
  deliveryFeeCents: 399,
  freeDeliveryAboveCents: 3000,
  pausedUntil: "",
  logoUrl: "",
  bannerUrl: "",
  deliveryAreas: [],
};

export async function readOrderingSettings(storeId: string): Promise<OrderingSettings> {
  const row = await prisma.setting.findUnique({ where: { storeId_key: { storeId, key: SETTINGS_KEY } } });
  if (!row?.value) return { ...ORDERING_DEFAULTS };
  try {
    const raw = JSON.parse(row.value) as Record<string, unknown>;
    const parsed = orderingSettingsSchema.partial().safeParse({
      ...raw,
      deliveryAreas: sanitizeDeliveryAreas(raw.deliveryAreas),
    });
    const merged = { ...ORDERING_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
    merged.deliveryAreas = sanitizeDeliveryAreas(merged.deliveryAreas);
    return merged;
  } catch {
    return { ...ORDERING_DEFAULTS };
  }
}

export async function writeOrderingSettings(storeId: string, patch: Partial<OrderingSettings>) {
  const current = await readOrderingSettings(storeId);
  const next: OrderingSettings = {
    ...current,
    ...patch,
    deliveryAreas: sanitizeDeliveryAreas(
      patch.deliveryAreas !== undefined ? patch.deliveryAreas : current.deliveryAreas
    ) as DeliveryArea[],
  };
  await writeSetting(storeId, SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export function isPaused(settings: OrderingSettings, now = new Date()) {
  if (!settings.pausedUntil) return false;
  if (settings.pausedUntil === "off") return true;
  const until = Date.parse(settings.pausedUntil);
  return Number.isFinite(until) && until > now.getTime();
}

export type Fulfillment = "pickup" | "dine_in" | "delivery";

export function fulfillmentEnabled(settings: OrderingSettings, fulfillment: Fulfillment) {
  if (fulfillment === "delivery") return settings.deliveryEnabled;
  if (fulfillment === "dine_in") return settings.dineInEnabled;
  return settings.pickupEnabled;
}

/** Minutes from order to ready (pickup / dine in) or to the door (delivery). */
export function estimateMinutes(settings: OrderingSettings, fulfillment: Fulfillment) {
  return fulfillment === "delivery" ? settings.prepMinutes + settings.deliveryMinutes : settings.prepMinutes;
}

export function estimateLabel(settings: OrderingSettings, fulfillment: Fulfillment) {
  const m = estimateMinutes(settings, fulfillment);
  return `${m}–${m + 10} min`;
}

export function deliveryFeeFor(settings: OrderingSettings, subtotalCents: number) {
  return subtotalCents >= settings.freeDeliveryAboveCents ? 0 : settings.deliveryFeeCents;
}

/** Public, customer-safe view of the settings for the menu endpoint. */
export function publicOrderingInfo(settings: OrderingSettings) {
  const paused = isPaused(settings);
  const fulfillments = (["pickup", "dine_in", "delivery"] as const).filter((f) => fulfillmentEnabled(settings, f));
  return {
    open: !paused && fulfillments.length > 0,
    paused,
    pausedUntil: paused && settings.pausedUntil !== "off" ? settings.pausedUntil : null,
    fulfillments,
    estimates: {
      pickup: estimateLabel(settings, "pickup"),
      dine_in: estimateLabel(settings, "dine_in"),
      delivery: estimateLabel(settings, "delivery"),
    },
    logoUrl: settings.logoUrl,
    bannerUrl: settings.bannerUrl,
    deliveryAreasConfigured: settings.deliveryAreas.length > 0,
  };
}
