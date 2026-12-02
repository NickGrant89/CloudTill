import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { requireAuth, requireRole, type AuthedRequest } from "../auth.js";
import { DEMO_COMPANY } from "../company.js";
import { createRateLimiter } from "../rateLimit.js";
import {
  fetchStripeCheckoutSession,
  resolveStripeSecretKey,
  verifyStripeWebhookSignature,
} from "../services/paymentGateway.js";
import {
  completeTextPay,
  createTextPayLink,
  textPayStatusForStore,
} from "../services/textPay.js";
import { finalizeOnlineOrderFromStripeSession } from "./ordering.js";

export const textPayRouter = Router();
export const publicTextPayRouter = Router();

const publicPayLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 25,
  message: "Too many payment attempts. Please wait a few minutes and try again.",
});

textPayRouter.use(requireAuth);

textPayRouter.get("/status", async (req: AuthedRequest, res) => {
  res.json(await textPayStatusForStore(req.user!.storeId));
});

textPayRouter.get("/links", async (req: AuthedRequest, res) => {
  const links = await prisma.textPayLink.findMany({
    where: { storeId: req.user!.storeId },
    orderBy: { createdAt: "desc" },
    take: 40,
  });
  res.json(links);
});

textPayRouter.post("/links", requireRole("owner", "manager", "cashier"), async (req: AuthedRequest, res) => {
  const body = z
    .object({
      ticketId: z.string().optional(),
      amountCents: z.number().int().positive().optional(),
      phone: z.string().optional(),
      customerName: z.string().optional(),
      note: z.string().optional(),
      sendSms: z.boolean().optional(),
    })
    .parse(req.body ?? {});

  let amountCents = body.amountCents;
  let customerName = body.customerName;
  let ticketId = body.ticketId;

  if (ticketId) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, storeId: req.user!.storeId },
      include: { lines: true, customer: true },
    });
    if (!ticket) return res.status(404).json({ error: "Ticket not found" });
    if (ticket.status === "paid") return res.status(400).json({ error: "Ticket already paid" });
    if (!ticket.lines.length) return res.status(400).json({ error: "Ticket has no lines" });

    amountCents = amountCents ?? (await computeTicketDue(ticket.id));
    customerName = customerName || ticket.customer?.name || ticket.name;
  }

  if (amountCents == null || amountCents < 1) {
    return res.status(400).json({ error: "Provide ticketId or amountCents" });
  }

  try {
    const result = await createTextPayLink({
      storeId: req.user!.storeId,
      amountCents,
      ticketId,
      phone: body.phone,
      customerName,
      note: body.note,
      createdById: req.user!.sub,
      sendSms: body.sendSms,
    });
    res.status(201).json({
      ok: true,
      message: result.smsError
        ? `Link ready · ${result.smsError}`
        : result.link.status === "sent"
          ? "Payment link texted"
          : "Payment link ready — copy to send",
      ...result,
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Could not create link" });
  }
});

textPayRouter.get("/links/:id", async (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  const link = await prisma.textPayLink.findFirst({
    where: { id, storeId: req.user!.storeId },
  });
  if (!link) return res.status(404).json({ error: "Not found" });
  res.json(link);
});

textPayRouter.post("/links/:id/mark-paid", requireRole("owner", "manager", "cashier"), async (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  const link = await prisma.textPayLink.findFirst({
    where: { id, storeId: req.user!.storeId },
  });
  if (!link) return res.status(404).json({ error: "Not found" });
  try {
    const result = await completeTextPay(link.id, { employeeId: req.user!.sub });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Could not mark paid" });
  }
});

async function computeTicketDue(ticketId: string) {
  const ticket = await prisma.ticket.findUniqueOrThrow({
    where: { id: ticketId },
    include: { lines: true },
  });
  let subtotal = 0;
  for (const l of ticket.lines) {
    let mods: { priceCents: number }[] = [];
    try {
      mods = JSON.parse(l.modifiersJson || "[]");
    } catch {
      mods = [];
    }
    const modSum = mods.reduce((s, m) => s + (m.priceCents || 0), 0);
    subtotal += Math.round((l.unitPriceCents + modSum) * l.quantity) - l.discountCents;
  }
  const tax = await prisma.tax.findFirst({ where: { storeId: ticket.storeId, enabled: true } });
  let taxCents = 0;
  if (tax) {
    const { calcTax } = await import("../money.js");
    taxCents = calcTax(subtotal - ticket.discountCents, tax.rateBps, tax.inclusive);
  }
  return subtotal - ticket.discountCents + taxCents + ticket.tipCents;
}

