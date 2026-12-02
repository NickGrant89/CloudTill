import { HALF_AND_HALF_PRESET_ITEM, sortDealOrSpecialModifierGroups } from "@cloudtill/shared";
import { prisma } from "./db.js";
import { TILL_LAYOUT } from "./pizzaTillLayout.js";

export const GENERIC_PIZZA_HIDE = [
  "Single pizza",
  "Half and half",
  "Half and half pizza option",
  "Half and half create your own",
  "Pizza — Half & half (CYO)",
] as const;

const ZERO_PRICE_CHICKEN_DEACTIVATE = [
  "5 Pcs Chicken & Chips",
  "7 Pcs Chicken & Chips",
] as const;

function nameVariants(name: string): string[] {
  return [...new Set([name, name.replace(/"/g, '"'), name.replace(/"/g, '"'), name.replace(/\u201d/g, '"')])];
}

function isLoyverseHalfAndHalfItem(name: string): boolean {
  if (!/half\s*&\s*half/i.test(name) || /cyo/i.test(name)) return false;
  return /(\d+)\s*(?:”|")/.test(name);
}

function isHalfAndHalfTidyTarget(name: string): boolean {
  if (name.trim() === HALF_AND_HALF_PRESET_ITEM) return true;
  return isLoyverseHalfAndHalfItem(name);
}

function shouldUnassignGroup(itemName: string, groupName: string): boolean {
  if (itemName.trim() === HALF_AND_HALF_PRESET_ITEM) {
    const rule = TILL_LAYOUT[HALF_AND_HALF_PRESET_ITEM];
    return rule ? rule.drop(groupName) : false;
  }
  return shouldUnassignFromHalfAndHalf(groupName);
}

export function shouldUnassignFromHalfAndHalf(groupName: string): boolean {
  const n = groupName.trim().toLowerCase();
  if (n === "size") return true;
  if (/^(\d+)\s*(?:”|")\s*size$/i.test(groupName)) return true;
  if (n === "pizza" || n === "left half" || n === "right half") return true;
  if (n === "left sauce" || n === "right sauce" || n === "left toppings" || n === "right toppings") return true;
  if (n === "extra options") return true;
  if (/pizza options/i.test(groupName) && !/half/i.test(groupName)) return true;
  if (/extra toppings/i.test(groupName) && !/half/i.test(groupName)) return true;
  return false;
}

async function findItemByNames(storeId: string, names: readonly string[]) {
  for (const name of names) {
    for (const variant of nameVariants(name)) {
      const row = await prisma.item.findFirst({ where: { storeId, name: variant } });
      if (row) return row;
    }
  }
  return null;
}

export type GaPizzaCatalogTidyReport = {
  storeId: string;
  dryRun: boolean;
  hidden: string[];
  unassignedGeneric: { item: string; groups: string[] }[];
  halfAndHalf: { item: string; before: number; after: number; removed: string[]; kept: string[] }[];
  zeroPriceHidden: string[];
  typosFixed: string[];
  dealsReordered: string[];
  cyoStillActive: string[];
  message: string;
};

/** Hide generic/duplicate pizza tiles, £0 unfinished chicken items, typos, and sort Meal Deal groups (G&A). */
export async function tidyGaPizzaCatalog(storeId: string, dryRun = false): Promise<GaPizzaCatalogTidyReport> {
  const hidden: string[] = [];
  const unassignedGeneric: { item: string; groups: string[] }[] = [];
  const zeroPriceHidden: string[] = [];
  const typosFixed: string[] = [];
  const dealsReordered: string[] = [];

  for (const name of GENERIC_PIZZA_HIDE) {
    const item = await findItemByNames(storeId, [name]);
    if (!item) continue;
    const groups = await prisma.modifierGroup.findMany({
      where: { itemId: item.id },
      select: { id: true, name: true },
    });
    if (!dryRun) {
      if (item.active) {
        await prisma.item.update({ where: { id: item.id }, data: { active: false } });
        await prisma.variant.updateMany({ where: { itemId: item.id }, data: { active: false } });
      }
      if (name !== "Pizza — Half & half (CYO)") {
        for (const g of groups) {
          await prisma.modifier.deleteMany({ where: { groupId: g.id } });
          await prisma.modifierGroup.delete({ where: { id: g.id } });
        }
      }
    }
    hidden.push(item.name);
    unassignedGeneric.push({ item: item.name, groups: groups.map((g) => g.name) });
  }

  for (const name of ZERO_PRICE_CHICKEN_DEACTIVATE) {
    const item = await prisma.item.findFirst({
      where: { storeId, name, active: true },
      include: { variants: { where: { active: true } } },
    });
    if (!item) continue;
    const allZero = item.variants.length > 0 && item.variants.every((v) => v.priceCents === 0);
    if (!allZero) continue;
    zeroPriceHidden.push(item.name);
    if (!dryRun) {
      await prisma.item.update({ where: { id: item.id }, data: { active: false } });
      await prisma.variant.updateMany({ where: { itemId: item.id }, data: { active: false } });
    }
  }

  const halfAndHalf: GaPizzaCatalogTidyReport["halfAndHalf"] = [];
  const hhItems = await prisma.item.findMany({
    where: { storeId, active: true },
    include: { modifierGroups: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });

  for (const item of hhItems) {
    if (!isHalfAndHalfTidyTarget(item.name)) continue;
    const before = item.modifierGroups.length;
    const removed: string[] = [];
    const kept: string[] = [];
    for (const group of item.modifierGroups) {
      const isDuplicateRemove2 =
        item.name.trim() === HALF_AND_HALF_PRESET_ITEM &&
        group.name.trim().toLowerCase() === "remove topping 2" &&
        item.modifierGroups.some((g) => g.name.trim().toLowerCase() === "remove toppings");
      if (shouldUnassignGroup(item.name, group.name) || isDuplicateRemove2) {
        removed.push(group.name);
        if (!dryRun) {
          await prisma.modifier.deleteMany({ where: { groupId: group.id } });
          await prisma.modifierGroup.delete({ where: { id: group.id } });
        }
      } else {
        kept.push(group.name);
      }
    }
    halfAndHalf.push({ item: item.name, before, after: before - removed.length, removed, kept });
  }

  // Fix typo group names (e.g. `12 " Left Half & Half Extras` -> `12" Left Half & Half Extras`)
  const spaceQuoteGroups = await prisma.modifierGroup.findMany({
    where: { item: { storeId }, name: { contains: ' "' } },
  });
  for (const g of spaceQuoteGroups) {
    const fixed = g.name.replace(/(\d+)\s+"/g, '$1"');
    if (fixed !== g.name) {
      typosFixed.push(`${g.name} → ${fixed}`);
      if (!dryRun) {
        await prisma.modifierGroup.update({ where: { id: g.id }, data: { name: fixed } });
      }
    }
  }

  // Fix "Brest" -> "Breast" typo in modifiers
  const brestMods = await prisma.modifier.findMany({
    where: { group: { item: { storeId } }, name: { contains: "Brest" } },
  });
  for (const m of brestMods) {
    const fixed = m.name.replace(/\bBrest\b/g, "Breast");
    if (fixed !== m.name) {
      typosFixed.push(`${m.name} → ${fixed}`);
      if (!dryRun) {
        await prisma.modifier.update({ where: { id: m.id }, data: { name: fixed } });
      }
    }
  }

  // Reorder Meal Deal / Special Offer modifier groups & ensure 2nd pizza Extras allows multi-select
  const activeItems = await prisma.item.findMany({
    where: { storeId, active: true },
    include: { modifierGroups: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  });
  for (const item of activeItems) {
    if (item.modifierGroups.length <= 2) continue;
    if (!/(feast|deal|offer|combo|bundle|special)/i.test(item.name)) continue;
    const sorted = sortDealOrSpecialModifierGroups(item.name, item.modifierGroups);
    const changed = sorted.some((g, idx) => g.id !== item.modifierGroups[idx]?.id || g.sortOrder !== idx);
    if (changed) {
      dealsReordered.push(item.name);
      if (!dryRun) {
        for (let i = 0; i < sorted.length; i++) {
          await prisma.modifierGroup.update({ where: { id: sorted[i]!.id }, data: { sortOrder: i } });
        }
      }
    }
    for (const g of item.modifierGroups) {
      if (/extra/i.test(g.name) && g.maxSelect === 1) {
        typosFixed.push(`${item.name} · ${g.name} maxSelect 1 → 15`);
        if (!dryRun) {
          await prisma.modifierGroup.update({ where: { id: g.id }, data: { maxSelect: 15 } });
        }
      }
    }
  }

  const cyoStillActive = (
    await prisma.item.findMany({
      where: { storeId, active: true },
      select: { name: true },
    })
  )
    .filter((c) => /cyo/i.test(c.name))
    .map((c) => c.name);

  return {
    storeId,
    dryRun,
    hidden,
    unassignedGeneric,
    halfAndHalf,
    zeroPriceHidden,
    typosFixed,
    dealsReordered,
    cyoStillActive,
    message: dryRun
      ? "Dry run — no changes written."
      : `Hid ${hidden.length} pizza tiles and ${zeroPriceHidden.length} £0 chicken items; tidied ${halfAndHalf.length} Half & Half items; fixed ${typosFixed.length} labels; reordered ${dealsReordered.length} deal menus.`,
  };
}