import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureOrderingMediaDir } from "./orderingMediaPath.js";
import { restoreOrderingMediaFromDatabase } from "./orderingMediaPersist.js";
import { authRouter } from "./routes/auth.js";
import { catalogRouter } from "./routes/catalog.js";
import { posRouter } from "./routes/pos.js";
import { shiftsRouter } from "./routes/shifts.js";
import { inventoryRouter } from "./routes/inventory.js";
import { customersRouter } from "./routes/customers.js";
import { employeesRouter } from "./routes/employees.js";
import { salesRouter } from "./routes/sales.js";
import { reportsRouter } from "./routes/reports.js";
import { settingsRouter } from "./routes/settings.js";
import { giftCardsRouter } from "./routes/giftcards.js";
import { timeClockRouter } from "./routes/timeclock.js";
import { kitchenRouter, publicOrderingRouter } from "./routes/ordering.js";
import { printersRouter } from "./routes/printers.js";
import { extrasRouter } from "./routes/extras.js";
import { importRouter } from "./routes/import.js";
import { billingRouter, publicBillingRouter } from "./routes/billing.js";
import { adminRouter } from "./routes/admin.js";
import { backupRouter } from "./routes/backup.js";
import { deliveryRouter, publicDeliveryRouter } from "./routes/delivery.js";
import { textPayRouter, publicTextPayRouter } from "./routes/textpay.js";
import { prisma } from "./db.js";
import { backfillCompanyKeys } from "./company.js";
import { migrateBillingEntitlements } from "./routes/billing.js";
import { syncModifierGroupSortOrders } from "./modifierFolders.js";
import { orderingHostMiddleware } from "./orderingHost.js";
import { installAsyncHandlers } from "./expressAsync.js";
import { repairGaGoLiveData } from "./gaGoLiveRepair.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

/** Express 4 does not forward rejections from async handlers to the error middleware. */
process.on("unhandledRejection", (reason) => {
  console.error("unhandledRejection", reason);
});

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || "0.0.0.0";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ADMIN_HOST = process.env.ADMIN_HOST?.trim().toLowerCase() || "";
const MAIN_SITE = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "") || "https://purepos.co.uk";

const ALLOWED_ORIGINS = new Set(
  [
    "https://purepos.co.uk",
    "https://www.purepos.co.uk",
    process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, ""),
    process.env.STAGING_BASE_URL?.trim().replace(/\/$/, ""),
    ADMIN_HOST ? `https://${ADMIN_HOST}` : "",
  ].filter(Boolean) as string[]
);

function isOriginAllowed(origin: string): boolean {
  const clean = origin.replace(/\/$/, "");
  if (ALLOWED_ORIGINS.has(clean)) return true;
  if (process.env.NODE_ENV !== "production" && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) {
    return true;
  }
  return false;
}

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || isOriginAllowed(origin)) return callback(null, true);
      // Allow store custom ordering domains over HTTPS
      try {
        const parsed = new URL(origin);
        if (parsed.protocol === "https:") {
          prisma.store
            .findUnique({ where: { customDomain: parsed.hostname.toLowerCase() }, select: { id: true } })
            .then((hit) => callback(null, Boolean(hit)))
            .catch(() => callback(null, false));
          return;
        }
      } catch {
        // invalid Origin URL
      }
      callback(null, false);
    },
    credentials: true,
  })
);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' https://api.stripe.com",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self' https://checkout.stripe.com",
    ].join("; ")
  );
  if (req.secure || req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

/** admin.<domain> serves only the platform admin panel; ADMIN_HOST moves /admin there once its DNS is live. */
app.use((req, res, next) => {
  const host = (req.hostname || "").toLowerCase();
  const onAdminHost = host.startsWith("admin.") || (ADMIN_HOST !== "" && host === ADMIN_HOST);
  if (onAdminHost) {
    if (req.path === "/" || req.path === "/admin" || req.path === "/admin/") {
      return res.sendFile(path.join(__dirname, "../public/admin.html"));
    }
    if (req.path.startsWith("/api/admin") || req.path === "/api/health") return next();
    return res.redirect(302, MAIN_SITE + req.originalUrl);
  }
  if (ADMIN_HOST && (req.path === "/admin" || req.path === "/admin/")) {
    return res.redirect(302, `https://${ADMIN_HOST}/`);
  }
  next();
});

app.use(orderingHostMiddleware());

app.use(
  express.json({
    limit: "2mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);
/** Logo/banner files; missing files must 404 quietly (not 500 ENOENT). Persist via ORDERING_MEDIA_DIR volume. */
const orderingMediaReady = ensureOrderingMediaDir().then((dir) => ({
  dir,
  serve: express.static(dir, { maxAge: "1h", fallthrough: true, index: false }),
}));
app.use("/api/public/ordering-media", async (req, res, next) => {
  try {
    const { serve } = await orderingMediaReady;
    serve(req, res, () => {
      res.status(404).type("text/plain").send("Not found");
    });
  } catch (err) {
    next(err);
  }
});
app.use(express.static(path.join(__dirname, "../public")));

app.get("/api/health", async (_req, res) => {
  let database: "ok" | "error" = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    database = "error";
  }
  res.json({
    ok: database === "ok",
    service: "purepos-api",
    product: process.env.PRODUCT_NAME || "PurePOS",
    domain: process.env.PRODUCT_DOMAIN || "purepos.co.uk",
    version: "0.10.160",
    database,
    time: new Date().toISOString(),
  });
});

app.get(["/guides", "/guides/", "/guide", "/guide/"], (_req, res) => {
  res.sendFile(path.join(__dirname, "../public/guides.html"));
});

app.get(["/pricing", "/pricing/"], (_req, res) => {
  res.redirect(302, "/#pricing");
});

app.get(["/signup", "/signup/"], (_req, res) => {
  res.redirect(302, "/#pricing");
});

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(__dirname, "../public/admin.html"));
});
app.get("/admin/", (_req, res) => {
  res.sendFile(path.join(__dirname, "../public/admin.html"));
});
app.get("/pay/:token", (_req, res) => {
  res.sendFile(path.join(__dirname, "../public/pay.html"));
});

