import { prisma } from "./db.js";
import { tidyGaPizzaCatalog } from "./gaPizzaCatalogTidy.js";
import { readOrderingSettings, writeOrderingSettings } from "./services/orderingSettings.js";

const GA_GOLIVE_REPAIR_KEY = "catalog.ga.golive.v1";

/**
 * Idempotent one-time go-live repair for G&A Pizza (`g-a`):
 * - Hides £0.00 legacy chicken items and redundant Half & half (CYO)
 * - Removes duplicate Remove Topping 2, fixes typos ("Brest", `12 "`), sorts Meal Deals
 * - Configures default Luton delivery area when deliveryAreas is empty
 */
export async function repairGaGoLiveData() {
  const store = await prisma.store.findUnique({ where: { slug: "g-a" } });
  if (!store) return null;

  const already = await prisma.setting.findUnique({
    where: { storeId_key: { storeId: store.id, key: GA_GOLIVE_REPAIR_KEY } },
  });
  if (already?.value === "done") return { skipped: true as const };

  const tidyReport = await tidyGaPizzaCatalog(store.id, false);
  const ordering = await readOrderingSettings(store.id);
  let configuredDeliveryAreas = false;
  if (ordering.deliveryAreas.length === 0) {
    await writeOrderingSettings(store.id, {
      deliveryAreas: [
        {
          id: "da_luton_local",
          name: "Stopsley & Luton (LU1–LU4)",
          enabled: true,
          ruleType: "postcode",
          postcodes: ["LU1", "LU2", "LU3", "LU4"],
          radiusMiles: 4,
          centerPostcode: "LU2 9YA",
          feeCents: ordering.deliveryFeeCents > 0 ? ordering.deliveryFeeCents : 399,
          minimumCents: 0,
        },
      ],
    });
    configuredDeliveryAreas = true;
  }

  await prisma.setting.upsert({
    where: { storeId_key: { storeId: store.id, key: GA_GOLIVE_REPAIR_KEY } },
    create: { storeId: store.id, key: GA_GOLIVE_REPAIR_KEY, value: "done" },
    update: { value: "done" },
  });

  return { skipped: false as const, tidyReport, configuredDeliveryAreas };
}
