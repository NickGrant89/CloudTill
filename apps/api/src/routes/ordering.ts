import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  BOGO_STYLES,
  bogoVisibleGroups,
  checkDeliveryArea,
  dealPizzaInches,
  dealPizzaSlots,
  halfAndHalfExtrasTicketSideFromGroupName,
  halfAndHalfRemoveTicketSideFromGroupName,
  halfAndHalfWizardStepForGroup,
  isDealPizzaItem,
  isHalfAndHalfWizardItem,
  modifierGroupInchSize,
  prepareHalfAndHalfLineModifiers,
  priceModifierPicks,
  publicDeliveryAreas,
  receiptModifierLines,
  sizeModifier,
  visiblePizzaModifierGroups,
} from "@cloudtill/shared";
import { buildKitchenTicketText, queueKitchenPrintJob } from "../kitchenTicket.js";
import { owned } from "../tenant.js";
import { soldOutItemIds } from "../services/soldOut.js";
import { requireAuth, type AuthedRequest } from "../auth.js";
import { calcTax, lineSubtotal } from "../money.js";
import { storeAllowsFeature } from "./billing.js";
import { attributionEmployee, DEMO_COMPANY } from "../company.js";
import { createRateLimiter } from "../rateLimit.js";
import {
  createOnlineOrderStripeSession,
  fetchStripeCheckoutSession,
  resolveStripeSecretKey,
  stripeReadyForStore,
} from "../services/paymentGateway.js";
import { publicBaseUrl } from "../services/textPay.js";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { persistOrderingMediaBlob } from "../orderingMediaPersist.js";
import { ensureOrderingMediaDir } from "../orderingMediaPath.js";
import {
  deliveryFeeFor,
  estimateLabel,
  fulfillmentEnabled,
  isPaused,
  orderingSettingsSchema,
  publicOrderingInfo,
  readOrderingSettings,
  writeOrderingSettings,
} from "../services/orderingSettings.js";

export const publicOrderingRouter = Router();
export const kitchenRouter = Router();

const publicOrderLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 25,
  message: "Too many order requests from this connection. Please wait a moment and try again.",
});

async function resolveStore(slugOrId: string) {
  return prisma.store.findFirst({
    where: { OR: [{ slug: slugOrId }, { id: slugOrId }] },
  });
}

publicOrderingRouter.get("/stores", async (_req, res) => {
  const stores = await prisma.store.findMany({
    where: { listedPublicly: true },
    select: { id: true, slug: true, name: true, address: true, phone: true, currency: true },
    orderBy: { name: "asc" },
  });
  res.json(stores);
});

/** Best sellers by quantity over the last 30 days. */
async function popularItemIds(storeId: string, limit = 6) {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const rows = await prisma.saleLine.groupBy({
    by: ["variantId"],
    where: { variantId: { not: null }, sale: { storeId, status: "completed", createdAt: { gte: since } } },
    _sum: { quantity: true },
    orderBy: { _sum: { quantity: "desc" } },
    take: limit * 3,
  });
  const variants = await prisma.variant.findMany({
    where: { id: { in: rows.map((r) => r.variantId!).filter(Boolean) } },
    select: { id: true, itemId: true },
  });
  const itemOf = new Map(variants.map((v) => [v.id, v.itemId]));
  const ordered: string[] = [];
  for (const r of rows) {
    const itemId = r.variantId ? itemOf.get(r.variantId) : undefined;
    if (itemId && !ordered.includes(itemId)) ordered.push(itemId);
  }
  return ordered.slice(0, limit);
}

