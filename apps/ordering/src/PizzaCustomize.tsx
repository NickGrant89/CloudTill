import {
  consolidatedPizzaFromPriceCents,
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
import { PizzaStepPath, type PizzaPathStep } from "./PizzaStepPath";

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
  const fromPrice = consolidatedPizzaFromPriceCents(item);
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

  const currentHalfStep = activeHalfSteps.some((step) => step.id === stepId) ? stepId : activeHalfSteps[0]?.id;
  const pathSteps: PizzaPathStep[] = halfMode
    ? activeHalfSteps.map((step) => {
        const groupsForStep = visible.filter((group) => halfAndHalfWizardStepForGroup(group.name) === step.id);
        const summary =
          step.id === "remove"
            ? HALF_SIDES.flatMap((side) =>
                halfAndHalfRemoveGroupsForSide(groupsForStep, side).flatMap((group) =>
                  (picked[halfAndHalfRemoveSelectionKey(group.id, side)] ?? []).map((mod) => mod.name)
                )
              ).join(", ")
            : groupsForStep.flatMap((group) => (picked[group.id] ?? []).map((mod) => mod.name)).join(", ");
        const done = halfAndHalfStepSatisfied({
          stepId: step.id,
          visibleGroups: visible,
          selected: picked,
          sauceLinked,
        });
        return {
          id: step.id,
          title: step.title,
          summary,
          done,
          optional: step.id === "extras" || step.id === "remove",
        };
      })
    : visible.map((group) => ({
        id: group.id,
        title: tillPizzaModGroupLabel(group.name),
        summary: (picked[group.id] ?? []).map((mod) => mod.name).join(", "),
        done: (picked[group.id]?.length ?? 0) >= group.minSelect,
        optional: group.minSelect <= 0,
      }));

  const openBody = halfMode && currentHalfStep === "halves" ? (
    <div className="hh-columns">
      {HALF_SIDES.map((side) => {
        const columnGroups = halfAndHalfColumnGroupsForSide(stepGroups, side);
        const merged = halfAndHalfMergedColumnOptions(columnGroups);
        if (!merged.length) return null;
        return (
          <div key={side} className="mod-options">
            <p className="hh-side-label">{side === "left" ? "LEFT" : "RIGHT"}</p>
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
        );
      })}
      {!HALF_SIDES.some((side) => halfAndHalfColumnGroupsForSide(stepGroups, side).length) && (
        <p className="muted">Choose a size first — half options appear for 9″, 12″ or 16″.</p>
      )}
    </div>
  ) : halfMode && currentHalfStep === "extras" ? (
    <div className="hh-columns">
      {HALF_SIDES.map((side) => {
        const extras = halfAndHalfColumnTailGroupsForSide(stepGroups, side);
        if (!extras.length) return null;
        return (
          <div key={side} className="hh-side-options">
            <p className="hh-side-label">{side === "left" ? "LEFT" : "RIGHT"}</p>
            {extras.map((group) => (
              <div key={group.id} className="mod-options" style={{ marginBottom: 10 }}>
                <p className="hh-side-label">{halfAndHalfWizardOptionsSectionTitle(side, "extras")}</p>
                {group.modifiers.map((option) =>
                  optionButton(
                    group,
                    option,
                    (picked[group.id] ?? []).some((row) => row.id === option.id),
                    () => choose(group, option)
                  )
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  ) : halfMode && currentHalfStep === "remove" ? (
    <div className="hh-columns">
      {HALF_SIDES.map((side) => {
        const removes = halfAndHalfRemoveGroupsForSide(stepGroups, side);
        if (!removes.length) return null;
        return (
          <div key={side} className="hh-side-options">
            <p className="hh-side-label">{side === "left" ? "LEFT" : "RIGHT"}</p>
            {removes.map((group) => (
              <div key={`${group.id}-${side}`} className="mod-options" style={{ marginBottom: 10 }}>
                <p className="hh-side-label">{halfAndHalfWizardOptionsSectionTitle(side, "remove")}</p>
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
            ))}
          </div>
        );
      })}
    </div>
  ) : halfMode ? (
    <>
      {currentHalfStep === "sauce" && (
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
      <div className="mod-options">
        {stepGroups.flatMap((group) =>
          group.modifiers.map((option) =>
            optionButton(
              group,
              option,
              (picked[group.id] ?? []).some((row) => row.id === option.id),
              () => choose(group, option),
              `${group.id}-${option.id}`
            )
          )
        )}
      </div>
    </>
  ) : activeGroup ? (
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
  ) : (
    <p className="muted">Choose a size to see the rest of the pizza options.</p>
  );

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
          <p className="muted">One step at a time — tap a finished step to change it.</p>
          <p className="price-lg">{sizeInches || unit > 0 ? money(unit) : fromPrice > 0 ? `from ${money(fromPrice)}` : money(unit)}</p>
        </div>
      </div>

      {pathSteps.length > 0 ? (
        <PizzaStepPath
          steps={pathSteps}
          currentId={halfMode ? currentHalfStep || pathSteps[0]!.id : activeGroup?.id || pathSteps[0]!.id}
          onSelect={(id) => {
            if (halfMode) setStepId(id as HalfAndHalfWizardStepId);
            else setGroupId(id);
          }}
        >
          {openBody}
        </PizzaStepPath>
      ) : (
        openBody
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
