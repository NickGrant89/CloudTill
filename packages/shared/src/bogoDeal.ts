import { priceModifierPicks } from "./modifierPricing.js";
import {
  halfAndHalfSelectedModifierPicks,
  halfAndHalfTicketGroupHeading,
} from "./pizzaHalfAndHalfWizard.js";
import { tillPizzaModGroupLabel, visiblePizzaModifierGroups } from "./pizzaTill.js";

export type BogoStyle = "menu" | "half" | "cyo" | "halfCyo";
export type BogoSlot = 0 | 1;

export const BOGO_SLOT_LABELS = ["First", "Second"] as const;

export const BOGO_STYLES: { id: BogoStyle; label: string; sourceName: string }[] = [
  { id: "menu", label: "Pizza", sourceName: "Pizza — Single" },
  { id: "half", label: "Half & half", sourceName: "Pizza — Half & half" },
  { id: "cyo", label: "Create your own", sourceName: "Pizza — Create your own" },
  /** Kept for restoring older tickets — not shown as a pizza type on till / order site. */
  { id: "halfCyo", label: "Half & half", sourceName: "Pizza — Half & half (CYO)" },
];

/** Customer-facing pizza types for deals (drops legacy “Half & half toppings”). */
export const BOGO_STYLE_CHOICES = BOGO_STYLES.filter((entry) => entry.id !== "halfCyo");

export type BogoModifier = { id: string; name: string; priceCents: number };

export type BogoGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  freeSelect: number;
  modifiers: BogoModifier[];
};

export type BogoCatalogItem = { name: string; modifierGroups: BogoGroup[] };

export type BogoTicketMod = {
  modifierId?: string;
  name: string;
  priceCents: number;
  groupName: string;
};