publicOrderingRouter.get("/stores/:slug/menu", async (req, res) => {
  const store = await resolveStore(req.params.slug);
  if (!store) return res.status(404).json({ error: "Store not found" });

  const [categories, items, tax, settings, soldOut, popular, stripeReady] = await Promise.all([
    prisma.category.findMany({ where: { storeId: store.id }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }),
    prisma.item.findMany({
      where: { storeId: store.id, active: true },
      include: {
        variants: { where: { active: true } },
        modifierGroups: {
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          include: {
            modifiers: { where: { active: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
          },
        },
      },
      orderBy: [{ category: { sortOrder: "asc" } }, { name: "asc" }],
    }),
    prisma.tax.findFirst({ where: { storeId: store.id, enabled: true } }),
    readOrderingSettings(store.id),
    soldOutItemIds(store.id),
    popularItemIds(store.id),
    stripeReadyForStore(store.id),
  ]);

  const isDemo = store.companyKey === DEMO_COMPANY;

  res.json({
    store: {
      id: store.id,
      slug: store.slug,
      name: store.name,
      address: store.address,
      phone: store.phone,
      currency: store.currency,
    },
    tax,
    categories,
    items: items.map((item) => ({
      ...item,
      soldOut: soldOut.has(item.id),
      modifierGroups: item.modifierGroups.filter((group) => group.modifiers.length > 0),
    })),
    popularItemIds: popular,
    ordering: publicOrderingInfo(settings),
    payments: {
      onlineReady: isDemo || stripeReady,
      stripeConfigured: stripeReady,
      demoMode: isDemo,
    },
    delivery: {
      feeCents: settings.deliveryFeeCents,
      freeAboveCents: settings.freeDeliveryAboveCents,
      estimateMinutes: estimateLabel(settings, "delivery"),
      areasConfigured: settings.deliveryAreas.length > 0,
      areas: publicDeliveryAreas(settings.deliveryAreas),
    },
  });
});

/** Check whether a postcode is inside an enabled delivery area (and the basket meets its minimum). */
publicOrderingRouter.post("/stores/:slug/delivery-check", async (req, res) => {
  const store = await resolveStore(req.params.slug);
  if (!store) return res.status(404).json({ error: "Store not found" });
  const body = z
    .object({
      postcode: z.string().max(16).default(""),
      subtotalCents: z.number().int().min(0).max(5_000_000).default(0),
    })
    .parse(req.body ?? {});
  const settings = await readOrderingSettings(store.id);
  if (!settings.deliveryEnabled) {
    return res.status(409).json({ ok: false, reason: "disabled", message: "Delivery isn't available right now." });
  }
  const check = checkDeliveryArea({
    areas: settings.deliveryAreas,
    postcode: body.postcode,
    subtotalCents: body.subtotalCents,
    fallbackFeeCents: deliveryFeeFor(settings, body.subtotalCents),
  });
  if (!check.ok) {
    return res.json({
      ok: false,
      reason: check.reason,
      message: check.message,
      feeCents: check.area?.feeCents,
      minimumCents: check.area?.minimumCents,
      areaName: check.area?.name,
    });
  }
  const freeAbove = settings.freeDeliveryAboveCents;
  const feeCents = body.subtotalCents >= freeAbove && freeAbove > 0 ? 0 : check.feeCents;
  res.json({
    ok: true,
    areaId: check.area.id,
    areaName: check.area.name,
    feeCents,
    minimumCents: check.minimumCents,
    freeAboveCents: freeAbove,
    estimateMinutes: estimateLabel(settings, "delivery"),
  });
});

publicOrderingRouter.post("/stores/:slug/orders", publicOrderLimiter, async (req, res) => {
  const store = await resolveStore(String(req.params.slug));
  if (!store) return res.status(404).json({ error: "Store not found" });
  if (!(await storeAllowsFeature(store.id, "online_ordering"))) {
    return res.status(402).json({ error: "Online ordering needs an active Complete or Multi plan. Upgrade in Settings → Billing." });
  }

  const body = z
    .object({
      customerName: z.string().min(1),
      customerPhone: z.string().optional(),
      customerEmail: z.string().email().optional(),
      fulfillment: z.enum(["pickup", "dine_in", "delivery"]).default("pickup"),
      deliveryAddress: z.string().optional(),
      deliveryPostcode: z.string().optional(),
      deliveryUnit: z.string().optional(),
      deliveryInstructions: z.string().optional(),
      note: z.string().optional(),
      card: z
        .object({
          name: z.string().min(1),
          number: z.string().min(12),
          expMonth: z.number().int().min(1).max(12),
          expYear: z.number().int(),
          cvc: z.string().min(3).max(4),
        })
        .optional(),
      lines: z
        .array(
          z.object({
            variantId: z.string(),
            quantity: z.number().int().min(1).max(99).default(1),
            modifiers: z
              .array(
                z.object({
                  id: z.string().optional(),
                  name: z.string(),
                  priceCents: z.number().int().optional(),
                  groupName: z.string().max(120).optional(),
                })
              )
              .max(50)
              .optional(),
            note: z.string().max(200).optional(),
          })
        )
        .min(1)
        .max(60),
    })
    .parse(req.body);

  const settings = await readOrderingSettings(store.id);
  if (isPaused(settings)) {
    const until = settings.pausedUntil !== "off" ? new Date(settings.pausedUntil) : null;
    return res.status(409).json({
      error: until
        ? `${store.name} has paused online orders until ${until.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: store.timezone || "Europe/London" })}.`
        : `${store.name} isn't taking online orders right now.`,
    });
  }
  if (!fulfillmentEnabled(settings, body.fulfillment)) {
    const label = body.fulfillment === "dine_in" ? "Dine in" : body.fulfillment === "delivery" ? "Delivery" : "Pickup";
    return res.status(409).json({ error: `${label} isn't available right now. Choose another option.` });
  }
  const soldOut = await soldOutItemIds(store.id);

  if (body.fulfillment === "delivery") {
    if (!body.deliveryAddress?.trim()) {
      return res.status(400).json({ error: "Delivery address is required" });
    }
    if (!body.customerPhone?.trim()) {
      return res.status(400).json({ error: "Phone is required for delivery" });
    }
    if (settings.deliveryAreas.length > 0 && !body.deliveryPostcode?.trim()) {
      return res.status(400).json({ error: "Postcode is required for delivery" });
    }
  }

  const isDemo = store.companyKey === DEMO_COMPANY;
  const stripeSecret = await resolveStripeSecretKey(store.id);
  if (!isDemo && !stripeSecret) {
    return res.status(402).json({
      error: "Online card payments aren't set up for this shop yet. Please contact the shop.",
    });
  }

  let demoCard = { brand: "Demo", last4: "4242" };
  if (!stripeSecret && isDemo && body.card) {
    const checked = authorizeCard(body.card);
    if ("error" in checked) return res.status(400).json({ error: checked.error });
    demoCard = checked;
  }

  const employee = await attributionEmployee(store.id);
  const cardType =
    (await prisma.paymentType.findFirst({
      where: { storeId: store.id, type: "card", enabled: true },
    })) ??
    (await prisma.paymentType.findFirst({
      where: { storeId: store.id, type: "card" },
    }));
  if (!employee || !cardType) {
    return res.status(400).json({ error: "Card payments aren't set up for this shop." });
  }

  const register =
    (await prisma.register.findFirst({ where: { storeId: store.id, name: { contains: "Front" } } })) ??
    (await prisma.register.findFirst({ where: { storeId: store.id } }));
  if (!register) return res.status(400).json({ error: "No register configured" });

  const tax = await prisma.tax.findFirst({ where: { storeId: store.id, enabled: true } });
  let subtotal = 0;
  const resolvedLines: {
    variantId: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    modifiersJson: string;
    note?: string;
  }[] = [];

  type DealCatalogRow = Awaited<ReturnType<typeof loadDealSourceCatalog>>[number];
  let dealCatalogCache: DealCatalogRow[] | null = null;
  async function getDealCatalog() {
    if (!dealCatalogCache) {
      dealCatalogCache = await loadDealSourceCatalog(store!.id);
    }
    return dealCatalogCache;
  }

  for (const line of body.lines) {
    const variant = await prisma.variant.findUnique({
      where: { id: line.variantId },
      include: {
        item: {
          include: {
            modifierGroups: {
              orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
              include: {
                modifiers: { where: { active: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
              },
            },
          },
        },
      },
    });
    if (!variant || variant.item.storeId !== store.id || !variant.active || !variant.item.active) {
      return res.status(400).json({ error: "Something in your basket is no longer on the menu. Please remove it." });
    }
    if (soldOut.has(variant.itemId)) {
      return res.status(409).json({ error: `Sorry, ${variant.item.name} has just sold out. Please remove it.` });
    }

    let ticketMods: { name: string; priceCents: number; groupName?: string }[] = [];
    if (isDealPizzaItem(variant.item.name)) {
      const catalog = await getDealCatalog();
      const dealResult = resolveDealLineModifiers(variant.item.name, line.modifiers ?? [], catalog);
      if ("error" in dealResult) {
        return res.status(400).json({ error: dealResult.error });
      }
      ticketMods = dealResult.mods;
    } else {
      const lineResult = resolveStandardLineModifiers(variant.item, line.modifiers ?? []);
      if ("error" in lineResult) {
        return res.status(400).json({ error: lineResult.error });
      }
      ticketMods = lineResult.mods;
    }

    const modSum = ticketMods.reduce((s, m) => s + (m.priceCents ?? 0), 0);
    subtotal += lineSubtotal(variant.priceCents, line.quantity, modSum, 0);
    resolvedLines.push({
      variantId: variant.id,
      name: variant.item.name,
      quantity: line.quantity,
      unitPriceCents: variant.priceCents,
      modifiersJson: JSON.stringify(
        ticketMods.map((mod) => ({
          name: mod.name,
          priceCents: mod.priceCents ?? 0,
          ...(mod.groupName ? { groupName: mod.groupName } : {}),
        }))
      ),
      note: line.note,
    });
  }

  let deliveryFeeCents = 0;
  let deliveryAreaName: string | null = null;
  if (body.fulfillment === "delivery") {
    const postcode =
      body.deliveryPostcode?.trim() ||
      (body.deliveryAddress?.match(/\b([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i)?.[1] ?? "");
    const areaCheck = checkDeliveryArea({
      areas: settings.deliveryAreas,
      postcode,
      subtotalCents: subtotal,
      fallbackFeeCents: settings.deliveryFeeCents,
    });
    if (!areaCheck.ok) {
      return res.status(400).json({ error: areaCheck.message });
    }
    deliveryAreaName = areaCheck.area.id === "legacy" ? null : areaCheck.area.name;
    const freeAbove = settings.freeDeliveryAboveCents;
    deliveryFeeCents = freeAbove > 0 && subtotal >= freeAbove ? 0 : areaCheck.feeCents;
  }
  const deliveryEstimate = estimateLabel(settings, body.fulfillment);
  const deliveryAddressLine = [
    body.deliveryAddress?.trim(),
    body.deliveryPostcode?.trim(),
    body.deliveryUnit?.trim(),
    deliveryAreaName ? `(${deliveryAreaName})` : null,
  ]
    .filter(Boolean)
    .join(", ");

  const taxCents = tax ? calcTax(subtotal, tax.rateBps, tax.inclusive) : 0;
  const totalCents = subtotal + (tax?.inclusive ? 0 : taxCents) + deliveryFeeCents;
  const count = await prisma.onlineOrder.count({ where: { storeId: store.id, channel: "web" } });
  const orderNumber = `OL-${1000 + count + 1}`;

  const orderNoteParts = [
    body.note?.trim(),
    body.fulfillment === "delivery" && body.deliveryInstructions?.trim()
      ? `Delivery notes: ${body.deliveryInstructions.trim()}`
      : null,
  ].filter(Boolean);
  const orderNote = orderNoteParts.length ? orderNoteParts.join(" · ") : null;
  const trackingToken = randomBytes(16).toString("base64url");

  const order = await prisma.onlineOrder.create({
    data: {
      storeId: store.id,
      orderNumber,
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      customerEmail: body.customerEmail,
      fulfillment: body.fulfillment,
      status: "awaiting_payment",
      channel: "web",
      trackingToken,
      note: orderNote,
      deliveryAddress: body.fulfillment === "delivery" ? deliveryAddressLine || null : null,
      deliveryFeeCents,
      subtotalCents: subtotal,
      taxCents,
      totalCents,
      lines: {
        create: resolvedLines.map((l) => ({
          variantId: l.variantId,
          name: l.name,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          modifiersJson: l.modifiersJson,
          note: l.note,
        })),
      },
    },
    include: { lines: true },
  });

  if (stripeSecret) {
    try {
      const summary = resolvedLines.map((l) => `${l.quantity}x ${l.name}`).join(", ");
      const session = await createOnlineOrderStripeSession({
        secretKey: stripeSecret,
        baseUrl: publicBaseUrl(),
        storeId: store.id,
        storeSlug: store.slug,
        storeName: store.name,
        orderId: order.id,
        orderNumber: order.orderNumber,
        trackingToken,
        totalCents,
        currency: store.currency || "GBP",
        customerEmail: body.customerEmail,
        lineSummary: summary || order.orderNumber,
      });
      await prisma.onlineOrder.update({
        where: { id: order.id },
        data: { stripeSessionId: session.sessionId },
      });
      return res.status(201).json({
        awaitingPayment: true,
        checkoutUrl: session.url,
        trackingToken,
        orderNumber,
        deliveryFeeCents,
        deliveryEstimate,
      });
    } catch (e) {
      await prisma.onlineOrder.delete({ where: { id: order.id } }).catch(() => undefined);
      return res.status(502).json({
        error: e instanceof Error ? e.message : "Could not start Stripe Checkout.",
      });
    }
  }

  // Demo shop without Stripe configured: finalize demo order immediately.
  const finalized = await finalizePaidOnlineOrder(order.id, demoCard);
  return res.status(201).json({
    order: publicOrderView(finalized.order, store, deliveryEstimate),
    trackingToken: finalized.order.trackingToken,
    ticketId: finalized.order.ticketId,
    deliveryFeeCents,
    deliveryEstimate,
    receiptNumber: finalized.order.receiptNumber,
    message: "Demo payment accepted — kitchen notified",
  });
});

publicOrderingRouter.post("/stores/:slug/orders/:token/confirm", publicOrderLimiter, async (req, res) => {
  const store = await resolveStore(String(req.params.slug));
  if (!store) return res.status(404).json({ error: "Store not found" });
  const token = String(req.params.token);
  const body = z.object({ sessionId: z.string().min(4).optional() }).parse(req.body ?? {});

  const order = await prisma.onlineOrder.findFirst({
    where: { storeId: store.id, trackingToken: token },
    include: { lines: true },
  });
  if (!order) return res.status(404).json({ error: "Order not found" });

  const settings = await readOrderingSettings(store.id);
  const deliveryEstimate = estimateLabel(settings, order.fulfillment as "pickup");

  if (order.status !== "awaiting_payment" && order.ticketId) {
    return res.json({
      ok: true,
      alreadyConfirmed: true,
      order: publicOrderView(order, store, deliveryEstimate),
      trackingToken: order.trackingToken,
      receiptNumber: order.receiptNumber,
    });
  }

  const sessionId = body.sessionId?.trim() || order.stripeSessionId || "";
  if (!sessionId || (order.stripeSessionId && sessionId !== order.stripeSessionId)) {
    return res.status(400).json({ error: "Payment session mismatch." });
  }
  const stripeSecret = await resolveStripeSecretKey(store.id);
  if (!stripeSecret) {
    return res.status(503).json({ error: "Stripe isn't configured for this shop." });
  }

  try {
    const session = await fetchStripeCheckoutSession(sessionId, stripeSecret);
    if (session.paymentStatus !== "paid") {
      return res.status(402).json({ error: "Card payment hasn't completed yet." });
    }
    if (session.amountTotal !== null && session.amountTotal !== order.totalCents) {
      return res.status(400).json({ error: "Paid amount does not match order total." });
    }
    const finalized = await finalizePaidOnlineOrder(order.id, {
      brand: session.cardBrand,
      last4: session.cardLast4,
    });
    return res.json({
      ok: true,
      order: publicOrderView(finalized.order, store, deliveryEstimate),
      trackingToken: finalized.order.trackingToken,
      receiptNumber: finalized.order.receiptNumber,
    });
  } catch (e) {
    return res.status(400).json({ error: e instanceof Error ? e.message : "Could not verify payment." });
  }
});

export async function finalizeOnlineOrderFromStripeSession(sessionId: string) {
  const order = await prisma.onlineOrder.findFirst({
    where: { stripeSessionId: sessionId },
    select: { id: true, storeId: true, status: true, totalCents: true },
  });
  if (!order || order.status !== "awaiting_payment") return null;
  const stripeSecret = await resolveStripeSecretKey(order.storeId);
  if (!stripeSecret) return null;
  const session = await fetchStripeCheckoutSession(sessionId, stripeSecret);
  if (session.paymentStatus !== "paid") return null;
  if (session.amountTotal !== null && session.amountTotal !== order.totalCents) return null;
  return finalizePaidOnlineOrder(order.id, {
    brand: session.cardBrand,
    last4: session.cardLast4,
  });
}

async function finalizePaidOnlineOrder(orderId: string, card: { brand: string; last4: string }) {
  const claimed = await prisma.onlineOrder.updateMany({
    where: { id: orderId, status: "awaiting_payment" },
    data: { status: "pending" },
  });
  const order = await prisma.onlineOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: { lines: true, store: true },
  });
  if (claimed.count === 0) {
    return { alreadyFinalized: true as const, order };
  }

  const employee = await attributionEmployee(order.storeId);
  const cardType =
    (await prisma.paymentType.findFirst({
      where: { storeId: order.storeId, type: "card", enabled: true },
    })) ??
    (await prisma.paymentType.findFirst({
      where: { storeId: order.storeId, type: "card" },
    }));
  const register =
    (await prisma.register.findFirst({ where: { storeId: order.storeId, name: { contains: "Front" } } })) ??
    (await prisma.register.findFirst({ where: { storeId: order.storeId } }));
  if (!employee || !cardType || !register) {
    throw new Error("Store till configuration incomplete for finalizing order");
  }

  const settings = await readOrderingSettings(order.storeId);
  const deliveryEstimate = estimateLabel(settings, order.fulfillment as "pickup");
  const ticketNote = [
    order.fulfillment === "delivery" ? "DELIVERY" : order.fulfillment,
    order.customerName,
    order.customerPhone,
    order.deliveryAddress,
    order.note,
  ]
    .filter(Boolean)
    .join(" · ");

  const saleCount = await prisma.sale.count({ where: { storeId: order.storeId } });
  const receiptNumber = `CT-${10000 + saleCount + 1}`;

  const ticket = await prisma.ticket.create({
    data: {
      storeId: order.storeId,
      registerId: register.id,
      name: `Online ${order.orderNumber}`,
      status: "paid",
      source: "online",
      kitchenStatus: "queued",
      note: [ticketNote, `PAID ${card.brand} •••• ${card.last4}`, receiptNumber].filter(Boolean).join(" · "),
      lines: {
        create: order.lines.map((l) => ({
          variantId: l.variantId,
          name: l.name,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          modifiersJson: l.modifiersJson,
          note: l.note,
        })),
      },
    },
  });

  const kitchenText = [
    `KITCHEN · ${order.orderNumber}`,
    order.fulfillment === "delivery" ? ">>> DELIVERY <<<" : order.fulfillment.toUpperCase(),
    order.customerName,
    order.customerPhone || null,
    order.fulfillment === "delivery" && order.deliveryAddress ? `Addr: ${order.deliveryAddress}` : null,
    order.fulfillment === "delivery" ? `Ready in ${deliveryEstimate}` : null,
    `PAID ${card.brand} •••• ${card.last4}`,
    "----",
    ...order.lines.map((l) => {
      let extra = "";
      try {
        const lines = receiptModifierLines(
          JSON.parse(l.modifiersJson || "[]") as { name?: string; groupName?: string }[],
          l.name
        );
        extra = lines.length ? `\n${lines.join("\n")}` : "";
      } catch {
        extra = "";
      }
      return `${l.quantity} x ${l.name}${extra}`;
    }),
    order.note ? `Note: ${order.note}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const encoder = new TextEncoder();
  const payload = encoder.encode(`\x1b\x40${kitchenText}\n\n\x1d\x56\x01`);
  const printer = await prisma.printerDevice.findFirst({
    where: { storeId: order.storeId, enabled: true },
    orderBy: { isDefault: "desc" },
  });
  await prisma.printJob.create({
    data: {
      storeId: order.storeId,
      printerId: printer?.id,
      type: "kitchen",
      status: "queued",
      payloadB64: Buffer.from(payload).toString("base64"),
      preview: kitchenText,
      ticketId: ticket.id,
    },
  });

  const openShift = await prisma.shift.findFirst({
    where: { storeId: order.storeId, registerId: register.id, status: "open" },
  });
  const saleLines: {
    variantId?: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    totalCents: number;
    modifiersJson: string;
  }[] = order.lines.map((line) => {
    const mods = JSON.parse(line.modifiersJson || "[]") as { priceCents?: number }[];
    const modSum = mods.reduce((sum, mod) => sum + (mod.priceCents ?? 0), 0);
    return {
      variantId: line.variantId,
      name: line.name,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      totalCents: lineSubtotal(line.unitPriceCents, line.quantity, modSum, 0),
      modifiersJson: line.modifiersJson,
    };
  });
  if (order.deliveryFeeCents > 0) {
    saleLines.push({
      name: "Delivery",
      quantity: 1,
      unitPriceCents: order.deliveryFeeCents,
      totalCents: order.deliveryFeeCents,
      modifiersJson: "[]",
    });
  }

  await prisma.sale.create({
    data: {
      receiptNumber,
      storeId: order.storeId,
      registerId: register.id,
      employeeId: employee.id,
      shiftId: openShift?.id,
      status: "completed",
      subtotalCents: order.subtotalCents,
      taxCents: order.taxCents,
      totalCents: order.totalCents,
      paidCents: order.totalCents,
      note: `Online ${order.orderNumber}`,
      lines: { create: saleLines },
      payments: {
        create: {
          paymentTypeId: cardType.id,
          paymentTypeName: cardType.name,
          amountCents: order.totalCents,
        },
      },
    },
  });

  for (const line of order.lines) {
    const variant = await prisma.variant.findUnique({
      where: { id: line.variantId },
      include: { item: { include: { kitComponents: true } } },
    });
    if (!variant) continue;
    if (variant.item.isComposite) {
      for (const component of variant.item.kitComponents) {
        await sellStock(order.storeId, component.componentVarId, -component.quantity * line.quantity, receiptNumber, employee.id);
      }
    } else if (variant.trackStock) {
      await sellStock(order.storeId, variant.id, -line.quantity, receiptNumber, employee.id);
    }
  }

  const paidOrder = await prisma.onlineOrder.update({
    where: { id: order.id },
    data: {
      ticketId: ticket.id,
      cardBrand: card.brand,
      cardLast4: card.last4,
      receiptNumber,
    },
    include: { lines: true },
  });
  return { alreadyFinalized: false as const, order: paidOrder };
}

async function loadDealSourceCatalog(storeId: string) {
  const names = BOGO_STYLES.map((s) => s.sourceName);
  return prisma.item.findMany({
    where: { storeId, name: { in: names } },
    include: {
      modifierGroups: {
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: {
          modifiers: { where: { active: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
        },
      },
    },
  });
}

type ModInput = { id?: string; name: string; priceCents?: number; groupName?: string };
type CatalogGroupRow = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  freeSelect: number;
  sortOrder: number;
  modifiers: { id: string; name: string; priceCents: number; sortOrder: number; groupId: string }[];
};

function resolveStandardLineModifiers(
  item: { name: string; modifierGroups: CatalogGroupRow[] },
  submitted: ModInput[]
): { mods: { name: string; priceCents: number; groupName?: string }[] } | { error: string } {
  const selectedByGroup: Record<string, { id: string; name: string }[]> = {};
  const matched: {
    id: string;
    name: string;
    groupId: string;
    catalogGroupName: string;
    ticketGroupName: string;
    groupOrder: number;
    optionOrder: number;
    sideTagged: boolean;
  }[] = [];

  for (const m of submitted) {
    let foundGroup: CatalogGroupRow | undefined;
    let foundMod: CatalogGroupRow["modifiers"][number] | undefined;

    if (m.id) {
      for (const g of item.modifierGroups) {
        const hit = g.modifiers.find((opt) => opt.id === m.id);
        if (hit) {
          foundGroup = g;
          foundMod = hit;
          break;
        }
      }
    }
    if (!foundMod) {
      const wantGroup = m.groupName?.trim().toLowerCase();
      const orderedGroups = wantGroup
        ? [...item.modifierGroups].sort(
            (a, b) => (a.name.toLowerCase() === wantGroup ? 0 : 1) - (b.name.toLowerCase() === wantGroup ? 0 : 1)
          )
        : item.modifierGroups;
      for (const g of orderedGroups) {
        const hit = g.modifiers.find((opt) => opt.name.trim().toLowerCase() === m.name.trim().toLowerCase());
        if (hit) {
          foundGroup = g;
          foundMod = hit;
          break;
        }
      }
    }
    if (!foundGroup || !foundMod) {
      return { error: `"${m.name}" isn't available for ${item.name} any more.` };
    }

    const submittedGroup = m.groupName?.trim() || "";
    const sideTagged =
      isHalfAndHalfWizardItem(item.name) &&
      Boolean(
        halfAndHalfRemoveTicketSideFromGroupName(submittedGroup) ||
          halfAndHalfExtrasTicketSideFromGroupName(submittedGroup) ||
          /\((LEFT|RIGHT) half\)\s*$/i.test(submittedGroup) ||
          /^(Base|Sauce|Left half|Right half)\b/i.test(submittedGroup)
      );

    (selectedByGroup[foundGroup.id] ??= []).push({ id: foundMod.id, name: foundMod.name });
    matched.push({
      id: foundMod.id,
      name: foundMod.name,
      groupId: foundGroup.id,
      catalogGroupName: foundGroup.name,
      ticketGroupName: sideTagged ? submittedGroup : foundGroup.name,
      groupOrder: foundGroup.sortOrder,
      optionOrder: foundMod.sortOrder,
      sideTagged,
    });
  }

  const visible = visiblePizzaModifierGroups(item.name, item.modifierGroups, selectedByGroup);
  const visibleIds = new Set(visible.map((g) => g.id));
  for (const m of matched) {
    if (!visibleIds.has(m.groupId)) {
      return { error: `"${m.name}" doesn't match the selected size for ${item.name}.` };
    }
  }

  if (isHalfAndHalfWizardItem(item.name)) {
    const sizeGroup = item.modifierGroups.find((g) => g.name.trim().toLowerCase() === "size");
    if (sizeGroup && sizeGroup.minSelect > 0 && (selectedByGroup[sizeGroup.id]?.length ?? 0) < sizeGroup.minSelect) {
      return { error: `Choose a size for ${item.name}.` };
    }
    const baseGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "base");
    if (baseGroups.length && baseGroups.every((g) => (selectedByGroup[g.id]?.length ?? 0) === 0)) {
      return { error: `Choose a pizza base for ${item.name}.` };
    }
    const sauceGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "sauce");
    if (sauceGroups.length && sauceGroups.every((g) => (selectedByGroup[g.id]?.length ?? 0) === 0)) {
      return { error: `Choose a pizza sauce for ${item.name}.` };
    }
    const halvesGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "halves");
    if (halvesGroups.length) {
      const leftPick = halvesGroups.some((g) => /\bleft\b/i.test(g.name) && (selectedByGroup[g.id]?.length ?? 0) > 0);
      const rightPick = halvesGroups.some((g) => /\bright\b/i.test(g.name) && (selectedByGroup[g.id]?.length ?? 0) > 0);
      if (!leftPick || !rightPick) {
        return { error: `Choose both halves for ${item.name}.` };
      }
    }
  } else {
    for (const g of visible) {
      const count = selectedByGroup[g.id]?.length ?? 0;
      if (count < g.minSelect) {
        return { error: `Please complete required options (${g.name}) for ${item.name}.` };
      }
      if (g.maxSelect > 0 && count > g.maxSelect) {
        return { error: `Too many options selected for ${g.name} on ${item.name}.` };
      }
    }
  }

  matched.sort((a, b) => a.groupOrder - b.groupOrder || a.groupId.localeCompare(b.groupId) || a.optionOrder - b.optionOrder);
  const priced = priceModifierPicks(
    item.name,
    item.modifierGroups,
    matched.map((mod) => ({
      modifierId: mod.id,
      name: mod.name,
      groupId: mod.groupId,
      groupName: mod.ticketGroupName,
    }))
  );

  if (isHalfAndHalfWizardItem(item.name) && matched.some((m) => !m.sideTagged)) {
    return {
      mods: prepareHalfAndHalfLineModifiers(
        item.name,
        priced.map((p) => ({ name: p.name, priceCents: p.priceCents, groupName: p.groupName }))
      ).mods,
    };
  }
  return {
    mods: priced.map((p) => ({ name: p.name, priceCents: p.priceCents, groupName: p.groupName })),
  };
}

