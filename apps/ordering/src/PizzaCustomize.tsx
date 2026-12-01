import {
  HALF_AND_HALF_WIZARD_STEPS,
  halfAndHalfColumnGroupsForSide,
  halfAndHalfColumnTailGroupsForSide,
  halfAndHalfFirstIncompleteStepIndex,
  halfAndHalfMergedColumnOptions,
  halfAndHalfRemoveGroupsForSide,
  halfAndHalfRemoveSelectionKey,
  halfAndHalfSelectedModifierPicks,
  halfAndHalfStepSatisfied,
  halfAndHalfWizardOptionsSectionTitle,
  halfAndHalfWizardStepForGroup,
  isConsolidatedPizzaItem,
  isHalfAndHalfWizardItem,
  modifierListPriceCents,
  pizzaSizeInchesFromSelection,
  priceModifierPicks,
  tillPizzaModGroupLabel,
  visiblePizzaModifierGroups,
  withLinkedHalfAndHalfSauces,
  type HalfAndHalfWizardStepId,
} from "@cloudtill/shared";
import { useEffect, useMemo, useState } from "react";

function money(cents: number) {
  return `£${(cents / 100).toFixed(2)}`;
}

type Modifier = { id: string; name: string; priceCents: number };
type ModGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  freeSelect?: number;
  modifiers: Modifier[];
};
type Item = {
  id: string;
  name: string;
  description?: string | null;
  color: string;
  variants: { priceCents: number }[];
  modifierGroups: ModGroup[];
};

type CartMod = { id?: string; name: string; priceCents: number; groupName?: string };

const HALF_SIDES = ["left", "right"] as const;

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
    // Within halves / sauces prefer left before right
    const aLeft = /left/i.test(a.name) ? 0 : /right/i.test(a.name) ? 1 : 2;
    const bLeft = /left/i.test(b.name) ? 0 : /right/i.test(b.name) ? 1 : 2;
    return aLeft - bLeft || a.name.localeCompare(b.name);
  });
}

function togglePick(group: ModGroup, current: Modifier[], option: Modifier): Modifier[] {
  if (group.maxSelect <= 1) return [option];
  if (current.some((picked) => picked.id === option.id)) {
    return current.filter((picked) => picked.id !== option.id);
  }
  if (current.length >= group.maxSelect) return current;
  return [...current, option];
}

