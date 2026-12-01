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
  halfAndHalfColumnGroupsForSide,
  halfAndHalfColumnTailGroupsForSide,
  halfAndHalfFirstIncompleteStepIndex,
  halfAndHalfMergedColumnOptions,
  halfAndHalfRemoveGroupsForSide,
  halfAndHalfRemoveSelectionKey,
  halfAndHalfStepSatisfied,
  halfAndHalfWizardOptionsSectionTitle,
  halfAndHalfWizardStepForGroup,
  isBogoHalfStyle,
  modifierListPriceCents,
  withLinkedHalfAndHalfSauces,
  type BogoCatalogItem,
  type BogoGroup,
  type BogoModifier,
  type BogoSlot,
  type BogoStyle,
  type HalfAndHalfWizardStepId,
} from "@cloudtill/shared";
import { useEffect, useMemo, useState } from "react";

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

function pizzaGroupRank(groupName: string): number {
  const role = groupName
    .replace(/^(\d+)\s*(?:”|")\s*/i, "")
    .trim()
    .toLowerCase();
  if (role === "size") return 0;
  if (role === "pizza base") return 1;
  if (role === "pizza sauce" || role === "pizza sauce 2" || role === "sauce") return 2;
  if (/remove/.test(role) || /^no\s+/.test(role)) return 5;
  if (/extra/.test(role)) return 4;
  return 3;
}

function sortPizzaGroups<T extends { name: string }>(groups: T[]): T[] {
  return [...groups].sort((a, b) => {
    const diff = pizzaGroupRank(a.name) - pizzaGroupRank(b.name);
    if (diff !== 0) return diff;
    const aLeft = /left/i.test(a.name) ? 0 : /right/i.test(a.name) ? 1 : 2;
    const bLeft = /left/i.test(b.name) ? 0 : /right/i.test(b.name) ? 1 : 2;
    return aLeft - bLeft || a.name.localeCompare(b.name);
  });
}

function togglePick(group: BogoGroup, current: BogoModifier[], option: BogoModifier): BogoModifier[] {
  if (group.maxSelect <= 1) return [option];
  if (current.some((picked) => picked.id === option.id)) return current.filter((picked) => picked.id !== option.id);
  if (current.length >= group.maxSelect) return current;
  return [...current, option];
}

const HALF_SIDES = ["left", "right"] as const;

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
  const [sauceLinked, setSauceLinked] = useState(true);
  const [stepId, setStepId] = useState<HalfAndHalfWizardStepId>("base");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const style = styles[slot];
  const source = style ? catalog.find((item) => item.name === bogoStyleSourceName(style)) : undefined;
  const groups = useMemo(() => {
    if (!source || !inches) return [];
    return sortPizzaGroups(bogoVisibleGroups(source, inches));
  }, [source, inches]);
  const halfMode = Boolean(style && isBogoHalfStyle(style));

  const activeSteps = useMemo(() => {
    if (!halfMode) return [];
    return HALF_AND_HALF_WIZARD_STEPS.filter(
      (step) => step.id !== "size" && groups.some((group) => halfAndHalfWizardStepForGroup(group.name) === step.id)
    );
  }, [halfMode, groups]);

  useEffect(() => {
    if (!halfMode || !activeSteps.length) return;
    const ids = activeSteps.map((step) => step.id);
    const need = halfAndHalfFirstIncompleteStepIndex(ids, groups, picked[slot], sauceLinked);
    const next = ids[need] ?? ids[0];
    if (next && !ids.includes(stepId)) setStepId(next);
  }, [halfMode, activeSteps, groups, picked, slot, sauceLinked, stepId]);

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

  function firstPizzaComplete() {
    if (slots === 1) return true;
    const chosen = styles[0];
    if (!chosen || !inches) return false;
    const item = catalog.find((entry) => entry.name === bogoStyleSourceName(chosen));
    if (!item) return false;
    return !bogoUnmetLabel(chosen, bogoVisibleGroups(item, inches), picked[0]);
  }

  function chooseSlot(next: BogoSlot) {
    if (next === 1 && slots === 2 && !firstPizzaComplete()) {
      setSlot(0);
      setError("Finish the first pizza before the second.");
      return;
    }
    setError("");
    setSlot(next);
  }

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
    setSauceLinked(true);
  }

  function setSlotPick(updater: (current: Record<string, BogoModifier[]>) => Record<string, BogoModifier[]>) {
    setPicked((prev) => {
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      let next = updater(copy[slot]);
      if (halfMode) next = withLinkedHalfAndHalfSauces(groups, next, sauceLinked);
      copy[slot] = next;
      return copy;
    });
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
      if (isBogoHalfStyle(chosen)) {
        const steps = HALF_AND_HALF_WIZARD_STEPS.filter(
          (step) => step.id !== "size" && visible.some((group) => halfAndHalfWizardStepForGroup(group.name) === step.id)
        );
        for (const step of steps) {
          if (
            !halfAndHalfStepSatisfied({
              stepId: step.id,
              visibleGroups: visible,
              selected: picked[index],
              sauceLinked: index === slot ? sauceLinked : true,
            })
          ) {
            setSlot(index);
            setStepId(step.id);
            setError(`Choose ${step.title.toLowerCase()} for the ${which}.`);
            return;
          }
        }
      }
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

  const currentStep = activeSteps.some((step) => step.id === stepId) ? stepId : activeSteps[0]?.id;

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
              ? "Whole first pizza, then whole second. Half & half is left then right."
              : "One pizza. Menu, half & half, or create your own. Size is already set."}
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
              onClick={() => chooseSlot(index)}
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
        <div className="mod-options pizza-steps" role="tablist" aria-label="Pizza steps">
          {activeSteps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={`choice${currentStep === step.id ? " active" : ""}`}
              onClick={() => setStepId(step.id)}
            >
              <span>{step.title}</span>
            </button>
          ))}
        </div>
      )}
      {halfMode && currentStep === "sauce" && (
        <label className="sauce-link">
          <input
            type="checkbox"
            checked={sauceLinked}
            onChange={(event) => {
              const linked = event.target.checked;
              setSauceLinked(linked);
              if (linked) {
                setSlotPick((current) => withLinkedHalfAndHalfSauces(groups, current, true));
              }
            }}
          />
          Apply sauce to both halves
        </label>
      )}
      {halfMode && currentStep === "halves" ? (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const columnGroups = halfAndHalfColumnGroupsForSide(shownGroups, side);
            const merged = halfAndHalfMergedColumnOptions(columnGroups);
            if (!merged.length) return null;
            return (
              <div key={side} className="mod-group">
                <h3>
                  {side === "left" ? "Left half" : "Right half"}
                  <span>Required</span>
                </h3>
                <div className="mod-options">
                  {merged.map(({ group, modifier }) => {
                    const selected = (picked[slot][group.id] ?? []).some((row) => row.id === modifier.id);
                    const list = modifierListPriceCents(modifier.priceCents, group.name, source?.name ?? "", inches);
                    const charged = slotMods[slot].find((mod) => mod.modifierId === modifier.id)?.priceCents;
                    const label = !selected
                      ? list > 0
                        ? `+${money(list)}`
                        : "Included"
                      : charged
                        ? `+${money(charged)}`
                        : "Included";
                    return (
                      <button
                        key={`${group.id}-${modifier.id}`}
                        type="button"
                        className={`choice${selected ? " active" : ""}`}
                        onClick={() => {
                          setError("");
                          setSlotPick((current) => ({
                            ...current,
                            [group.id]: togglePick(group, current[group.id] ?? [], modifier),
                          }));
                        }}
                      >
                        <span>{modifier.name}</span>
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      ) : halfMode && currentStep === "options" ? (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const extras = halfAndHalfColumnTailGroupsForSide(shownGroups, side);
            const removes = halfAndHalfRemoveGroupsForSide(shownGroups, side);
            if (!extras.length && !removes.length) return null;
            return (
              <div key={side} className="hh-side-options">
                {extras.map((group) => (
                  <div key={group.id} className="mod-group">
                    <h3>
                      {halfAndHalfWizardOptionsSectionTitle(side, "extras")}
                      <span>Optional</span>
                    </h3>
                    <div className="mod-options">
                      {group.modifiers.map((option) => {
                        const selected = (picked[slot][group.id] ?? []).some((row) => row.id === option.id);
                        return (
                          <button
                            key={option.id}
                            type="button"
                            className={`choice${selected ? " active" : ""}`}
                            onClick={() => {
                              setError("");
                              setSlotPick((current) => ({
                                ...current,
                                [group.id]: togglePick(group, current[group.id] ?? [], option),
                              }));
                            }}
                          >
                            <span>{option.name}</span>
                            <span>Optional</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {removes.map((group) => (
                  <div key={`${group.id}-${side}`} className="mod-group">
                    <h3>
                      {halfAndHalfWizardOptionsSectionTitle(side, "remove")}
                      <span>Optional</span>
                    </h3>
                    <div className="mod-options">
                      {group.modifiers.map((option) => {
                        const key = halfAndHalfRemoveSelectionKey(group.id, side);
                        const selected = (picked[slot][key] ?? []).some((row) => row.id === option.id);
                        return (
                          <button
                            key={`${key}-${option.id}`}
                            type="button"
                            className={`choice${selected ? " active" : ""}`}
                            onClick={() => {
                              setError("");
                              setSlotPick((current) => ({
                                ...current,
                                [key]: togglePick(
                                  { ...group, maxSelect: group.maxSelect || 99 },
                                  current[key] ?? [],
                                  option
                                ),
                              }));
                            }}
                          >
                            <span>{option.name}</span>
                            <span>Optional</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ) : (
        style &&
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
                      setSlotPick((current) => ({
                        ...current,
                        [group.id]: togglePick(group, current[group.id] ?? [], option),
                      }));
                    }}
                  >
                    <span>{option.name}</span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}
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
