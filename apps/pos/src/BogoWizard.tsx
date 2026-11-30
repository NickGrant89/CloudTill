import {
  BOGO_SLOT_LABELS,
  BOGO_STYLES,
  bogoGroupLabel,
  dealPizzaInches,
  dealPizzaSlots,
  bogoRestoreSelections,
  bogoSlotModifiers,
  bogoStyleSourceName,
  bogoUnmetLabel,
  bogoVisibleGroups,
  modifierListPriceCents,
  type BogoCatalogItem,
  type BogoModifier,
  type BogoSlot,
  type BogoStyle,
  type BogoTicketMod,
} from "@cloudtill/shared";
import { useMemo, useState } from "react";
import { money } from "./api";
import { ModifierOptionButton } from "./ModifierOptionButton";

type CatalogItem = BogoCatalogItem & { id: string };

function togglePick(group: { maxSelect: number }, current: BogoModifier[], option: BogoModifier): BogoModifier[] {
  if (group.maxSelect <= 1) return [option];
  if (current.some((picked) => picked.id === option.id)) return current.filter((picked) => picked.id !== option.id);
  if (current.length >= group.maxSelect) return current;
  return [...current, option];
}

export function BogoWizard(props: {
  itemName: string;
  pairPriceCents: number;
  catalog: CatalogItem[];
  initialModifiers?: { modifierId?: string; name: string; groupName?: string }[];
  editing: boolean;
  onClose: () => void;
  onConfirm: (mods: BogoTicketMod[]) => void;
}) {
  const inches = dealPizzaInches(props.itemName);
  const slots = dealPizzaSlots(props.itemName);
  const indexes = (slots === 1 ? [0] : [0, 1]) as readonly BogoSlot[];
  const restored = useMemo(
    () => bogoRestoreSelections(props.catalog, props.initialModifiers ?? []),
    [props.catalog, props.initialModifiers]
  );
  const [slot, setSlot] = useState<BogoSlot>(0);
  const [styles, setStyles] = useState<[BogoStyle | null, BogoStyle | null]>(restored.styles);
  const [picked, setPicked] = useState<[Record<string, BogoModifier[]>, Record<string, BogoModifier[]>]>(restored.picked);
  const [groupId, setGroupId] = useState("");
  const [error, setError] = useState("");

  const style = styles[slot];
  const source = style ? props.catalog.find((item) => item.name === bogoStyleSourceName(style)) : undefined;
  const groups = source && inches ? bogoVisibleGroups(source, inches) : [];
  const activeGroup = groups.find((group) => group.id === groupId) ?? groups[0];

  const slotMods = useMemo(() => {
    if (!inches) return [[], []] as [BogoTicketMod[], BogoTicketMod[]];
    return ([0, 1] as const).map((index) => {
      if (index >= slots) return [];
      const chosen = styles[index];
      const item = chosen ? props.catalog.find((entry) => entry.name === bogoStyleSourceName(chosen)) : undefined;
      if (!chosen || !item) return [];
      return bogoSlotModifiers(index, chosen, item, inches, picked[index], slots);
    }) as [BogoTicketMod[], BogoTicketMod[]];
  }, [inches, slots, styles, props.catalog, picked]);

  const extraCents = slotMods[0].reduce((sum, mod) => sum + mod.priceCents, 0) + slotMods[1].reduce((sum, mod) => sum + mod.priceCents, 0);
  const charged = new Map<string, number>();
  for (const mod of slotMods[slot]) {
    if (mod.modifierId) charged.set(mod.modifierId, mod.priceCents);
  }

  function chooseStyle(next: BogoStyle) {
    setError("");
    setStyles((prev) => {
      const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
      if (copy[slot] === next) return prev;
      copy[slot] = next;
      return copy;
    });
    setPicked((prev) => {
      if (styles[slot] === next) return prev;
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [prev[0], prev[1]];
      copy[slot] = {};
      return copy;
    });
    setGroupId("");
  }

  function chooseOption(group: (typeof groups)[number], option: BogoModifier) {
    setError("");
    setPicked((prev) => {
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      const current = copy[slot][group.id] ?? [];
      copy[slot] = { ...copy[slot], [group.id]: togglePick(group, current, option) };
      return copy;
    });
    if (group.maxSelect <= 1) {
      const index = groups.findIndex((entry) => entry.id === group.id);
      const next = groups[index + 1];
      if (next) setGroupId(next.id);
    }
  }

  function confirm() {
    if (!inches) {
      setError("This deal has no size.");
      return;
    }
    for (const index of indexes) {
      const chosen = styles[index];
      const which = slots === 1 ? "pizza" : `${BOGO_SLOT_LABELS[index].toLowerCase()} pizza`;
      if (!chosen) {
        setSlot(index);
        setError(`Choose what the ${which} is.`);
        return;
      }
      const item = props.catalog.find((entry) => entry.name === bogoStyleSourceName(chosen));
      if (!item) {
        setSlot(index);
        setError("The pizza menu is missing from this till.");
        return;
      }
      const visible = bogoVisibleGroups(item, inches);
      const unmet = bogoUnmetLabel(chosen, visible, picked[index]);
      if (unmet) {
        setSlot(index);
        const group = visible.find((entry) => bogoGroupLabel(chosen, entry.name) === unmet);
        if (group) setGroupId(group.id);
        setError(`Choose ${unmet} for the ${which}.`);
        return;
      }
    }
    props.onConfirm(indexes.flatMap((index) => slotMods[index]));
  }

  const summary = ([0, 1] as const).map((index) => {
    const names = slotMods[index].map((mod) => mod.name).filter(Boolean);
    return names.length ? names.slice(0, 3).join(", ") : "Not chosen";
  });

  return (
    <div className="options-picker">
      <div className="options-picker-head till-options-head">
        <div className="topbar">
          <button type="button" className="chip chip-back till-options-back" onClick={props.onClose}>
            ← Groups
          </button>
          <div className="brand-mini">{props.itemName}</div>
        </div>
        {slots === 2 && (
          <div className="chip-row modifier-tabs" role="tablist" aria-label="Which pizza">
            {indexes.map((index) => (
              <button
                key={index}
                type="button"
                className={`chip ${slot === index ? "active" : ""}`}
                onClick={() => {
                  setSlot(index);
                  setGroupId("");
                  setError("");
                }}
              >
                {BOGO_SLOT_LABELS[index]} pizza
              </button>
            ))}
          </div>
        )}
        <div className="chip-row modifier-tabs" role="tablist" aria-label="Pizza type">
          {BOGO_STYLES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`chip ${style === entry.id ? "active" : ""}`}
              onClick={() => chooseStyle(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {style && groups.length > 0 && (
          <div className="chip-row modifier-tabs" role="tablist" aria-label="Pizza options">
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                className={`chip ${activeGroup?.id === group.id ? "active" : ""}`}
                onClick={() => setGroupId(group.id)}
              >
                {bogoGroupLabel(style, group.name)}
                {group.minSelect > 0 ? " *" : ""}
              </button>
            ))}
          </div>
        )}
        {error && <p className="banner">{error}</p>}
      </div>
      <div className="options-picker-body">
        {!style ? (
          <p className="empty">
            {slots === 2
              ? "Choose a menu pizza, half & half, or create your own. The two pizzas can be different."
              : "Choose a menu pizza, half & half, or create your own."}
          </p>
        ) : !source ? (
          <p className="empty">That pizza is not on this till.</p>
        ) : activeGroup ? (
          <div className="grid modifier-options-grid">
            {activeGroup.modifiers.map((option) => {
              const selected = (picked[slot][activeGroup.id] ?? []).some((row) => row.id === option.id);
              const listPrice = modifierListPriceCents(option.priceCents, activeGroup.name, source.name, inches);
              const chargedPrice = charged.get(option.id);
              const priceLabel = !selected
                ? listPrice > 0
                  ? `+${money(listPrice)}`
                  : "Included"
                : chargedPrice
                  ? `+${money(chargedPrice)}`
                  : "Included";
              return (
                <ModifierOptionButton
                  key={option.id}
                  name={option.name}
                  selected={selected}
                  priceLabel={priceLabel}
                  onPick={() => chooseOption(activeGroup, option)}
                />
              );
            })}
          </div>
        ) : (
          <p className="empty">No options for this size.</p>
        )}
      </div>
      <div className="options-picker-footer">
        <div className="options-bottom-bar" role="region" aria-label="Both pizzas">
          <div className="options-bottom-bar-summary">
            {indexes.map((index) => (
              <span key={index} className="options-bottom-bar-chip">
                <span className="options-bottom-bar-label">{slots === 1 ? "Pizza" : BOGO_SLOT_LABELS[index]}</span>
                <span className="options-bottom-bar-value">{summary[index]}</span>
              </span>
            ))}
          </div>
          <button type="button" className="pay-btn options-bottom-bar-add" onClick={confirm}>
            {props.editing ? "Update" : "Add"} {money(props.pairPriceCents + extraCents)}
          </button>
        </div>
      </div>
    </div>
  );
}