function resolveDealLineModifiers(
  dealItemName: string,
  submitted: ModInput[],
  catalog: Awaited<ReturnType<typeof loadDealSourceCatalog>>
): { mods: { name: string; priceCents: number; groupName?: string }[] } | { error: string } {
  const inches = dealPizzaInches(dealItemName);
  if (!inches) return { error: `Unknown deal item ${dealItemName}.` };
  const slots = dealPizzaSlots(dealItemName);
  const perSlot: [ModInput[], ModInput[]] = [[], []];
  for (const m of submitted) {
    const slot = slots === 2 && /^second\s*·/i.test(m.groupName?.trim() || "") ? 1 : 0;
    perSlot[slot].push(m);
  }

  const allMods: { name: string; priceCents: number; groupName?: string }[] = [];
  const defaultSource = catalog.find((item) => item.name === "Pizza — Single") ?? catalog[0];

  for (let slot = 0; slot < slots; slot++) {
    const slotInputs = perSlot[slot];
    const matchedByItem: {
      sourceItem: (typeof catalog)[number];
      group: CatalogGroupRow;
      mod: CatalogGroupRow["modifiers"][number];
      submittedGroupName?: string;
    }[] = [];

    for (const m of slotInputs) {
      let hit: (typeof matchedByItem)[number] | undefined;
      if (m.id) {
        for (const source of catalog) {
          for (const g of source.modifierGroups) {
            if (g.name.trim().toLowerCase() === "size") continue;
            const gInch = modifierGroupInchSize(g.name);
            if (gInch !== null && gInch !== inches) continue;
            const mod = g.modifiers.find((opt) => opt.id === m.id);
            if (mod) {
              hit = { sourceItem: source, group: g, mod, submittedGroupName: m.groupName };
              break;
            }
          }
          if (hit) break;
        }
      }
      if (!hit && defaultSource) {
        for (const source of [defaultSource, ...catalog.filter((c) => c.id !== defaultSource.id)]) {
          for (const g of source.modifierGroups) {
            if (g.name.trim().toLowerCase() === "size") continue;
            const gInch = modifierGroupInchSize(g.name);
            if (gInch !== null && gInch !== inches) continue;
            const mod = g.modifiers.find((opt) => opt.name.trim().toLowerCase() === m.name.trim().toLowerCase());
            if (mod) {
              hit = { sourceItem: source, group: g, mod, submittedGroupName: m.groupName };
              break;
            }
          }
          if (hit) break;
        }
      }
      if (!hit) {
        return { error: `"${m.name}" isn't available for ${dealItemName} any more.` };
      }
      matchedByItem.push(hit);
    }

    const sourceItem = matchedByItem[0]?.sourceItem ?? defaultSource;
    if (!sourceItem) {
      return { error: `${dealItemName} options aren't configured for this shop.` };
    }
    if (matchedByItem.some((x) => x.sourceItem.id !== sourceItem.id)) {
      return { error: `Mixed pizza styles in one slot on ${dealItemName}.` };
    }

    const selectedByGroup: Record<string, { id: string; name: string }[]> = {};
    for (const x of matchedByItem) {
      (selectedByGroup[x.group.id] ??= []).push({ id: x.mod.id, name: x.mod.name });
    }

    const visible = bogoVisibleGroups(sourceItem, inches);
    const visibleIds = new Set(visible.map((g) => g.id));
    if (matchedByItem.some((x) => !visibleIds.has(x.group.id))) {
      return { error: `Invalid option for ${inches}" pizza in ${dealItemName}.` };
    }

    if (isHalfAndHalfWizardItem(sourceItem.name)) {
      const baseGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "base");
      if (baseGroups.length && baseGroups.every((g) => (selectedByGroup[g.id]?.length ?? 0) === 0)) {
        return { error: `Choose a pizza base for ${dealItemName}.` };
      }
      const sauceGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "sauce");
      if (sauceGroups.length && sauceGroups.every((g) => (selectedByGroup[g.id]?.length ?? 0) === 0)) {
        return { error: `Choose a pizza sauce for ${dealItemName}.` };
      }
      const halvesGroups = visible.filter((g) => halfAndHalfWizardStepForGroup(g.name) === "halves");
      if (halvesGroups.length) {
        const leftPick = halvesGroups.some((g) => /\bleft\b/i.test(g.name) && (selectedByGroup[g.id]?.length ?? 0) > 0);
        const rightPick = halvesGroups.some((g) => /\bright\b/i.test(g.name) && (selectedByGroup[g.id]?.length ?? 0) > 0);
        if (!leftPick || !rightPick) {
          return { error: `Choose both halves for ${dealItemName}.` };
        }
      }
    } else {
      for (const g of visible) {
        const count = selectedByGroup[g.id]?.length ?? 0;
        if (count < g.minSelect) {
          return { error: `Please complete required pizza options (${g.name}) for ${dealItemName}.` };
        }
        if (g.maxSelect > 0 && count > g.maxSelect) {
          return { error: `Too many options selected for ${g.name} on ${dealItemName}.` };
        }
      }
    }

    const sized = sizeModifier(sourceItem.modifierGroups, inches);
    const slotPicks: { modifierId?: string; name: string; groupId?: string; groupName?: string }[] = [];
    if (sized) {
      slotPicks.push({
        modifierId: sized.modifier.id,
        name: sized.modifier.name,
        groupId: sized.group.id,
        groupName: sized.group.name,
      });
    }
    const slotPrefix = slot === 0 ? "First" : "Second";
    for (const x of matchedByItem) {
      const rawGroup = x.submittedGroupName?.trim() || x.group.name;
      const ticketGroup =
        slots === 2 && !/^(first|second)\s*·/i.test(rawGroup)
          ? `${slotPrefix} · ${rawGroup}`
          : rawGroup;
      slotPicks.push({
        modifierId: x.mod.id,
        name: x.mod.name,
        groupId: x.group.id,
        groupName: ticketGroup,
      });
    }

    const priced = priceModifierPicks(sourceItem.name, sourceItem.modifierGroups, slotPicks).filter(
      (p) => (p.groupName ?? "").trim().toLowerCase() !== "size"
    );
    for (const p of priced) {
      allMods.push({ name: p.name, priceCents: p.priceCents, groupName: p.groupName });
    }
  }

  return { mods: allMods };
}