export function PizzaCustomize(props: {
  item: Item;
  onCancel: () => void;
  onAdd: (mods: CartMod[], quantity: number, note: string) => void;
}) {
  const { item } = props;
  const halfMode = isHalfAndHalfWizardItem(item.name);
  const pizzaMode = isConsolidatedPizzaItem(item.name);
  const [picked, setPicked] = useState<Record<string, Modifier[]>>({});
  const [sauceLinked, setSauceLinked] = useState(true);
  const [stepId, setStepId] = useState<HalfAndHalfWizardStepId>("size");
  const [groupId, setGroupId] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const visible = useMemo(
    () => sortPizzaGroups(visiblePizzaModifierGroups(item.name, item.modifierGroups, picked)),
    [item.name, item.modifierGroups, picked]
  );

  const activeHalfSteps = useMemo(() => {
    if (!halfMode) return [];
    return HALF_AND_HALF_WIZARD_STEPS.filter((step) =>
      visible.some((group) => halfAndHalfWizardStepForGroup(group.name) === step.id)
    );
  }, [halfMode, visible]);

  useEffect(() => {
    if (!halfMode || !activeHalfSteps.length) return;
    const ids = activeHalfSteps.map((step) => step.id);
    const need = halfAndHalfFirstIncompleteStepIndex(ids, visible, picked, sauceLinked);
    const next = ids[need] ?? ids[0];
    if (next && !ids.includes(stepId)) setStepId(next);
  }, [halfMode, activeHalfSteps, visible, picked, sauceLinked, stepId]);

  useEffect(() => {
    if (halfMode || !visible.length) return;
    if (!groupId || !visible.some((group) => group.id === groupId)) {
      setGroupId(visible[0]!.id);
    }
  }, [halfMode, visible, groupId]);

  const stepGroups = useMemo(() => {
    if (!halfMode) return [];
    const current = activeHalfSteps.some((step) => step.id === stepId) ? stepId : activeHalfSteps[0]?.id;
    if (!current) return [];
    return visible.filter((group) => halfAndHalfWizardStepForGroup(group.name) === current);
  }, [halfMode, activeHalfSteps, stepId, visible]);

  const activeGroup = visible.find((group) => group.id === groupId) ?? visible[0];

  const pricedMods = useMemo(() => {
    const picks = halfMode
      ? halfAndHalfSelectedModifierPicks(item.name, item.modifierGroups, picked)
      : visible.flatMap((group) =>
          (picked[group.id] ?? []).map((option) => ({
            modifierId: option.id,
            name: option.name,
            groupId: group.id,
            groupName: group.name,
          }))
        );
    return priceModifierPicks(
      item.name,
      item.modifierGroups.map((group) => ({
        id: group.id,
        name: group.name,
        freeSelect: group.freeSelect ?? 0,
        modifiers: group.modifiers,
      })),
      picks
    );
  }, [halfMode, item, picked, visible]);

  const extra = pricedMods.reduce((sum, mod) => sum + mod.priceCents, 0);
  const unit = (item.variants[0]?.priceCents ?? 0) + extra;
  const sizeInches = pizzaSizeInchesFromSelection(item.modifierGroups, picked);

  function choose(group: ModGroup, option: Modifier) {
    setError("");
    setPicked((prev) => {
      const next = { ...prev, [group.id]: togglePick(group, prev[group.id] ?? [], option) };
      if (!halfMode) return next;
      return withLinkedHalfAndHalfSauces(visible, next, sauceLinked);
    });
  }

  function chooseRemove(group: ModGroup, option: Modifier, side: "left" | "right") {
    setError("");
    const key = halfAndHalfRemoveSelectionKey(group.id, side);
    setPicked((prev) => {
      const current = prev[key] ?? [];
      return { ...prev, [key]: togglePick({ ...group, maxSelect: group.maxSelect || 99 }, current, option) };
    });
  }

  function add() {
    if (halfMode) {
      for (const step of activeHalfSteps) {
        if (
          !halfAndHalfStepSatisfied({
            stepId: step.id,
            visibleGroups: visible,
            selected: picked,
            sauceLinked,
          })
        ) {
          setStepId(step.id);
          setError(`Choose ${step.title.toLowerCase()} to continue.`);
          return;
        }
      }
    } else {
      for (const group of visible) {
        if ((picked[group.id]?.length ?? 0) < group.minSelect) {
          setGroupId(group.id);
          setError(`Choose ${tillPizzaModGroupLabel(group.name)} to continue.`);
          return;
        }
      }
    }
    props.onAdd(
      pricedMods.map((mod) => ({
        id: mod.modifierId,
        name: mod.name,
        priceCents: mod.priceCents,
        groupName: mod.groupName,
      })),
      qty,
      note.trim()
    );
  }

  function optionButton(group: ModGroup, option: Modifier, selected: boolean, onPick: () => void, key?: string) {
    const list = modifierListPriceCents(option.priceCents, group.name, item.name, sizeInches);
    const charged = pricedMods.find((mod) => mod.modifierId === option.id)?.priceCents;
    const label = !selected
      ? list > 0
        ? `+${money(list)}`
        : "Included"
      : charged
        ? `+${money(charged)}`
        : "Included";
    return (
      <button key={key ?? option.id} type="button" className={`choice${selected ? " active" : ""}`} onClick={onPick}>
        <span>{option.name}</span>
        <span>{label}</span>
      </button>
    );
  }

  if (!pizzaMode) return null;

  return (
    <section className="customize" aria-label={`Customize ${item.name}`}>
      <button type="button" className="back" onClick={props.onCancel}>
        ← Menu
      </button>
      <div className="customize-head">
        <span className="swatch lg" style={{ background: item.color || "#2f6b4f" }} />
        <div>
          <h2>{item.name}</h2>
          {item.description && <p className="muted">{item.description}</p>}
          <p className="muted">
            {halfMode
              ? "Size → base → sauce → left half → right half → extras → remove"
              : "Size → base → sauce → pizza → extras → remove"}
          </p>
          <p className="price-lg">{money(unit)}</p>
        </div>
      </div>

      {halfMode && activeHalfSteps.length > 0 && (
        <div className="mod-options pizza-steps" role="tablist" aria-label="Pizza steps">
          {activeHalfSteps.map((step) => (
            <button
              key={step.id}
              type="button"
              className={`choice${(activeHalfSteps.some((entry) => entry.id === stepId) ? stepId : activeHalfSteps[0]?.id) === step.id ? " active" : ""}`}
              onClick={() => setStepId(step.id)}
            >
              <span>{step.title}</span>
            </button>
          ))}
        </div>
      )}

      {!halfMode && visible.length > 1 && (
        <div className="mod-options pizza-steps" role="tablist" aria-label="Pizza steps">
          {visible.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`choice${activeGroup?.id === group.id ? " active" : ""}`}
              onClick={() => setGroupId(group.id)}
            >
              <span>{tillPizzaModGroupLabel(group.name)}</span>
            </button>
          ))}
        </div>
      )}

      {halfMode && (activeHalfSteps.some((step) => step.id === stepId) ? stepId : activeHalfSteps[0]?.id) === "halves" ? (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const columnGroups = halfAndHalfColumnGroupsForSide(stepGroups, side);
            const merged = halfAndHalfMergedColumnOptions(columnGroups);
            if (!merged.length) return null;
            return (
              <div key={side} className="mod-group">
                <h3>
                  {side === "left" ? "Left half" : "Right half"}
                  <span>Required</span>
                </h3>
                <div className="mod-options">
                  {merged.map(({ group, modifier }) =>
                    optionButton(
                      group,
                      modifier,
                      (picked[group.id] ?? []).some((row) => row.id === modifier.id),
                      () => choose(group, modifier),
                      `${group.id}-${modifier.id}`
                    )
                  )}
                </div>
              </div>
            );
          })}
          {!HALF_SIDES.some((side) => halfAndHalfColumnGroupsForSide(stepGroups, side).length) && (
            <p className="muted">Choose a size first — half options appear for 9″, 12″ or 16″.</p>
          )}
        </div>
      ) : halfMode && (activeHalfSteps.some((step) => step.id === stepId) ? stepId : activeHalfSteps[0]?.id) === "options" ? (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const extras = halfAndHalfColumnTailGroupsForSide(stepGroups, side);
            const removes = halfAndHalfRemoveGroupsForSide(stepGroups, side);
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
                      {group.modifiers.map((option) =>
                        optionButton(
                          group,
                          option,
                          (picked[group.id] ?? []).some((row) => row.id === option.id),
                          () => choose(group, option)
                        )
                      )}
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
                        return optionButton(
                          group,
                          option,
                          (picked[key] ?? []).some((row) => row.id === option.id),
                          () => chooseRemove(group, option, side),
                          `${key}-${option.id}`
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ) : halfMode ? (
        <>
          {(activeHalfSteps.some((step) => step.id === stepId) ? stepId : activeHalfSteps[0]?.id) === "sauce" && (
            <label className="sauce-link">
              <input
                type="checkbox"
                checked={sauceLinked}
                onChange={(event) => {
                  const linked = event.target.checked;
                  setSauceLinked(linked);
                  if (linked) setPicked((prev) => withLinkedHalfAndHalfSauces(visible, prev, true));
                }}
              />
              Apply sauce to both halves
            </label>
          )}
          {stepGroups.map((group) => (
            <div key={group.id} className="mod-group">
              <h3>
                {tillPizzaModGroupLabel(group.name)}
                <span>{group.minSelect > 0 ? "Required" : "Optional"}</span>
              </h3>
              <div className="mod-options">
                {group.modifiers.map((option) =>
                  optionButton(
                    group,
                    option,
                    (picked[group.id] ?? []).some((row) => row.id === option.id),
                    () => choose(group, option)
                  )
                )}
              </div>
            </div>
          ))}
        </>
      ) : activeGroup ? (
        <div className="mod-group">
          <h3>
            {tillPizzaModGroupLabel(activeGroup.name)}
            <span>
              {activeGroup.minSelect > 0 ? "Required" : "Optional"}
              {activeGroup.maxSelect > 1 ? " · pick any" : ""}
              {(activeGroup.freeSelect ?? 0) > 0 ? ` · ${activeGroup.freeSelect} free` : ""}
            </span>
          </h3>
          <div className="mod-options">
            {activeGroup.modifiers.map((option) =>
              optionButton(
                activeGroup,
                option,
                (picked[activeGroup.id] ?? []).some((row) => row.id === option.id),
                () => choose(activeGroup, option)
              )
            )}
          </div>
        </div>
      ) : (
        <p className="muted">Choose a size to see the rest of the pizza options.</p>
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
        Add to order · {money(unit * qty)}
      </button>
    </section>
  );
}
