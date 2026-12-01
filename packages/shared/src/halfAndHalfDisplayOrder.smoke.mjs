import {
  HALF_AND_HALF_CYO_ITEM,
  HALF_AND_HALF_PRESET_ITEM,
  HALF_AND_HALF_WIZARD_STEPS,
  halfAndHalfFirstIncompleteStepIndex,
  halfAndHalfStepSatisfied,
  halfAndHalfHasExplicitSizeSelection,
  halfAndHalfTicketGroupHeading,
  prepareHalfAndHalfLineModifiers,
  groupHalfAndHalfModifierLines,
  groupPizzaTicketForDisplay,
} from "../dist/pizzaHalfAndHalfWizard.js";
import { receiptModifierLines as linesFromReceipt } from "../dist/receipt.js";
import { halfAndHalfSelectedModifierPicks } from "../dist/pizzaHalfAndHalfWizard.js";
import { priceModifierPicks } from "../dist/modifierPricing.js";

function roleIndex(ordered, predicate) {
  return ordered.findIndex((m) => predicate(m.groupName ?? ""));
}

const leftRemoveKey = "g-rem";
const leftRemove = { id: leftRemoveKey, name: '9" Remove Toppings', modifiers: [{ id: "r1", name: "No Jalapeno", priceCents: 0 }] };

const presetMods = [
  { name: '9"', groupName: "Size" },
  { name: "Deep Crust", groupName: "Pizza Base" },
  { name: "No Jalapeno", groupName: 'Remove Toppings (LEFT half)' },
  { name: "Garlic Base", groupName: '9" Pizza Sauce' },
  { name: "Spicy Beef Pizza", groupName: '9" Left Half & Half' },
  { name: "Extra Tomato", groupName: "Half & Half Extras (LEFT half)" },
  { name: "Extra Chillies", groupName: "Half & Half Extras (LEFT half)" },
  { name: "BBQ", groupName: '9" Pizza Sauce 2' },
  { name: "Beef & Mushroom", groupName: '9" Right Half & Half Pizza' },
  { name: "Extra Olives", groupName: "Half & Half Extras (RIGHT half)" },
];

const cyoMods = [
  { name: '12"', groupName: "Size" },
  { name: "Classic", groupName: "Pizza Base" },
  { name: "No Cheese", groupName: 'Remove Toppings (RIGHT half)' },
  { name: "Tomato", groupName: '12" Pizza Sauce' },
  { name: "Pepperoni", groupName: '12" Left CYO Half & Half' },
  { name: "Jalapeño", groupName: "Half & Half Extras (LEFT half)" },
  { name: "BBQ", groupName: '12" Pizza Sauce 2' },
  { name: "Ham", groupName: '12" Right CYO Half & Half' },
  { name: "Olives", groupName: "Half & Half Extras (RIGHT half)" },
];