type OrderWithLines = Awaited<ReturnType<typeof prisma.onlineOrder.findFirstOrThrow<{ include: { lines: true } }>>>;

/** What the customer's tracking page may see: no phone, email or internal ids. */
function publicOrderView(
  order: OrderWithLines,
  store: { name: string; address: string | null; phone: string | null },
  estimate: string
) {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    fulfillment: order.fulfillment,
    customerName: order.customerName,
    deliveryAddress: order.deliveryAddress,
    deliveryFeeCents: order.deliveryFeeCents,
    subtotalCents: order.subtotalCents,
    taxCents: order.taxCents,
    totalCents: order.totalCents,
    cardBrand: order.cardBrand,
    cardLast4: order.cardLast4,
    receiptNumber: order.receiptNumber,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    estimate,
    lines: order.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents,
      modifiersJson: l.modifiersJson,
      note: l.note,
    })),
    store: { name: store.name, address: store.address, phone: store.phone },
  };
}

publicOrderingRouter.get("/orders/:token", async (req, res) => {
  const token = String(req.params.token);
  if (token.length < 16) return res.status(404).json({ error: "Not found" });
  const order = await prisma.onlineOrder.findFirst({
    where: { trackingToken: token },
    include: { lines: true, store: true },
  });
  if (!order) return res.status(404).json({ error: "Not found" });
  const settings = await readOrderingSettings(order.storeId);
  res.json(publicOrderView(order, order.store, estimateLabel(settings, order.fulfillment as "pickup")));
});

