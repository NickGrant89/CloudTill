import {
  BOGO_SLOT_LABELS,
  BOGO_STYLES,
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
  halfAndHalfMergedColumnOptions,
  halfAndHalfRemoveGroupsForSide,
  halfAndHalfRemoveSelectionKey,
  halfAndHalfStepSatisfied,
  halfAndHalfWizardOptionsSectionTitle,
  halfAndHalfWizardStepForGroup,
  isBogoHalfStyle,
  isHalfAndHalfExtrasGroup,
  isHalfAndHalfRemoveGroup,
  modifierListPriceCents,
  tillPizzaModGroupLabel,
  withLinkedHalfAndHalfSauces,
  type BogoCatalogItem,
  type BogoGroup,
  type BogoModifier,
  type BogoSlot,
  type BogoStyle,
} from "@cloudtill/shared";
import { useEffect, useMemo, useState } from "react";
import { PizzaStepPath, type PizzaPathStep } from "./PizzaStepPath";

function money(cents: number) {
  return `£${(cents / 100).toFixed(2)}`;
}

/** Customer-facing pizza types — Menu/Collection deals share "Pizza"; not "Half & half toppings". */
const ORDER_BOGO_STYLES = BOGO_STYLES.filter((entry) => entry.id !== "halfCyo").map((entry) =>
  entry.id === "menu" ? { ...entry, label: "Pizza" } : entry
);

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
type FlowStepId = "base" | "sauce" | "pizza" | "extras" | "remove" | `group:${string}`;