/** Buy one get one 9" / 12" / 16" — the size is the button, the pair price is the item. */
export function bogoDealInches(itemName: string): 9 | 12 | 16 | null {
  const match = itemName.trim().match(/^buy one get one\s+(9|12|16)\s*(?:"|”|″)/i);
  if (!match) return null;
  const inches = Number(match[1]);
  return inches === 9 || inches === 12 || inches === 16 ? inches : null;
}

export function isBogoDealItem(itemName: string): boolean {
  return bogoDealInches(itemName) !== null;
}

/** Collection 9" / 12" / 16" — one pizza at the collection price. */
export function collectionDealInches(itemName: string): 9 | 12 | 16 | null {
  const match = itemName.trim().match(/^collection\s+(9|12|16)\s*(?:"|”|″)/i);
  if (!match) return null;
  const inches = Number(match[1]);
  return inches === 9 || inches === 12 || inches === 16 ? inches : null;
}

export function dealPizzaInches(itemName: string): 9 | 12 | 16 | null {
  return bogoDealInches(itemName) ?? collectionDealInches(itemName);
}

/** Buy one get one is two pizzas. A collection special is one. */
export function dealPizzaSlots(itemName: string): 1 | 2 {
  return bogoDealInches(itemName) ? 2 : 1;
}

export function isDealPizzaItem(itemName: string): boolean {
  return dealPizzaInches(itemName) !== null;
}

export function isBogoHalfStyle(style: BogoStyle | null | undefined): boolean {
  return style === "half" || style === "halfCyo";
}

export function bogoStyleSourceName(style: BogoStyle): string {
  return BOGO_STYLES.find((entry) => entry.id === style)?.sourceName ?? "";
}

export function bogoGroupLabel(style: BogoStyle, groupName: string): string {
  if (isBogoHalfStyle(style)) return halfAndHalfTicketGroupHeading(groupName);
  return tillPizzaModGroupLabel(groupName);
}

export function sizeModifier(
  groups: BogoGroup[],
  inches: 9 | 12 | 16
): { group: BogoGroup; modifier: BogoModifier } | null {
  const group = groups.find((entry) => entry.name.trim().toLowerCase() === "size");
  if (!group) return null;
  const modifier = group.modifiers.find((option) => {
    const match = option.name.match(/(\d+)/);
    return match ? Number(match[1]) === inches : false;
  });
  if (!modifier) return null;
  return { group, modifier };
}

/** Seed the locked deal size into till picker state. */
export function bogoSizeSelection(
  source: BogoCatalogItem,
  inches: 9 | 12 | 16
): Record<string, BogoModifier[]> {
  const sized = sizeModifier(source.modifierGroups, inches);
  if (!sized) return {};
  return { [sized.group.id]: [sized.modifier] };
}

/** Groups for this size, without the size question. The deal button already chose the size. */
export function bogoVisibleGroups(source: BogoCatalogItem, inches: 9 | 12 | 16): BogoGroup[] {
  const sized = sizeModifier(source.modifierGroups, inches);
  const selected: Record<string, { name: string }[] | undefined> = {};
  if (sized) selected[sized.group.id] = [{ name: sized.modifier.name }];
  return visiblePizzaModifierGroups(source.name, source.modifierGroups, selected).filter(
    (group) => group.name.trim().toLowerCase() !== "size"
  );
}

export function bogoUnmetLabel(
  style: BogoStyle,
  groups: { id: string; name: string; minSelect: number }[],
  selected: Record<string, { id: string }[] | undefined>
): string | null {
  for (const group of groups) {
    if ((selected[group.id]?.length ?? 0) < group.minSelect) return bogoGroupLabel(style, group.name);
  }
  return null;
}

function relabelTicketMods(
  mods: { modifierId?: string; name: string; priceCents: number; groupName?: string }[],
  style: BogoStyle,
  slot: BogoSlot,
  slots: 1 | 2
): BogoTicketMod[] {
  const slotLabel = BOGO_SLOT_LABELS[slot];
  return mods
    .filter((pick) => (pick.groupName ?? "").trim().toLowerCase() !== "size")
    .map((pick) => {
      const label = bogoGroupLabel(style, pick.groupName ?? "");
      return {
        modifierId: pick.modifierId,
        name: pick.name,
        priceCents: pick.priceCents,
        groupName: slots === 1 ? label : `${slotLabel} · ${label}`,
      };
    });
}

export function bogoSlotModifiers(
  slot: BogoSlot,
  style: BogoStyle,
  source: BogoCatalogItem,
  inches: 9 | 12 | 16,
  selected: Record<string, BogoModifier[] | undefined>,
  slots: 1 | 2 = 2
): BogoTicketMod[] {
  const sized = sizeModifier(source.modifierGroups, inches);
  const withSize: Record<string, BogoModifier[] | undefined> = { ...selected };
  if (sized && !(withSize[sized.group.id]?.length)) {
    withSize[sized.group.id] = [sized.modifier];
  }

  if (isBogoHalfStyle(style)) {
    const picks = halfAndHalfSelectedModifierPicks(source.name, source.modifierGroups, withSize);
    return relabelTicketMods(
      priceModifierPicks(source.name, source.modifierGroups, picks),
      style,
      slot,
      slots
    );
  }

  const visible = bogoVisibleGroups(source, inches);
  const picks: { modifierId?: string; name: string; groupId?: string; groupName?: string }[] = [];
  if (sized) {
    picks.push({
      modifierId: sized.modifier.id,
      name: sized.modifier.name,
      groupId: sized.group.id,
      groupName: sized.group.name,
    });
  }
  for (const group of visible) {
    for (const option of selected[group.id] ?? []) {
      picks.push({
        modifierId: option.id,
        name: option.name,
        groupId: group.id,
        groupName: group.name,
      });
    }
  }
  return relabelTicketMods(
    priceModifierPicks(source.name, source.modifierGroups, picks),
    style,
    slot,
    slots
  );
}

function slotFromGroupName(groupName: string | undefined): BogoSlot {
  return /^second\b/i.test((groupName ?? "").trim()) ? 1 : 0;
}

function locateModifier(
  catalog: BogoCatalogItem[],
  modifierId: string | undefined,
  name: string
): { style: BogoStyle; group: BogoGroup; modifier: BogoModifier } | null {
  if (modifierId) {
    for (const style of BOGO_STYLES) {
      const source = catalog.find((item) => item.name === style.sourceName);
      if (!source) continue;
      for (const group of source.modifierGroups) {
        const modifier = group.modifiers.find((option) => option.id === modifierId);
        if (modifier) return { style: style.id, group, modifier };
      }
    }
  }
  const menu = catalog.find((item) => item.name === bogoStyleSourceName("menu"));
  if (!menu) return null;
  for (const group of menu.modifierGroups) {
    if (group.name.trim().toLowerCase() === "size") continue;
    const modifier = group.modifiers.find((option) => option.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (modifier) return { style: "menu", group, modifier };
  }
  return null;
}

/** Rebuild the two pizzas when a ticket line is edited. */
export function bogoRestoreSelections(
  catalog: BogoCatalogItem[],
  modifiers: { modifierId?: string; name: string; groupName?: string }[]
): {
  styles: [BogoStyle | null, BogoStyle | null];
  picked: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>];
} {
  const styles: [BogoStyle | null, BogoStyle | null] = [null, null];
  const picked: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{}, {}];
  for (const mod of modifiers) {
    const slot = slotFromGroupName(mod.groupName);
    const hit = locateModifier(catalog, mod.modifierId, mod.name);
    if (!hit) continue;
    if (styles[slot] && styles[slot] !== hit.style) continue;
    styles[slot] = hit.style;
    const current = picked[slot][hit.group.id] ?? [];
    if (!current.some((option) => option.id === hit.modifier.id)) current.push(hit.modifier);
    picked[slot][hit.group.id] = current;
  }
  return { styles, picked };
}