kitchenRouter.use(requireAuth);
kitchenRouter.use(async (req: AuthedRequest, res, next) => {
  const storeId = req.user!.storeId;
  const kitchen = await storeAllowsFeature(storeId, "kitchen");
  const ordering = await storeAllowsFeature(storeId, "online_ordering");
  if (!kitchen && !ordering) {
    return res.status(402).json({
      error: "Kitchen screen needs an active Complete or Multi plan. Upgrade in Settings → Billing.",
      feature: "kitchen",
    });
  }
  next();
});

kitchenRouter.get("/orders", async (req: AuthedRequest, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const recent = req.query.recent === "1";
  const orders = await prisma.onlineOrder.findMany({
    where: {
      storeId: req.user!.storeId,
      ...(recent
        ? { status: { in: ["completed", "cancelled"] }, updatedAt: { gte: new Date(Date.now() - 3 * 60 * 60 * 1000) } }
        : status
          ? { status }
          : { status: { in: ["pending", "accepted", "preparing", "ready"] } }),
    },
    include: { lines: true, ticket: true },
    orderBy: recent ? { updatedAt: "desc" } : { createdAt: "asc" },
    ...(recent ? { take: 12 } : {}),
  });
  res.setHeader("X-Server-Time", new Date().toISOString());
  res.json(orders);
});