function namesSummary(mods: BogoModifier[] | undefined) {
  if (!mods?.length) return "";
  return mods.map((mod) => mod.name).join(", ");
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
  const [sauceLinked, setSauceLinked] = useState(true);
  const [stepId, setStepId] = useState<FlowStepId>("base");
  const [editingStyle, setEditingStyle] = useState(true);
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

  const flowSteps = useMemo(() => {
    if (!style || !groups.length) return [] as { id: FlowStepId; title: string; optional?: boolean }[];
    if (halfMode) {
      const steps: { id: FlowStepId; title: string; optional?: boolean }[] = [];
      if (groups.some((group) => halfAndHalfWizardStepForGroup(group.name) === "base")) {
        steps.push({ id: "base", title: "Base" });
      }
      if (groups.some((group) => halfAndHalfWizardStepForGroup(group.name) === "sauce")) {
        steps.push({ id: "sauce", title: "Sauce" });
      }
      if (groups.some((group) => halfAndHalfWizardStepForGroup(group.name) === "halves")) {
        steps.push({ id: "pizza", title: "Pizza" });
      }
      if (groups.some((group) => isHalfAndHalfExtrasGroup(group.name))) {
        steps.push({ id: "extras", title: "Extras", optional: true });
      }
      if (groups.some((group) => isHalfAndHalfRemoveGroup(group.name))) {
        steps.push({ id: "remove", title: "Remove", optional: true });
      }
      return steps;
    }
    return groups.map((group) => ({
      id: `group:${group.id}` as FlowStepId,
      title: tillPizzaModGroupLabel(group.name),
      optional: group.minSelect <= 0,
    }));
  }, [style, groups, halfMode]);

  useEffect(() => {
    if (!flowSteps.length) return;
    if (!flowSteps.some((step) => step.id === stepId)) {
      setStepId(flowSteps[0]!.id);
    }
  }, [flowSteps, stepId]);

  useEffect(() => {
    setEditingStyle(!styles[slot]);
    const chosen = styles[slot];
    if (!chosen) return;
    if (isBogoHalfStyle(chosen)) setStepId("base");
    else if (groups[0]) setStepId(`group:${groups[0].id}`);
    // only when switching First/Second slot
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot]);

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

  function stepDone(id: FlowStepId): boolean {
    if (halfMode) {
      if (id === "base") {
        return halfAndHalfStepSatisfied({
          stepId: "base",
          visibleGroups: groups,
          selected: picked[slot],
          sauceLinked,
        });
      }
      if (id === "sauce") {
        return halfAndHalfStepSatisfied({
          stepId: "sauce",
          visibleGroups: groups,
          selected: picked[slot],
          sauceLinked,
        });
      }
      if (id === "pizza") {
        return halfAndHalfStepSatisfied({
          stepId: "halves",
          visibleGroups: groups,
          selected: picked[slot],
          sauceLinked,
        });
      }
      if (id === "extras" || id === "remove") return true;
      return false;
    }
    if (!id.startsWith("group:")) return false;
    const groupId = id.slice(6);
    const group = groups.find((entry) => entry.id === groupId);
    if (!group) return false;
    return (picked[slot][group.id]?.length ?? 0) >= group.minSelect;
  }

  function stepSummary(id: FlowStepId): string {
    if (halfMode) {
      if (id === "base") {
        const group = groups.find((entry) => halfAndHalfWizardStepForGroup(entry.name) === "base");
        return namesSummary(group ? picked[slot][group.id] : undefined);
      }
      if (id === "sauce") {
        const group = groups.find((entry) => halfAndHalfWizardStepForGroup(entry.name) === "sauce");
        return namesSummary(group ? picked[slot][group.id] : undefined);
      }
      if (id === "pizza") {
        const parts = HALF_SIDES.map((side) => {
          const column = halfAndHalfColumnGroupsForSide(groups, side);
          const names = column.flatMap((group) => (picked[slot][group.id] ?? []).map((mod) => mod.name));
          return names.length ? `${side === "left" ? "L" : "R"} ${names.join("/")}` : "";
        }).filter(Boolean);
        return parts.join(" · ");
      }
      return "";
    }
    if (!id.startsWith("group:")) return "";
    const group = groups.find((entry) => entry.id === id.slice(6));
    return namesSummary(group ? picked[slot][group.id] : undefined);
  }

  const pathSteps: PizzaPathStep[] = flowSteps.map((step) => ({
    id: step.id,
    title: step.title,
    optional: step.optional,
    done: stepDone(step.id),
    summary: stepSummary(step.id),
  }));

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
      const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
      copy[slot] = next;
      return copy;
    });
    setPicked((prev) => {
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      copy[slot] =
        inches && sourceItem && isBogoHalfStyle(next) ? bogoSizeSelection(sourceItem, inches) : {};
      return copy;
    });
    setSauceLinked(true);
    setEditingStyle(false);
    setStepId("base");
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

  function advanceFrom(id: FlowStepId) {
    const index = flowSteps.findIndex((step) => step.id === id);
    const next = flowSteps[index + 1];
    if (next) setStepId(next.id);
  }

  function pickOption(group: BogoGroup, option: BogoModifier, after?: FlowStepId) {
    setError("");
    setSlotPick((current) => {
      const selected = togglePick(group, current[group.id] ?? [], option);
      const next = { ...current, [group.id]: selected };
      if (group.maxSelect <= 1 && selected.length >= Math.max(1, group.minSelect) && after) {
        queueMicrotask(() => advanceFrom(after));
      }
      return next;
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
        setEditingStyle(true);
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
        for (const check of ["base", "sauce", "halves"] as const) {
          if (
            !halfAndHalfStepSatisfied({
              stepId: check,
              visibleGroups: visible,
              selected: picked[index],
              sauceLinked: index === slot ? sauceLinked : true,
            })
          ) {
            setSlot(index);
            setStepId(check === "halves" ? "pizza" : check);
            setError(`Choose ${check === "halves" ? "pizza" : check} for the ${which}.`);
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

  function renderChoice(group: BogoGroup, option: BogoModifier, selected: boolean, onPick: () => void, key?: string) {
    const list = modifierListPriceCents(option.priceCents, group.name, source?.name ?? "", inches);
    const charged = slotMods[slot].find((mod) => mod.modifierId === option.id)?.priceCents;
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

  const openBody = (() => {
    if (!style || !source) return null;
    if (halfMode && stepId === "base") {
      const group = groups.find((entry) => halfAndHalfWizardStepForGroup(entry.name) === "base");
      if (!group) return <p className="muted">No base options.</p>;
      return (
        <div className="mod-options">
          {group.modifiers.map((option) =>
            renderChoice(
              group,
              option,
              (picked[slot][group.id] ?? []).some((row) => row.id === option.id),
              () => pickOption(group, option, "base")
            )
          )}
        </div>
      );
    }
    if (halfMode && stepId === "sauce") {
      const sauceGroups = groups.filter((entry) => halfAndHalfWizardStepForGroup(entry.name) === "sauce");
      return (
        <>
          <label className="sauce-link">
            <input
              type="checkbox"
              checked={sauceLinked}
              onChange={(event) => {
                const linked = event.target.checked;
                setSauceLinked(linked);
                if (linked) setSlotPick((current) => withLinkedHalfAndHalfSauces(groups, current, true));
              }}
            />
            Apply sauce to both halves
          </label>
          {sauceGroups.map((group) => (
            <div key={group.id} className="mod-options" style={{ marginBottom: 8 }}>
              {!sauceLinked && (
                <p className="muted" style={{ margin: "0 0 6px" }}>
                  {bogoGroupLabel(style, group.name)}
                </p>
              )}
              {group.modifiers.map((option) =>
                renderChoice(
                  group,
                  option,
                  (picked[slot][group.id] ?? []).some((row) => row.id === option.id),
                  () => pickOption(group, option, sauceLinked ? "sauce" : undefined)
                )
              )}
            </div>
          ))}
        </>
      );
    }
    if (halfMode && stepId === "pizza") {
      const halfGroups = groups.filter((entry) => halfAndHalfWizardStepForGroup(entry.name) === "halves");
      return (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const columnGroups = halfAndHalfColumnGroupsForSide(halfGroups, side);
            const merged = halfAndHalfMergedColumnOptions(columnGroups);
            if (!merged.length) return null;
            return (
              <div key={side} className="mod-options">
                <p className="hh-side-label">{side === "left" ? "Left half" : "Right half"}</p>
                {merged.map(({ group, modifier }) =>
                  renderChoice(
                    group,
                    modifier,
                    (picked[slot][group.id] ?? []).some((row) => row.id === modifier.id),
                    () => {
                      setError("");
                      setSlotPick((current) => ({
                        ...current,
                        [group.id]: togglePick(group, current[group.id] ?? [], modifier),
                      }));
                    },
                    `${group.id}-${modifier.id}`
                  )
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="secondary pizza-step-next"
            onClick={() => {
              if (
                !halfAndHalfStepSatisfied({
                  stepId: "halves",
                  visibleGroups: groups,
                  selected: picked[slot],
                  sauceLinked,
                })
              ) {
                setError("Choose both halves to continue.");
                return;
              }
              advanceFrom("pizza");
            }}
          >
            Continue
          </button>
        </div>
      );
    }
    if (halfMode && stepId === "extras") {
      return (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const extras = halfAndHalfColumnTailGroupsForSide(groups, side);
            if (!extras.length) return null;
            return (
              <div key={side}>
                {extras.map((group) => (
                  <div key={group.id} className="mod-options" style={{ marginBottom: 10 }}>
                    <p className="hh-side-label">{halfAndHalfWizardOptionsSectionTitle(side, "extras")}</p>
                    {group.modifiers.map((option) =>
                      renderChoice(
                        group,
                        option,
                        (picked[slot][group.id] ?? []).some((row) => row.id === option.id),
                        () => pickOption(group, option)
                      )
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          <button type="button" className="secondary pizza-step-next" onClick={() => advanceFrom("extras")}>
            Continue
          </button>
        </div>
      );
    }
    if (halfMode && stepId === "remove") {
      return (
        <div className="hh-columns">
          {HALF_SIDES.map((side) => {
            const removes = halfAndHalfRemoveGroupsForSide(groups, side);
            if (!removes.length) return null;
            return (
              <div key={side}>
                {removes.map((group) => (
                  <div key={`${group.id}-${side}`} className="mod-options" style={{ marginBottom: 10 }}>
                    <p className="hh-side-label">{halfAndHalfWizardOptionsSectionTitle(side, "remove")}</p>
                    {group.modifiers.map((option) => {
                      const key = halfAndHalfRemoveSelectionKey(group.id, side);
                      return renderChoice(
                        group,
                        option,
                        (picked[slot][key] ?? []).some((row) => row.id === option.id),
                        () => {
                          setError("");
                          setSlotPick((current) => ({
                            ...current,
                            [key]: togglePick(
                              { ...group, maxSelect: group.maxSelect || 99 },
                              current[key] ?? [],
                              option
                            ),
                          }));
                        },
                        `${key}-${option.id}`
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      );
    }
    if (!halfMode && stepId.startsWith("group:")) {
      const group = groups.find((entry) => entry.id === stepId.slice(6));
      if (!group) return null;
      return (
        <div className="mod-options">
          {group.modifiers.map((option) =>
            renderChoice(
              group,
              option,
              (picked[slot][group.id] ?? []).some((row) => row.id === option.id),
              () => pickOption(group, option, stepId)
            )
          )}
          {group.minSelect <= 0 && (
            <button type="button" className="secondary pizza-step-next" onClick={() => advanceFrom(stepId)}>
              Continue
            </button>
          )}
        </div>
      );
    }
    return null;
  })();

  const styleLabel = ORDER_BOGO_STYLES.find((entry) => entry.id === style)?.label;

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
            {slots === 2 ? "Finish the first pizza, then the second." : "Build this pizza one step at a time."}
          </p>
          <p className="price-lg">{money(pair + extra)}</p>
        </div>
      </div>

      {slots === 2 && (
        <div className="pizza-slot-row" role="tablist" aria-label="Which pizza">
          {indexes.map((index) => (
            <button
              key={index}
              type="button"
              className={`pizza-slot-chip${slot === index ? " active" : ""}`}
              onClick={() => chooseSlot(index)}
            >
              {BOGO_SLOT_LABELS[index]}
            </button>
          ))}
        </div>
      )}

      {style && !editingStyle ? (
        <button type="button" className="pizza-step-done" onClick={() => setEditingStyle(true)}>
          <span className="pizza-step-done-title">{slots === 1 ? "Pizza" : `${BOGO_SLOT_LABELS[slot]} pizza`}</span>
          <span className="pizza-step-done-summary">{styleLabel}</span>
          <span className="pizza-step-done-edit">Change</span>
        </button>
      ) : (
        <div className="pizza-step-open">
          <div className="pizza-step-open-head">
            <h3>{slots === 1 ? "Pizza" : `${BOGO_SLOT_LABELS[slot]} pizza`}</h3>
            <span>Required</span>
          </div>
          <div className="mod-options">
            {ORDER_BOGO_STYLES.map((entry) => (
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
      )}

      {style && !editingStyle && pathSteps.length > 0 && (
        <PizzaStepPath steps={pathSteps} currentId={stepId} onSelect={(id) => setStepId(id as FlowStepId)}>
          {openBody}
        </PizzaStepPath>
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
