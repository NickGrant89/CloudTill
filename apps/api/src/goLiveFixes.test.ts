import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import http from "node:http";
import test, { after, before } from "node:test";
import {
  consolidatedPizzaFromPriceCents,
  priceModifierPicks,
  sortDealOrSpecialModifierGroups,
} from "@cloudtill/shared";
import { prisma } from "./db.js";
import { signToken } from "./auth.js";
import { DEMO_COMPANY } from "./company.js";
import { createRateLimiter } from "./rateLimit.js";
import { getMockDriver, MockPrinterDriver } from "./printers/drivers.js";
import { verifyStripeWebhookSignature } from "./services/paymentGateway.js";
import { publicOrderingRouter } from "./routes/ordering.js";
import { publicTextPayRouter } from "./routes/textpay.js";
import { extrasRouter } from "./routes/extras.js";
import { backupRouter, buildStoreBackup } from "./routes/backup.js";
import { printersRouter } from "./routes/printers.js";

test("verifyStripeWebhookSignature validates HMAC and rejects tampering or stale timestamps", () => {
  const secret = "whsec_test_secret_12345";
  const payload = Buffer.from(JSON.stringify({ id: "evt_1", type: "checkout.session.completed" }), "utf8");
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.`).update(payload).digest("hex");

  assert.equal(verifyStripeWebhookSignature(payload, `t=${ts},v1=${sig}`, secret), true);
  assert.equal(verifyStripeWebhookSignature(Buffer.from('{"tampered":true}'), `t=${ts},v1=${sig}`, secret), false);
  const oldTs = ts - 600;
  const oldSig = crypto.createHmac("sha256", secret).update(`${oldTs}.`).update(payload).digest("hex");
  assert.equal(verifyStripeWebhookSignature(payload, `t=${oldTs},v1=${oldSig}`, secret), false);
  assert.equal(verifyStripeWebhookSignature(payload, `t=${ts},v1=${sig}`, ""), false);
});

test("consolidatedPizzaFromPriceCents reads smallest positive Size modifier price", () => {
  assert.equal(
    consolidatedPizzaFromPriceCents({
      name: "Pizza — Margherita",
      variants: [{ priceCents: 0 }],
      modifierGroups: [
        { name: "Size", modifiers: [{ priceCents: 1100 }, { priceCents: 900 }, { priceCents: 1300 }] },
      ],
    }),
    900
  );
  assert.equal(
    consolidatedPizzaFromPriceCents({
      name: "Garlic Bread",
      variants: [{ priceCents: 450 }],
      modifierGroups: [],
    }),
    450
  );
});

test("sortDealOrSpecialModifierGroups orders Pizza 1 before Pizza 2 and Base before Sauce/Extras", () => {
  const groups = [
    { name: "Pizza 2 Extras", sortOrder: 0 },
    { name: "Pizza 1 Sauce", sortOrder: 1 },
    { name: "Pizza 1 Base", sortOrder: 2 },
    { name: "Pizza 2 Base", sortOrder: 3 },
    { name: "Pizza 1 Toppings", sortOrder: 4 },
  ];
  const sorted = sortDealOrSpecialModifierGroups("Meal Deal 1", groups).map((g) => g.name);
  assert.deepEqual(sorted, [
    "Pizza 1 Base",
    "Pizza 1 Sauce",
    "Pizza 1 Toppings",
    "Pizza 2 Base",
    "Pizza 2 Extras",
  ]);
});

test("priceModifierPicks charges £0 for first 4 free CYO toppings and charges extras above 4", () => {
  const groups = [
    {
      id: "g_size",
      name: "Size",
      freeSelect: 0,
      modifiers: [{ id: "m_12", name: '12"', priceCents: 1100 }],
    },
    {
      id: "g_top",
      name: '12" Pizza Toppings',
      freeSelect: 4,
      modifiers: [
        { id: "t1", name: "Pepperoni", priceCents: 90 },
        { id: "t2", name: "Ham", priceCents: 90 },
        { id: "t3", name: "Mushroom", priceCents: 90 },
        { id: "t4", name: "Sweetcorn", priceCents: 90 },
        { id: "t5", name: "Jalapeno", priceCents: 90 },
      ],
    },
  ];
  const picks = [
    { modifierId: "m_12", name: '12"', groupId: "g_size", groupName: "Size" },
    { modifierId: "t1", name: "Pepperoni", groupId: "g_top", groupName: '12" Pizza Toppings' },
    { modifierId: "t2", name: "Ham", groupId: "g_top", groupName: '12" Pizza Toppings' },
    { modifierId: "t3", name: "Mushroom", groupId: "g_top", groupName: '12" Pizza Toppings' },
    { modifierId: "t4", name: "Sweetcorn", groupId: "g_top", groupName: '12" Pizza Toppings' },
    { modifierId: "t5", name: "Jalapeno", groupId: "g_top", groupName: '12" Pizza Toppings' },
  ];
  const priced = priceModifierPicks("Pizza — Create your own", groups, picks);
  const total = priced.reduce((sum, p) => sum + p.priceCents, 0);
  assert.equal(total, 1190);
});

test("createRateLimiter blocks requests past max within window", async () => {
  const app = express();
  app.get("/ping", createRateLimiter({ windowMs: 60_000, max: 2, message: "Too fast" }), (_req, res) => {
    res.json({ ok: true });
  });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  try {
    const r1 = await fetch(`http://127.0.0.1:${addr.port}/ping`);
    const r2 = await fetch(`http://127.0.0.1:${addr.port}/ping`);
    const r3 = await fetch(`http://127.0.0.1:${addr.port}/ping`);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("MockPrinterDriver records storeId per job for tenant isolation", async () => {
  const driver = new MockPrinterDriver();
  await driver.print(new Uint8Array([1, 2, 3]), { jobId: "j1", type: "receipt", storeId: "store-a" });
  await driver.print(new Uint8Array([4, 5, 6]), { jobId: "j2", type: "receipt", storeId: "store-b" });
  assert.equal(driver.jobs.filter((j) => j.storeId === "store-a").length, 1);
  assert.equal(driver.jobs.filter((j) => j.storeId === "store-b").length, 1);
});

let storeId = "";
let otherStoreId = "";
let variantId = "";
let dealVariantId = "";
let dealPizzaBaseModId = "";
let dealPizzaExtraModId = "";
let cyoVariantId = "";
let cyoSizeModId = "";
let cyoToppingModIds: string[] = [];
let payToken = "";
let ownerToken = "";
let cashierToken = "";
let server: http.Server;
let baseUrl = "";

before(async () => {
  const stale = await prisma.store.findMany({
    where: { OR: [{ slug: { startsWith: "test-golive-" } }, { slug: { startsWith: "test-other-" } }] },
    select: { id: true },
  });
  for (const s of stale) {
    await prisma.textPayLink.deleteMany({ where: { storeId: s.id } });
    await prisma.onlineOrderLine.deleteMany({ where: { order: { storeId: s.id } } });
    await prisma.onlineOrder.deleteMany({ where: { storeId: s.id } });
    await prisma.salePayment.deleteMany({ where: { sale: { storeId: s.id } } });
    await prisma.saleLine.deleteMany({ where: { sale: { storeId: s.id } } });
    await prisma.sale.deleteMany({ where: { storeId: s.id } });
    await prisma.ticketLine.deleteMany({ where: { ticket: { storeId: s.id } } });
    await prisma.ticket.deleteMany({ where: { storeId: s.id } });
    await prisma.modifier.deleteMany({ where: { group: { item: { storeId: s.id } } } });
    await prisma.modifierGroup.deleteMany({ where: { item: { storeId: s.id } } });
    await prisma.variant.deleteMany({ where: { item: { storeId: s.id } } });
    await prisma.item.deleteMany({ where: { storeId: s.id } });
    await prisma.category.deleteMany({ where: { storeId: s.id } });
    await prisma.setting.deleteMany({ where: { storeId: s.id } });
    await prisma.employee.deleteMany({ where: { storeId: s.id } });
    await prisma.paymentType.deleteMany({ where: { storeId: s.id } });
    await prisma.register.deleteMany({ where: { storeId: s.id } });
    await prisma.store.deleteMany({ where: { id: s.id } });
  }
  const slug = `test-golive-${Date.now()}`;
  const store = await prisma.store.create({
    data: {
      slug,
      name: "GoLive Test Shop",
      companyKey: "test-golive-co",
    },
  });
  storeId = store.id;

  const otherStore = await prisma.store.create({
    data: {
      slug: `test-other-${Date.now()}`,
      name: "Other Test Shop",
      companyKey: "test-other-co",
    },
  });
  otherStoreId = otherStore.id;

  await prisma.register.create({ data: { storeId, name: "Till 1" } });
  await prisma.paymentType.create({ data: { storeId, name: "Card", type: "card", enabled: true } });

  const owner = await prisma.employee.create({
    data: {
      storeId,
      email: `owner-${Date.now()}@test.local`,
      name: "Test Owner",
      pinHash: "secret-pin-hash-value",
      pinDisplay: "••••",
      role: "owner",
    },
  });
  const cashier = await prisma.employee.create({
    data: {
      storeId,
      email: `cashier-${Date.now()}@test.local`,
      name: "Test Cashier",
      pinHash: "secret-cashier-hash",
      pinDisplay: "••••",
      role: "cashier",
    },
  });

  ownerToken = signToken({
    sub: owner.id,
    storeId,
    role: "owner",
    email: owner.email,
    name: owner.name,
  });
  cashierToken = signToken({
    sub: cashier.id,
    storeId,
    role: "cashier",
    email: cashier.email,
    name: cashier.name,
  });

  await prisma.setting.createMany({
    data: [
      { storeId, key: "billing.plan", value: "pro" },
      { storeId, key: "billing.status", value: "active" },
      { storeId, key: "payments.stripe.secretKey", value: "" },
      { storeId, key: "delivery.webhookSecret", value: "whsec_do_not_export" },
      { storeId, key: "ordering.pickupEnabled", value: "true" },
      { storeId, key: "ordering.deliveryEnabled", value: "true" },
    ],
  });

  const cat = await prisma.category.create({ data: { storeId, name: "Pizzas" } });

  const marg = await prisma.item.create({
    data: {
      storeId,
      categoryId: cat.id,
      name: "Margherita",
      variants: { create: [{ name: "Default", sku: `SKU-${Date.now()}-1`, priceCents: 900 }] },
    },
    include: { variants: true },
  });
  variantId = marg.variants[0]!.id;

  const deal = await prisma.item.create({
    data: {
      storeId,
      categoryId: cat.id,
      name: 'Collection 12"',
      variants: { create: [{ name: "Default", sku: `SKU-${Date.now()}-2`, priceCents: 999 }] },
    },
    include: { variants: true },
  });
  dealVariantId = deal.variants[0]!.id;

  const pizza12 = await prisma.item.create({
    data: {
      storeId,
      categoryId: cat.id,
      name: "Pizza — Single",
      variants: { create: [{ name: "Default", sku: `SKU-${Date.now()}-3`, priceCents: 1100 }] },
      modifierGroups: {
        create: [
          {
            name: "Size",
            minSelect: 1,
            maxSelect: 1,
            modifiers: { create: [{ name: '12"', priceCents: 1100 }] },
          },
          {
            name: '12" Pizza Base',
            minSelect: 1,
            maxSelect: 1,
            modifiers: { create: [{ name: "Regular Crust", priceCents: 0 }] },
          },
          {
            name: '12" Extras',
            minSelect: 0,
            maxSelect: 10,
            modifiers: { create: [{ name: "Extra Cheese", priceCents: 90 }] },
          },
        ],
      },
    },
    include: { modifierGroups: { include: { modifiers: true } } },
  });
  dealPizzaBaseModId = pizza12.modifierGroups.find((g) => g.name.includes("Base"))!.modifiers[0]!.id;
  dealPizzaExtraModId = pizza12.modifierGroups.find((g) => g.name.includes("Extras"))!.modifiers[0]!.id;

  const cyo = await prisma.item.create({
    data: {
      storeId,
      categoryId: cat.id,
      name: "Pizza — Create your own",
      variants: { create: [{ name: "Default", sku: `SKU-${Date.now()}-4`, priceCents: 0 }] },
      modifierGroups: {
        create: [
          {
            name: "Size",
            minSelect: 1,
            maxSelect: 1,
            modifiers: { create: [{ name: '12"', priceCents: 1100 }] },
          },
          {
            name: '12" Pizza Toppings',
            minSelect: 0,
            maxSelect: 10,
            freeSelect: 4,
            modifiers: {
              create: [
                { name: "T1", priceCents: 90 },
                { name: "T2", priceCents: 90 },
                { name: "T3", priceCents: 90 },
                { name: "T4", priceCents: 90 },
                { name: "T5", priceCents: 90 },
              ],
            },
          },
        ],
      },
    },
    include: { variants: true, modifierGroups: { include: { modifiers: true } } },
  });
  cyoVariantId = cyo.variants[0]!.id;
  cyoSizeModId = cyo.modifierGroups.find((g) => g.name === "Size")!.modifiers[0]!.id;
  cyoToppingModIds = cyo.modifierGroups.find((g) => g.name.includes("Toppings"))!.modifiers.map((m) => m.id);

  const link = await prisma.textPayLink.create({
    data: {
      storeId,
      token: `tp-${Date.now()}`,
      amountCents: 1200,
      status: "pending",
      payUrl: "https://purepos.co.uk/pay/test",
    },
  });
  payToken = link.token;

  const app = express();
  app.use(express.json());
  app.use("/api/public", publicOrderingRouter);
  app.use("/api/public/pay", publicTextPayRouter);
  app.use("/api/extras", backupRouter);
  app.use("/api/extras", extrasRouter);
  app.use("/api/printers", printersRouter);

  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const ids = [storeId, otherStoreId].filter(Boolean);
  for (const id of ids) {
    await prisma.textPayLink.deleteMany({ where: { storeId: id } });
    await prisma.onlineOrderLine.deleteMany({ where: { order: { storeId: id } } });
    await prisma.onlineOrder.deleteMany({ where: { storeId: id } });
    await prisma.salePayment.deleteMany({ where: { sale: { storeId: id } } });
    await prisma.saleLine.deleteMany({ where: { sale: { storeId: id } } });
    await prisma.sale.deleteMany({ where: { storeId: id } });
    await prisma.ticketLine.deleteMany({ where: { ticket: { storeId: id } } });
    await prisma.ticket.deleteMany({ where: { storeId: id } });
    await prisma.modifier.deleteMany({ where: { group: { item: { storeId: id } } } });
    await prisma.modifierGroup.deleteMany({ where: { item: { storeId: id } } });
    await prisma.variant.deleteMany({ where: { item: { storeId: id } } });
    await prisma.item.deleteMany({ where: { storeId: id } });
    await prisma.category.deleteMany({ where: { storeId: id } });
    await prisma.setting.deleteMany({ where: { storeId: id } });
    await prisma.employee.deleteMany({ where: { storeId: id } });
    await prisma.paymentType.deleteMany({ where: { storeId: id } });
    await prisma.register.deleteMany({ where: { storeId: id } });
    await prisma.store.deleteMany({ where: { id } });
  }
  await prisma.$disconnect();
});

test("1.1 non-demo store without Stripe rejects online order with 402", async () => {
  const store = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
  const res = await fetch(`${baseUrl}/api/public/stores/${store.slug}/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customerName: "Alice",
      fulfillment: "pickup",
      lines: [{ variantId, quantity: 1, modifiers: [] }],
    }),
  });
  assert.equal(res.status, 402);
  const body = (await res.json()) as { error?: string };
  assert.match(body.error ?? "", /card payments|not set up|Stripe/i);
});

test("1.2 non-demo text-to-pay rejects unauthenticated /pay bypass with 403", async () => {
  const res = await fetch(`${baseUrl}/api/public/pay/${payToken}/pay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 403);
});

test("1.6 backup export requires owner and strips pinHash + sensitive settings", async () => {
  const cashierRes = await fetch(`${baseUrl}/api/extras/backup`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashierRes.status, 403);

  const ownerRes = await fetch(`${baseUrl}/api/extras/backup`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(ownerRes.status, 200);
  const json = (await ownerRes.json()) as {
    employees: Record<string, unknown>[];
    settings: { key: string }[];
  };
  assert.equal(json.employees.some((e) => "pinHash" in e), false);
  assert.equal(json.settings.some((s) => s.key === "delivery.webhookSecret"), false);

  const direct = await buildStoreBackup(storeId);
  assert.equal(direct.employees.some((e) => "pinHash" in (e as Record<string, unknown>)), false);
});

test("1.6 /api/printers/mock/log requires auth and filters to caller storeId", async () => {
  const unauth = await fetch(`${baseUrl}/api/printers/mock/log`);
  assert.equal(unauth.status, 401);

  await getMockDriver().print(new Uint8Array([1, 2, 3]), { jobId: "mine", type: "receipt", storeId });
  await getMockDriver().print(new Uint8Array([9, 8, 7]), {
    jobId: "theirs",
    type: "receipt",
    storeId: otherStoreId,
  });

  const authed = await fetch(`${baseUrl}/api/printers/mock/log`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(authed.status, 200);
  const body = (await authed.json()) as { jobs: { storeId?: string }[] };
  assert.ok(body.jobs.length >= 1);
  assert.equal(body.jobs.some((j) => j.storeId && j.storeId !== storeId), false);
});

test("1.7 demo-reset is blocked with 403 for non-demo store", async () => {
  const res = await fetch(`${baseUrl}/api/extras/demo-reset`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ownerToken}`,
    },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 403);
});

test("1.3 & 1.4 server validates & prices deal modifiers and CYO 4-free + extra toppings", async () => {
  const store = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
  // Temporarily mark store as demo companyKey to exercise demo checkout end-to-end with deal + CYO lines
  await prisma.store.update({ where: { id: storeId }, data: { companyKey: DEMO_COMPANY } });
  try {
    const res = await fetch(`${baseUrl}/api/public/stores/${store.slug}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Bob",
        fulfillment: "pickup",
        lines: [
          {
            variantId: dealVariantId,
            quantity: 1,
            modifiers: [
              { id: dealPizzaBaseModId, name: "Regular Crust", priceCents: 0, groupName: "Pizza · 12\" Pizza Base" },
              { id: dealPizzaExtraModId, name: "Extra Cheese", priceCents: 0, groupName: "Pizza · 12\" Extras" },
            ],
          },
          {
            variantId: cyoVariantId,
            quantity: 1,
            modifiers: [
              { id: cyoSizeModId, name: '12"', priceCents: 0, groupName: "Size" },
              ...cyoToppingModIds.map((id, i) => ({
                id,
                name: `T${i + 1}`,
                priceCents: 0, // tampered £0 from client — server must price 5th topping at 90p!
                groupName: '12" Pizza Toppings',
              })),
            ],
          },
        ],
      }),
    });
    const created = (await res.json()) as {
      error?: string;
      order?: { totalCents: number };
    };
    assert.equal(res.status, 201, `Unexpected status ${res.status}: ${JSON.stringify(created)}`);
    // Deal base (999) + Extra Cheese (90) + CYO 12" (1100) + 5th topping (90) = 2279
    assert.equal(created.order!.totalCents, 2279);
  } finally {
    await prisma.store.update({ where: { id: storeId }, data: { companyKey: "test-golive-co" } });
  }
});