/** The till sends a ticket to the kitchen screen. No payment is taken here. */
kitchenRouter.post("/orders", async (req: AuthedRequest, res) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(60),
      fulfillment: z.enum(["pickup", "dine_in", "delivery"]).default("dine_in"),
      note: z.string().max(300).optional(),
      ticketId: z.string().optional(),
      lines: z
        .array(
          z.object({
            variantId: z.string(),
            name: z.string().max(120),
            quantity: z.number().positive().max(999),
            unitPriceCents: z.number().int().default(0),
            modifiersJson: z.string().max(4000).default("[]"),
            note: z.string().max(200).nullable().optional(),
          })
        )
        .min(1)
        .max(100),
    })
    .parse(req.body);
  const storeId = req.user!.storeId;
  const variantIds = [...new Set(body.lines.map((l) => l.variantId))];
  const known = await prisma.variant.count({ where: { id: { in: variantIds }, item: { storeId } } });
  if (known !== variantIds.length) return res.status(400).json({ error: "Some items aren't on this store's menu." });
  if (body.ticketId && !(await prisma.ticket.count({ where: { id: body.ticketId, storeId } }))) {
    return res.status(404).json({ error: "Ticket not found" });
  }
  const count = await prisma.onlineOrder.count({ where: { storeId, channel: "till" } });
  const subtotal = body.lines.reduce((s, l) => s + Math.round(l.unitPriceCents * l.quantity), 0);
  const order = await prisma.onlineOrder.create({
    data: {
      storeId,
      ticketId: body.ticketId,
      orderNumber: `T-${100 + count + 1}`,
      customerName: body.name,
      fulfillment: body.fulfillment,
      channel: "till",
      status: "pending",
      note: body.note?.trim() || null,
      subtotalCents: subtotal,
      totalCents: subtotal,
      lines: {
        create: body.lines.map((l) => ({
          variantId: l.variantId,
          name: l.name,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          modifiersJson: l.modifiersJson,
          note: l.note ?? null,
        })),
      },
    },
    include: { lines: true },
  });
  if (body.ticketId) {
    await prisma.ticket.update({ where: { id: body.ticketId }, data: { kitchenStatus: "queued" } });
  }

  const kitchenText = buildKitchenTicketText({
    orderNumber: order.orderNumber,
    customerName: body.name,
    fulfillment: body.fulfillment,
    lines: order.lines,
    note: body.note,
  });
  await queueKitchenPrintJob({
    storeId,
    text: kitchenText,
    ticketId: body.ticketId,
  });

  res.status(201).json(order);
});

