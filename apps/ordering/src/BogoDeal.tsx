import {
  BOGO_SLOT_LABELS,
  BOGO_STYLES,
  HALF_AND_HALF_WIZARD_STEPS,
  bogoGroupLabel,
  bogoSizeSelection,
  bogoSlotModifiers,
  bogoStyleSourceName,
  bogoUnmetLabel,
  bogoVisibleGroups,
  dealPizzaInches,
  dealPizzaSlots,
  halfAndHalfWizardStepForGroup,
  isBogoHalfStyle,
  modifierListPriceCents,
  type BogoCatalogItem,
  type BogoGroup,
  type BogoModifier,
  type BogoSlot,
  type BogoStyle,
  type HalfAndHalfWizardStepId,
} from "@cloudtill/shared";
import { useMemo, useState } from "react";

function money(cents: number) {
  return `£${(cents / 100).toFixed(2)}`;
}

type CatalogItem = {
  name: string;
  modifierGroups: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    freeSelect?: number;
    modifiers: BogoModifier[];
  }[];
};

function asCatalog(items: CatalogItem[]): BogoCatalogItem[] {
  return items.map((item) => ({
    name: item.name,
    modifierGroups: item.modifierGroups.map((group) => ({
      ...group,
      freeSelect: group.freeSelect ?? 0,
    })),
  }));
}

function togglePick(group: BogoGroup, current: BogoModifier[], option: BogoModifier): BogoModifier[] {
  if (group.maxSelect <= 1) return [option];
  if (current.some((picked) => picked.id === option.id)) return current.filter((picked) => picked.id !== option.id);
  if (current.length >= group.maxSelect) return current;
  return [...current, option];
}