for (const [item, mods] of [
  [HALF_AND_HALF_PRESET_ITEM, presetMods],
  [HALF_AND_HALF_CYO_ITEM, cyoMods],
]) {
  const { mods: ordered } = prepareHalfAndHalfLineModifiers(item, mods);
  const iSize = roleIndex(ordered, (g) => /^size$/i.test(g.replace(/^.*"\s*/, "").trim()) || g === "Size");
  const iBase = roleIndex(ordered, (g) => /pizza base/i.test(g));
  const iLeftRem = roleIndex(ordered, (g) => /remove.*\(LEFT half\)/i.test(g));
  const iSauceL = roleIndex(ordered, (g) => /pizza sauce$/i.test(g.replace(/^.*"\s*/, "")) || norm(g) === "pizza sauce");
  const iLeftHalf = roleIndex(ordered, (g) => /left/i.test(g) && /half/i.test(g) && !/extra/i.test(g) && !/sauce/i.test(g) && !/remove/i.test(g));
  const iLeftExtras = roleIndex(ordered, (g) => /extras \(LEFT half\)/i.test(g));
  const iRightRem = roleIndex(ordered, (g) => /remove.*\(RIGHT half\)/i.test(g));
  const iSauceR = roleIndex(ordered, (g) => /pizza sauce 2/i.test(g));
  const iRightHalf = roleIndex(ordered, (g) => /right/i.test(g) && /half/i.test(g) && !/extra/i.test(g) && !/sauce/i.test(g) && !/remove/i.test(g));
  const iRightExtras = roleIndex(ordered, (g) => /extras \(RIGHT half\)/i.test(g));

  // Size → Base → Sauce L → Left half → Left extras → Left removes →
  // Sauce R → Right half → Right extras → Right removes (remove last)
  const chain = [
    iSize,
    iBase,
    iSauceL,
    iLeftHalf,
    iLeftExtras,
    iLeftRem,
    iSauceR,
    iRightHalf,
    iRightExtras,
    iRightRem,
  ];
  for (let i = 1; i < chain.length; i++) {
    if (chain[i] === -1 || chain[i - 1] === -1) continue;
    if (chain[i] <= chain[i - 1]) {
      console.error("FAIL: half-and-half ticket order", item, {
        groups: ordered.map((m) => m.groupName),
        chain,
      });
      process.exit(1);
    }
  }
}

function norm(g) {
  return g.replace(/^(\d+)\s*(?:”|")\s*/i, "").trim().toLowerCase();
}

const blocks = groupHalfAndHalfModifierLines(HALF_AND_HALF_PRESET_ITEM, presetMods, {});
const leftExtras = blocks.filter((b) => b.heading.includes("LEFT half") && b.heading.includes("Extras"));
if (leftExtras.length !== 1 || leftExtras[0].names.length !== 2) {
  console.error("FAIL: left extras must be one heading with two picks", leftExtras);
  process.exit(1);
}
const removeHeading = halfAndHalfTicketGroupHeading("Remove Toppings (LEFT half)");
if (!removeHeading.includes("Remove") || !removeHeading.includes("LEFT half")) {
  console.error("FAIL: remove heading", removeHeading);
  process.exit(1);
}
const unsidedRemove = halfAndHalfTicketGroupHeading("Remove Toppings");
if (unsidedRemove.includes("LEFT") || unsidedRemove.includes("RIGHT")) {
  console.error("FAIL: unsided shared remove must not invent a half", unsidedRemove);
  process.exit(1);
}
const mirroredSauce = halfAndHalfTicketGroupHeading('9" Pizza Sauce', { mirroredSauces: true });
if (mirroredSauce !== "Sauce") {
  console.error("FAIL: mirrored sauce heading must be Sauce, got", mirroredSauce);
  process.exit(1);
}
const blankBlocks = groupHalfAndHalfModifierLines(
  HALF_AND_HALF_PRESET_ITEM,
  [
    { name: '9"', groupName: "Size" },
    { name: "\u200b", groupName: '9" Pizza Sauce' },
    { name: "   ", groupName: "Left Half & Half" },
  ],
  { mirroredSauces: true }
);
if (blankBlocks.some((b) => /sauce|left half/i.test(b.heading) && !b.names.some((n) => n.trim()))) {
  console.error("FAIL: blank sauce/half names must not create empty ticket headings", blankBlocks);
  process.exit(1);
}
if (blankBlocks.length !== 1 || blankBlocks[0].heading !== "Size") {
  console.error("FAIL: only Size should remain when sauce/half names are empty", blankBlocks);
  process.exit(1);
}

const selected = { [`${leftRemoveKey}:hh-remove-left`]: [{ id: "r1", name: "No Jalapeno" }] };
const picks = halfAndHalfSelectedModifierPicks(HALF_AND_HALF_PRESET_ITEM, [leftRemove], selected);
const priced = priceModifierPicks(HALF_AND_HALF_PRESET_ITEM, [{ ...leftRemove, freeSelect: 0 }], picks);
if (!priced[0]?.groupName?.includes("LEFT half")) {
  console.error("FAIL: till must persist LEFT half remove groupName", priced);
  process.exit(1);
}

const text = linesFromReceipt(presetMods, HALF_AND_HALF_PRESET_ITEM).join("\n");
if (!text.includes("LEFT · Remove") || !text.includes("No Jalapeno")) {
  console.error("FAIL: receipt must show short remove label", text);
  process.exit(1);
}

const sizeGroup = { id: "g-size", name: "Size", minSelect: 0, modifiers: [{ id: "s9", name: '9"' }] };
const visible = [sizeGroup];
const emptySelected = {};
const need = halfAndHalfFirstIncompleteStepIndex(
  HALF_AND_HALF_WIZARD_STEPS.map((s) => s.id),
  visible,
  emptySelected,
  true
);
if (need !== 0) {
  console.error("FAIL: new wizard must start on Size (index 0), got", need);
  process.exit(1);
}

const baseSatisfiedWithoutSize = halfAndHalfStepSatisfied({
  stepId: "base",
  visibleGroups: visible,
  selected: emptySelected,
  sauceLinked: true,
});
if (baseSatisfiedWithoutSize) {
  console.error("FAIL: base step must not be satisfied before size pick");
  process.exit(1);
}
if (halfAndHalfHasExplicitSizeSelection(visible, emptySelected)) {
  console.error("FAIL: empty state must not count as size selected");
  process.exit(1);
}

const bogoMods = [
  { name: "Thin Crust", groupName: "Second · Base" },
  { name: "Thin Crust", groupName: "First · Base" },
  { name: "Garlic Base", groupName: "Second · Sauce (LEFT half)" },
  { name: "Tomato Base", groupName: "First · Sauce (LEFT half)" },
  { name: "Spicy Beef Pizza", groupName: "Second · Right half" },
  { name: "BBQ Base", groupName: "First · Sauce (RIGHT half)" },
  { name: "Pepperoni Plus Pizza", groupName: "Second · Left half" },
  { name: "Hawaiian Pizza", groupName: "First · Left half" },
  { name: "Remove Green pepper", groupName: "Second · Remove Toppings (LEFT half)" },
  { name: "Extra Olives", groupName: "First · Half & Half Extras (RIGHT half)" },
  { name: "Remove Onion", groupName: "First · Remove Toppings (LEFT half)" },
];
const { mods: bogoOrdered } = prepareHalfAndHalfLineModifiers('Buy one get one 16"', bogoMods);
const bogoLabels = bogoOrdered.map((m) => m.groupName);
const firstIdx = bogoLabels.findIndex((g) => /^First\b/i.test(g));
const secondIdx = bogoLabels.findIndex((g) => /^Second\b/i.test(g));
const lastFirst = Math.max(...bogoLabels.map((g, i) => (/^First\b/i.test(g) ? i : -1)));
const firstSecond = bogoLabels.findIndex((g) => /^Second\b/i.test(g));
if (firstIdx < 0 || secondIdx < 0 || lastFirst >= firstSecond) {
  console.error("FAIL: BOGO must list whole First pizza before Second", bogoLabels);
  process.exit(1);
}
const firstOnly = bogoOrdered.filter((m) => /^First\b/i.test(m.groupName ?? ""));
const fBase = firstOnly.findIndex((m) => /· Base$/i.test(m.groupName ?? ""));
const fRem = firstOnly.findIndex((m) => /Remove/i.test(m.groupName ?? ""));
const fSauceL = firstOnly.findIndex((m) => /Sauce \(LEFT/i.test(m.groupName ?? ""));
const fLeft = firstOnly.findIndex((m) => /· Left half$/i.test(m.groupName ?? ""));
const fSauceR = firstOnly.findIndex((m) => /Sauce \(RIGHT/i.test(m.groupName ?? ""));
const fExtraR = firstOnly.findIndex((m) => /Extras \(RIGHT/i.test(m.groupName ?? ""));
// Half order within First: Base → Sauce L → Left → Left remove → Sauce R → Right extras
const firstChain = [fBase, fSauceL, fLeft, fRem, fSauceR, fExtraR];
for (let i = 1; i < firstChain.length; i++) {
  if (firstChain[i] === -1 || firstChain[i - 1] === -1) continue;
  if (firstChain[i] <= firstChain[i - 1]) {
    console.error("FAIL: First pizza half order", firstOnly.map((m) => m.groupName), firstChain);
    process.exit(1);
  }
}

// Create your own (4 x free toppings) / Collection menu — not half-style.
const menuBogoMods = [
  { name: "Remove Olives", groupName: "First · Remove" },
  { name: "Deep Crust", groupName: "First · Base" },
  { name: "Chicken Tandoori", groupName: "First · Toppings" },
  { name: "Tomato Base", groupName: "First · Sauce" },
  { name: "Thin Crust", groupName: "Second · Base" },
  { name: "BBQ Base", groupName: "Second · Sauce" },
  { name: "Doner Meat", groupName: "Second · Create Your Own (4 x Free Toppings)" },
  { name: "Remove Ham", groupName: "Second · Remove" },
];
const { mods: menuBogoOrdered } = prepareHalfAndHalfLineModifiers('Buy one get one 12"', menuBogoMods);
const menuBogoLabels = menuBogoOrdered.map((m) => `${m.groupName}|${m.name}`);
const expectMenuBogo = [
  "First · Base|Deep Crust",
  "First · Sauce|Tomato Base",
  "First · Toppings|Chicken Tandoori",
  "First · Remove|Remove Olives",
  "Second · Base|Thin Crust",
  "Second · Sauce|BBQ Base",
  "Second · Create Your Own (4 x Free Toppings)|Doner Meat",
  "Second · Remove|Remove Ham",
];
if (menuBogoLabels.join("\n") !== expectMenuBogo.join("\n")) {
  console.error("FAIL: CYO/menu BOGO order", menuBogoLabels);
  process.exit(1);
}

const collectionMods = [
  { name: "Remove Chicken", groupName: "Remove Toppings" },
  { name: "Hawaiian Pizza", groupName: "Pizza Options" },
  { name: "Tomato Base", groupName: "Pizza Sauce" },
  { name: "Thin Crust", groupName: "Pizza Base" },
];
const { mods: collectionOrdered } = prepareHalfAndHalfLineModifiers('Collection 12"', collectionMods);
const collectionLabels = collectionOrdered.map((m) => m.groupName);
if (
  collectionLabels.join("|") !==
  "Pizza Base|Pizza Sauce|Pizza Options|Remove Toppings"
) {
  console.error("FAIL: Collection menu order", collectionLabels);
  process.exit(1);
}

const readable = groupPizzaTicketForDisplay('Buy one get one 16"', bogoMods);
if (!readable?.length) {
  console.error("FAIL: readable pizza ticket rows missing");
  process.exit(1);
}
const readableText = readable.map((r) => `${r.slotLabel ?? ""}|${r.label}|${r.names.join(",")}`);
if (!readableText[0]?.startsWith("FIRST|Base|")) {
  console.error("FAIL: readable ticket should start FIRST Base", readableText);
  process.exit(1);
}
if (!readable.some((r) => r.slotLabel === "SECOND" && r.label === "Base")) {
  console.error("FAIL: readable ticket needs SECOND Base", readableText);
  process.exit(1);
}
const receipt = linesFromReceipt(bogoMods, 'Buy one get one 16"').join("\n");
if (!receipt.includes("-- FIRST --") || !receipt.includes("LEFT · Sauce")) {
  console.error("FAIL: printable ticket should use short section labels", receipt);
  process.exit(1);
}

// One BOGO pizza mirrored sauces must not wipe the other pizza's right sauce.
const mixedSauceBogo = [
  { name: "Thin", groupName: "First · Base" },
  { name: "Tomato", groupName: "First · Sauce (LEFT half)" },
  { name: "BBQ", groupName: "First · Sauce (RIGHT half)" },
  { name: "Onion", groupName: "First · Left half" },
  { name: "Ham", groupName: "First · Right half" },
  { name: "Thin", groupName: "Second · Base" },
  { name: "Garlic", groupName: "Second · Sauce (LEFT half)" },
  { name: "Garlic", groupName: "Second · Sauce (RIGHT half)" },
  { name: "Olives", groupName: "Second · Left half" },
  { name: "Pepperoni", groupName: "Second · Right half" },
];
const mixedRows = groupPizzaTicketForDisplay('Buy one get one 12"', mixedSauceBogo) ?? [];
const firstRightSauce = mixedRows.some(
  (r) => r.slotLabel === "FIRST" && r.label === "RIGHT · Sauce" && r.names.includes("BBQ")
);
const secondHasOneSauce = mixedRows.filter((r) => r.slotLabel === "SECOND" && /Sauce/.test(r.label));
if (!firstRightSauce) {
  console.error("FAIL: First pizza distinct right sauce must stay", mixedRows);
  process.exit(1);
}
if (secondHasOneSauce.some((r) => r.label === "RIGHT · Sauce")) {
  console.error("FAIL: Second mirrored right sauce should be collapsed by prepare", mixedRows);
  process.exit(1);
}

console.log("ok half-and-half display order");