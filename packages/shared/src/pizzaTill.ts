/** Inch size encoded in Loyverse-style modifier menu names (9" / 12" / 16"). */
export function modifierGroupInchSize(groupName: string): number | null {
  const match = groupName.match(/(\d+)\s*(?:”|")/);
  if (!match) return null;
  const inches = Number(match[1]);
  return inches === 9 || inches === 12 || inches === 16 ? inches : null;
}

export function pizzaSizeInchesFromSelection(
  groups: { id: string; name: string }[],
  selected: Record<string, { name: string }[] | undefined>
): number | null {
  const sizeGroup = groups.find((g) => g.name.trim().toLowerCase() === "size");
  if (!sizeGroup) return null;
  const picked = selected[sizeGroup.id]?.[0];
  if (!picked) return null;
  const match = picked.name.match(/(\d+)/);
  if (!match) return null;
  const inches = Number(match[1]);
  return inches === 9 || inches === 12 || inches === 16 ? inches : null;
}

/** PurePOS consolidated pizza items use the "Pizza —" prefix. */
export function isConsolidatedPizzaItem(itemName: string): boolean {
  return itemName.trim().startsWith("Pizza —");
}

export function visiblePizzaModifierGroups<
  T extends { id: string; name: string }
>(itemName: string, groups: T[], selected: Record<string, { name: string }[] | undefined>): T[] {
  if (!isConsolidatedPizzaItem(itemName)) return groups;
  const sizeInches = pizzaSizeInchesFromSelection(groups, selected);
  return groups.filter((group) => {
    if (group.name.trim().toLowerCase() === "size") return true;
    const scoped = modifierGroupInchSize(group.name);
    if (scoped) return sizeInches !== null && scoped === sizeInches;
    return sizeInches !== null;
  });
}

export function isPizzaCyoToppingGroup(groupName: string): boolean {
  const n = groupName.trim().toLowerCase();
  return (
    n.includes("cyo half & half") ||
    n.includes("create your own") && n.includes("free topping")
  );
}

/** G&A Loyverse extra-topping pence by size when CYO options are listed at £0. */
export function pizzaSizedToppingPriceCents(sizeInches: number): number {
  if (sizeInches === 9) return 80;
  if (sizeInches === 16) return 100;
  return 90;
}

function pizzaGroupRole(groupName: string): string {
  return groupName
    .replace(/^(\d+)\s*(?:”|")\s*/i, "")
    .trim()
    .toLowerCase();
}

/** Consolidated pizza "from" price: lowest positive Size price when variant base is £0. */
export function consolidatedPizzaFromPriceCents(item: {
  name: string;
  variants?: { priceCents: number }[];
  modifierGroups?: { name: string; modifiers: { priceCents: number }[] }[];
}): number {
  const base = item.variants?.[0]?.priceCents ?? 0;
  if (!isConsolidatedPizzaItem(item.name) || base > 0) return base;
  const sizeGroup = item.modifierGroups?.find((g) => g.name.trim().toLowerCase() === "size");
  const prices = (sizeGroup?.modifiers ?? []).map((m) => m.priceCents).filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : 0;
}

/** Order Meal Deal / Special Offer modifier groups sensibly (Pizza 1 Base→Sauce→Options→Extras, then Pizza 2). */
export function sortDealOrSpecialModifierGroups<T extends { name: string }>(
  itemName: string,
  groups: T[]
): T[] {
  const isDealLike =
    groups.length > 2 &&
    /(feast|deal|offer|combo|bundle|special)/i.test(itemName);
  if (!isDealLike) return groups;

  const isSecondPizza = (name: string): number => {
    const n = name.toLowerCase();
    if (/2nd\b|second\b|\bpizza\s*2\b/.test(n)) return 1;
    // Family Feast: 16" pizza first, 9" pizza second (including "Family Feast Pizza Sauce" which pairs with 9" base).
    if (/family feast/i.test(itemName)) {
      if (/\b9\s*(?:”|"|″)?/.test(n) || /^family feast pizza sauce$/i.test(name.trim())) return 1;
    }
    return 0;
  };

  const stepRank = (name: string): number => {
    const n = name.toLowerCase();
    if (/size/.test(n)) return 0;
    if (/base/.test(n)) return 1;
    if (/sauce/.test(n)) return 2;
    if (/extra/.test(n)) return 4;
    if (/remove/.test(n)) return 5;
    if (/dip|drink|chip|side/.test(n)) return 6;
    return 3;
  };

  return [...groups].sort((a, b) => {
    const sa = isSecondPizza(a.name);
    const sb = isSecondPizza(b.name);
    if (sa !== sb) return sa - sb;
    const ra = stepRank(a.name);
    const rb = stepRank(b.name);
    if (ra !== rb) return ra - rb;
    return 0;
  });
}

/** Till tab / receipt labels for consolidated pizza (not half-and-half — use kitchenHalfAndHalfGroupLabel there). */
export function tillPizzaModGroupLabel(groupName: string): string {
  const n = groupName.trim();
  const role = pizzaGroupRole(n);
  if (role === "size") return "Size";
  if (role === "pizza base") return "Base";
  if (role === "pizza sauce" || role === "pizza sauce 2") return "Sauce";
  if (role.startsWith("right cyo")) return "Pizza";
  if (role.startsWith("left cyo")) return "Pizza";
  if (role.startsWith("right half & half pizza")) return "Pizza";
  if (role.startsWith("left half & half")) return "Pizza";
  if (role.includes("create your own")) return "Pizza";
  if (role === "pizza options" || role === "options" || role === "toppings") return "Pizza";
  if (/extra\s+topping|extras/.test(role) || /half\s*&\s*half\s*extras/i.test(n)) return "Extra";
  if (/remove topping/.test(role) || /^remove\b/.test(role) || /^no\s+/.test(role)) return "Remove";
  const stripped = n.replace(/^(\d+)\s*(?:”|")\s*/i, "").trim();
  return stripped || n;
}