kitchenRouter.post("/ordering-image", async (req: AuthedRequest, res) => {
  if (!req.user || !["owner", "manager"].includes(req.user.role)) {
    return res.status(403).json({ error: "Only an owner or manager can change the order page." });
  }
  const body = z
    .object({
      kind: z.enum(["logo", "banner"]),
      image: z.string().min(32).max(1_800_000),
    })
    .parse(req.body);
  let saved: string;
  try {
    saved = await saveOrderingImage(req.user.storeId, body.kind, body.image);
  } catch (err) {
    const status = typeof err === "object" && err && "status" in err ? Number(err.status) : 400;
    return res.status(status || 400).json({ error: err instanceof Error ? err.message : "Could not save that image" });
  }
  const settings = await writeOrderingSettings(
    req.user.storeId,
    body.kind === "logo" ? { logoUrl: saved } : { bannerUrl: saved }
  );
  res.json({ ...settings, paused: isPaused(settings) });
});

kitchenRouter.get("/settings", async (req: AuthedRequest, res) => {
  const settings = await readOrderingSettings(req.user!.storeId);
  res.json({ ...settings, paused: isPaused(settings) });
});

/** Pause and prep time are for anyone in the kitchen; the rest is owner/manager. */
kitchenRouter.patch("/settings", async (req: AuthedRequest, res) => {
  const patch = orderingSettingsSchema.partial().parse(req.body);
  const managerOnly = Object.keys(patch).some((k) => k !== "pausedUntil" && k !== "prepMinutes");
  if (managerOnly && !["owner", "manager"].includes(req.user!.role)) {
    return res.status(403).json({ error: "Only an owner or manager can change delivery and order types." });
  }
  if (patch.pausedUntil && patch.pausedUntil !== "off" && !Number.isFinite(Date.parse(patch.pausedUntil))) {
    return res.status(400).json({ error: "Invalid pause time" });
  }
  const settings = await writeOrderingSettings(req.user!.storeId, patch);
  res.json({ ...settings, paused: isPaused(settings) });
});