/** Public: fetch link status / details (verifying Stripe Checkout session_id on return if present) */
publicTextPayRouter.get("/:token", async (req, res) => {
  const token = String(req.params.token);
  let link = await prisma.textPayLink.findUnique({
    where: { token },
    include: { store: { select: { id: true, name: true, currency: true, phone: true, companyKey: true } } },
  });
  if (!link) return res.status(404).json({ error: "Payment link not found" });

  const sessionId = typeof req.query.session_id === "string" ? req.query.session_id.trim() : "";
  if (sessionId && link.stripeSessionId && sessionId === link.stripeSessionId && link.status !== "paid") {
    const stripeSecret = await resolveStripeSecretKey(link.storeId);
    if (stripeSecret) {
      try {
        const session = await fetchStripeCheckoutSession(sessionId, stripeSecret);
        if (
          session.paymentStatus === "paid" &&
          (session.amountTotal === null || session.amountTotal === link.amountCents)
        ) {
          await completeTextPay(link.id);
          link = await prisma.textPayLink.findUniqueOrThrow({
            where: { id: link.id },
            include: { store: { select: { id: true, name: true, currency: true, phone: true, companyKey: true } } },
          });
        }
      } catch (e) {
        console.error("text-pay session verify failed", e);
      }
    }
  }

  res.json({
    token: link.token,
    status: link.status,
    amountCents: link.amountCents,
    currency: link.currency,
    customerName: link.customerName,
    note: link.note,
    payUrl: link.payUrl,
    stripeCheckout: Boolean(link.stripeSessionId),
    demoMode: link.store.companyKey === DEMO_COMPANY,
    store: {
      name: link.store.name,
      currency: link.store.currency,
      phone: link.store.phone,
    },
    paidAt: link.paidAt,
  });
});

/** Public: customer confirms demo payment (only allowed for demo shop without Stripe Checkout) */
publicTextPayRouter.post("/:token/pay", publicPayLimiter, async (req, res) => {
  const token = String(req.params.token);
  const link = await prisma.textPayLink.findUnique({
    where: { token },
    include: { store: { select: { id: true, companyKey: true } } },
  });
  if (!link) return res.status(404).json({ error: "Payment link not found" });
  if (link.status === "paid") return res.json({ ok: true, alreadyPaid: true });
  if (link.stripeSessionId) {
    return res.status(400).json({
      error: "This link uses Stripe Checkout — open the pay URL to complete card payment.",
      payUrl: link.payUrl,
    });
  }
  if (link.store.companyKey !== DEMO_COMPANY) {
    return res.status(403).json({
      error: "Online card payments aren't set up for this shop yet. Please contact the shop.",
    });
  }
  try {
    const result = await completeTextPay(link.id);
    res.json({
      ok: true,
      message: "Payment recorded",
      receiptNumber: "receiptNumber" in result ? result.receiptNumber : undefined,
      status: "paid",
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Payment failed" });
  }
});

/** Stripe webhook (Checkout session completed for Text-to-Pay and Online Orders) */
publicTextPayRouter.post("/stripe/webhook", async (req: Request, res: Response) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (secret) {
    const sig = String(req.headers["stripe-signature"] || "");
    if (!rawBody || !verifyStripeWebhookSignature(rawBody, sig, secret)) {
      return res.status(400).json({ error: "Invalid Stripe signature" });
    }
  }

  const event = req.body as {
    type?: string;
    data?: {
      object?: {
        id?: string;
        client_reference_id?: string;
        metadata?: { purepos_token?: string; purepos_order_token?: string };
        payment_status?: string;
      };
    };
  };

  if (event?.type === "checkout.session.completed" || event?.type === "checkout.session.async_payment_succeeded") {
    const obj = event.data?.object;
    const sessionId = obj?.id?.trim() || "";
    const textPayToken = obj?.metadata?.purepos_token || (!obj?.metadata?.purepos_order_token ? obj?.client_reference_id : undefined);

    if (textPayToken) {
      const link = await prisma.textPayLink.findUnique({ where: { token: textPayToken } });
      if (link && link.status !== "paid") {
        try {
          let verified = Boolean(secret) && obj?.payment_status === "paid";
          if (!verified && sessionId && link.stripeSessionId === sessionId) {
            const stripeSecret = await resolveStripeSecretKey(link.storeId);
            if (stripeSecret) {
              const session = await fetchStripeCheckoutSession(sessionId, stripeSecret);
              verified =
                session.paymentStatus === "paid" &&
                (session.amountTotal === null || session.amountTotal === link.amountCents);
            }
          }
          if (verified) await completeTextPay(link.id);
        } catch (e) {
          console.error("text-pay webhook complete failed", e);
        }
      }
    }

    if (sessionId) {
      try {
        await finalizeOnlineOrderFromStripeSession(sessionId);
      } catch (e) {
        console.error("online-order webhook finalize failed", e);
      }
    }
  }
  res.json({ received: true });
});