/** Hosted all-in-one: static till / BO / ordering / marketing (see Dockerfile.webapp). */
const webRoot = path.join(__dirname, "../web");
function mountSpa(routeBase: string, folder: string) {
  const dir = path.join(webRoot, folder);
  const index = path.join(dir, "index.html");
  app.use(
    routeBase,
    express.static(dir, { index: false }),
    (req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      res.sendFile(index, (err) => (err ? next() : undefined));
    }
  );
}
mountSpa("/pos", "pos");
mountSpa("/bo", "bo");
mountSpa("/order", "order");
app.use(express.static(path.join(webRoot, "marketing")));

const apiRouters = [
  authRouter,
  catalogRouter,
  posRouter,
  shiftsRouter,
  inventoryRouter,
  customersRouter,
  employeesRouter,
  salesRouter,
  reportsRouter,
  settingsRouter,
  giftCardsRouter,
  timeClockRouter,
  publicOrderingRouter,
  publicBillingRouter,
  publicDeliveryRouter,
  publicTextPayRouter,
  billingRouter,
  adminRouter,
  backupRouter,
  kitchenRouter,
  deliveryRouter,
  textPayRouter,
  printersRouter,
  extrasRouter,
  importRouter,
];
for (const r of apiRouters) installAsyncHandlers(r);

app.use("/api/auth", authRouter);
app.use("/api/catalog", catalogRouter);
app.use("/api/pos", posRouter);
app.use("/api/shifts", shiftsRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/customers", customersRouter);
app.use("/api/employees", employeesRouter);
app.use("/api/sales", salesRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/settings", settingsRouter);
app.use("/api/gift-cards", giftCardsRouter);
app.use("/api/time-clock", timeClockRouter);
app.use("/api/public", publicOrderingRouter);
app.use("/api/public", publicBillingRouter);
app.use("/api/public/delivery", publicDeliveryRouter);
app.use("/api/public/pay", publicTextPayRouter);
app.use("/api/billing", billingRouter);
app.use("/api/admin", adminRouter);
app.use("/api/extras", backupRouter);
app.use("/api/kitchen", kitchenRouter);
app.use("/api/delivery", deliveryRouter);
app.use("/api/text-pay", textPayRouter);
app.use("/api/printers", printersRouter);
app.use("/api/extras", extrasRouter);
app.use("/api/import", importRouter);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  if (err && typeof err === "object" && "name" in err && (err as { name: string }).name === "ZodError") {
    return res.status(400).json({ error: "Validation error", details: err });
  }
  const message = err instanceof Error ? err.message : "Server error";
  res.status(500).json({ error: message });
});

backfillCompanyKeys()
  .then(() => migrateBillingEntitlements())
  .then(async () => {
    const stores = await prisma.store.findMany({ select: { id: true } });
    for (const store of stores) {
      await syncModifierGroupSortOrders(store.id);
    }
  })
  .then(() => repairGaGoLiveData())
  .then(() => restoreOrderingMediaFromDatabase())
  .catch((err) => console.error("startup backfill failed", err));

app.listen(PORT, HOST, () => {
  console.log(`PurePOS API listening on http://${HOST}:${PORT}`);
  console.log(`Home http://${HOST}:${PORT}/  (plans at /#pricing)`);
});