kitchenRouter.get("/items", async (req: AuthedRequest, res) => {
  const items = await prisma.item.findMany({
    where: { storeId: req.user!.storeId, active: true },
    select: { id: true, name: true, soldOut: true, color: true, category: { select: { name: true } } },
    orderBy: [{ soldOut: "desc" }, { name: "asc" }],
  });
  res.json(items);
});

kitchenRouter.patch("/items/:id", owned("item"), async (req: AuthedRequest, res) => {
  const { soldOut } = z.object({ soldOut: z.boolean() }).parse(req.body);
  const item = await prisma.item.update({
    where: { id: String(req.params.id) },
    data: { soldOut },
    select: { id: true, name: true, soldOut: true },
  });
  res.json(item);
});

kitchenRouter.patch("/orders/:id", owned("onlineOrder"), async (req: AuthedRequest, res) => {
  const body = z
    .object({
      status: z.enum(["pending", "accepted", "preparing", "ready", "completed", "cancelled"]),
    })
    .parse(req.body);

  const kitchenMap: Record<string, string | null> = {
    pending: "queued",
    accepted: "queued",
    preparing: "preparing",
    ready: "ready",
    completed: "done",
    cancelled: null,
  };

  const order = await prisma.onlineOrder.update({
    where: { id: req.params.id },
    data: { status: body.status },
    include: { lines: true },
  });

  if (order.ticketId) {
    await prisma.ticket.update({
      where: { id: order.ticketId },
      data: {
        kitchenStatus: kitchenMap[body.status] ?? undefined,
        status: body.status === "cancelled" ? "voided" : order.cardLast4 ? "paid" : body.status === "completed" ? "open" : "held",
      },
    });
  }

  res.json(order);
});

kitchenRouter.post("/orders/:id/recall-ticket", owned("onlineOrder"), async (req: AuthedRequest, res) => {
  const order = await prisma.onlineOrder.findUniqueOrThrow({ where: { id: req.params.id } });
  if (!order.ticketId) return res.status(400).json({ error: "No ticket linked" });
  const ticket = await prisma.ticket.update({
    where: { id: order.ticketId },
    data: {
      status: order.cardLast4 ? "paid" : "open",
      kitchenStatus: order.status === "ready" ? "ready" : "preparing",
    },
    include: { lines: true },
  });
  res.json(ticket);
});

async function saveOrderingImage(storeId: string, kind: "logo" | "banner", dataUrl: string) {
  if (!/^[a-z0-9]+$/i.test(storeId)) {
    throw Object.assign(new Error("Invalid store"), { status: 400 });
  }
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw Object.assign(new Error("Use a PNG, JPEG, WebP, or GIF."), { status: 400 });
  }
  const ext = match[1] === "jpeg" ? "jpg" : match[1];
  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  const max = kind === "logo" ? 500_000 : 900_000;
  if (bytes.length < 32 || bytes.length > max) {
    throw Object.assign(new Error(kind === "logo" ? "Logo must be under 500 KB." : "Banner must be under 900 KB."), {
      status: 400,
    });
  }
  const mediaDir = await ensureOrderingMediaDir();
  const filename = `${storeId}-${kind}.${ext}`;
  await writeFile(path.join(mediaDir, filename), bytes);
  // Postgres copy survives Railway container redeploys that wipe ephemeral disk.
  await persistOrderingMediaBlob(storeId, kind, filename, bytes);
  return `/api/public/ordering-media/${filename}?v=${Date.now()}`;
}

function luhn(digits: string) {
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let value = Number(digits[i]);
    if (alternate) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function cardBrand(digits: string) {
  if (digits.startsWith("4")) return "Visa";
  if (/^5[1-5]/.test(digits) || /^2(?:2[2-9]|[3-6]\d|7[01]|720)/.test(digits)) return "Mastercard";
  if (/^3[47]/.test(digits)) return "Amex";
  if (/^6(?:011|5)/.test(digits)) return "Discover";
  return "Card";
}

function authorizeCard(card: { name: string; number: string; expMonth: number; expYear: number; cvc: string }) {
  const digits = card.number.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19 || !luhn(digits)) {
    return { error: "That card number isn't valid." };
  }
  if (!/^\d{3,4}$/.test(card.cvc)) return { error: "Check the security code." };
  if (!card.name.trim()) return { error: "Name on card is required." };
  const expires = new Date(card.expYear, card.expMonth, 0, 23, 59, 59);
  if (Number.isNaN(expires.getTime()) || expires.getTime() < Date.now()) {
    return { error: "This card is expired." };
  }
  return { brand: cardBrand(digits), last4: digits.slice(-4) };
}

async function sellStock(storeId: string, variantId: string, quantity: number, note: string, employeeId: string) {
  const level = await prisma.inventoryLevel.findUnique({
    where: { storeId_variantId: { storeId, variantId } },
  });
  if (level) {
    await prisma.inventoryLevel.update({
      where: { id: level.id },
      data: { quantity: level.quantity + quantity },
    });
  }
  await prisma.inventoryMovement.create({
    data: { storeId, variantId, type: "sale", quantity, note, employeeId },
  });
}