export function BogoDeal(props: {
  item: { name: string; description?: string | null; color: string; variants: { priceCents: number }[] };
  catalog: CatalogItem[];
  onCancel: () => void;
  onAdd: (mods: { id?: string; name: string; priceCents: number; groupName?: string }[], quantity: number, note: string) => void;
}) {
  const catalog = useMemo(() => asCatalog(props.catalog), [props.catalog]);
  const inches = dealPizzaInches(props.item.name);
  const slots = dealPizzaSlots(props.item.name);
  const indexes = (slots === 1 ? [0] : [0, 1]) as readonly BogoSlot[];
  const pair = props.item.variants[0]?.priceCents ?? 0;
  const [slot, setSlot] = useState<BogoSlot>(0);
  const [styles, setStyles] = useState<[BogoStyle | null, BogoStyle | null]>([null, null]);
  const [picked, setPicked] = useState<[Record<string, BogoModifier[]>, Record<string, BogoModifier[]>]>([{}, {}]);
  const [stepId, setStepId] = useState<HalfAndHalfWizardStepId>("base");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const style = styles[slot];
  const source = style ? catalog.find((item) => item.name === bogoStyleSourceName(style)) : undefined;
  const groups = source && inches ? bogoVisibleGroups(source, inches) : [];
  const halfMode = Boolean(style && isBogoHalfStyle(style));

  const activeSteps = useMemo(() => {
    if (!halfMode) return [];
    return HALF_AND_HALF_WIZARD_STEPS.filter(
      (step) => step.id !== "size" && groups.some((group) => halfAndHalfWizardStepForGroup(group.name) === step.id)
    );
  }, [halfMode, groups]);

  const shownGroups = useMemo(() => {
    if (!halfMode) return groups;
    const current = activeSteps.some((step) => step.id === stepId) ? stepId : activeSteps[0]?.id;
    if (!current) return groups;
    return groups.filter((group) => halfAndHalfWizardStepForGroup(group.name) === current);
  }, [halfMode, groups, activeSteps, stepId]);

  const slotMods = useMemo(() => {
    if (!inches) return [[], []] as const;
    return ([0, 1] as const).map((index) => {
      if (index >= slots) return [];
      const chosen = styles[index];
      const item = chosen ? catalog.find((entry) => entry.name === bogoStyleSourceName(chosen)) : undefined;
      if (!chosen || !item) return [];
      return bogoSlotModifiers(index, chosen, item, inches, picked[index], slots);
    });
  }, [inches, slots, styles, catalog, picked]);

  const extra =
    slotMods[0].reduce((sum, mod) => sum + mod.priceCents, 0) +
    slotMods[1].reduce((sum, mod) => sum + mod.priceCents, 0);

  function chooseStyle(next: BogoStyle) {
    setError("");
    const sourceItem = catalog.find((entry) => entry.name === bogoStyleSourceName(next));
    setStyles((prev) => {
      if (prev[slot] === next) return prev;
      const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
      copy[slot] = next;
      return copy;
    });
    setPicked((prev) => {
      if (styles[slot] === next) return prev;
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      copy[slot] =
        inches && sourceItem && isBogoHalfStyle(next) ? bogoSizeSelection(sourceItem, inches) : {};
      return copy;
    });
    setStepId("base");
  }

  function add() {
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
      const item = catalog.find((entry) => entry.name === bogoStyleSourceName(chosen));
      if (!item) {
        setError("That pizza is not on the menu.");
        setSlot(index);
        return;
      }
      const visible = bogoVisibleGroups(item, inches);
      const unmet = bogoUnmetLabel(chosen, visible, picked[index]);
      if (unmet) {
        setSlot(index);
        setError(`Choose ${unmet} for the ${which}.`);
        return;
      }
    }
    props.onAdd(
      indexes.flatMap((index) => slotMods[index]).map((mod) => ({
        id: mod.modifierId,
        name: mod.name,
        priceCents: mod.priceCents,
        groupName: mod.groupName,
      })),
      qty,
      note.trim()
    );
  }

  return (
    <section className="customize" aria-label={`Customize ${props.item.name}`}>
      <button type="button" className="back" onClick={props.onCancel}>
        ← Menu
      </button>
      <div className="customize-head">
        <span className="swatch lg" style={{ background: props.item.color || "#2f6b4f" }} />
        <div>
          <h2>{props.item.name}</h2>
          <p className="muted">
            {slots === 2
              ? "Two pizzas. They can be different, half & half, or create your own. The deal price stays."
              : "One pizza. Menu, half & half, or create your own. The collection price stays."}
          </p>
          <p className="price-lg">{money(pair + extra)}</p>
        </div>
      </div>
      {slots === 2 && (
        <div className="mod-options" role="tablist" aria-label="Which pizza">
          {indexes.map((index) => (
            <button
              key={index}
              type="button"
              className={`choice${slot === index ? " active" : ""}`}
              onClick={() => setSlot(index)}
            >
              <span>{BOGO_SLOT_LABELS[index]} pizza</span>
            </button>
          ))}
        </div>
      )}
      <div className="mod-group">
        <h3>
          {slots === 1 ? "Pizza" : `${BOGO_SLOT_LABELS[slot]} pizza`}
          <span>Required</span>
        </h3>
        <div className="mod-options">
          {BOGO_STYLES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`choice${style === entry.id ? " active" : ""}`}
              onClick={() => chooseStyle(entry.id)}
            >
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      </div>
      {halfMode && activeSteps.length > 0 && (
        <div className="mod-options" role="tablist" aria-label="Pizza steps">
          {activeSteps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={`choice${(activeSteps.some((entry) => entry.id === stepId) ? stepId : activeSteps[0]?.id) === step.id ? " active" : ""}`}
              onClick={() => setStepId(step.id)}
            >
              <span>{step.title}</span>
            </button>
          ))}
        </div>
      )}
      {style &&
        source &&
        shownGroups.map((group) => (
          <div key={group.id} className="mod-group">
            <h3>
              {bogoGroupLabel(style, group.name)}
              <span>
                {group.minSelect > 0 ? "Required" : "Optional"}
                {group.maxSelect > 1 ? " · pick any" : ""}
              </span>
            </h3>
            <div className="mod-options">
              {group.modifiers.map((option) => {
                const selected = (picked[slot][group.id] ?? []).some((row) => row.id === option.id);
                const list = modifierListPriceCents(option.priceCents, group.name, source.name, inches);
                const charged = slotMods[slot].find((mod) => mod.modifierId === option.id)?.priceCents;
                const label = !selected
                  ? list > 0
                    ? `+${money(list)}`
                    : "Included"
                  : charged
                    ? `+${money(charged)}`
                    : "Included";
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`choice${selected ? " active" : ""}`}
                    onClick={() => {
                      setError("");
                      setPicked((prev) => {
                        const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [
                          { ...prev[0] },
                          { ...prev[1] },
                        ];
                        const current = copy[slot][group.id] ?? [];
                        copy[slot] = { ...copy[slot], [group.id]: togglePick(group, current, option) };
                        return copy;
                      });
                    }}
                  >
                    <span>{option.name}</span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      <label className="field">
        <span>Special request</span>
        <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Well done, no onions…" />
      </label>
      <div className="qty-row">
        <span>Quantity</span>
        <div className="qty">
          <button type="button" aria-label="Decrease quantity" onClick={() => setQty((value) => Math.max(1, value - 1))}>
            −
          </button>
          <strong>{qty}</strong>
          <button type="button" aria-label="Increase quantity" onClick={() => setQty((value) => value + 1)}>
            +
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <button type="button" className="place-btn" onClick={add}>
        Add to order · {money((pair + extra) * qty)}
      </button>
    </section>
  );
}
