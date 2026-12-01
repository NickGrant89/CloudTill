import {
  BOGO_SLOT_LABELS,
  BOGO_STYLE_CHOICES,
  bogoGroupLabel,
  bogoRestoreSelections,
  bogoSizeSelection,
  bogoSlotModifiers,
  bogoStyleSourceName,
  bogoUnmetLabel,
  bogoVisibleGroups,
  dealPizzaInches,
  dealPizzaSlots,
  halfAndHalfRemoveSelectionGroupId,
  halfAndHalfRemoveSelectionKey,
  halfAndHalfSelectedModifierPicks,
  isBogoHalfStyle,
  isHalfAndHalfRemoveGroup,
  isHalfAndHalfRemoveSelectionKey,
  modifierListPriceCents,
  normalizeHalfAndHalfRemoveSelectionState,
  priceModifierPicks,
  visiblePizzaModifierGroups,
  withLinkedHalfAndHalfSauces,
  type BogoCatalogItem,
  type BogoModifier,
  type BogoSlot,
  type BogoStyle,
  type BogoTicketMod,
} from "@cloudtill/shared";
import { useMemo, useState } from "react";
import { money } from "./api";
import { HalfAndHalfWizard } from "./HalfAndHalfWizard";
import { ModifierOptionButton } from "./ModifierOptionButton";

type CatalogItem = BogoCatalogItem & { id: string; color?: string; variants?: { priceCents: number }[] };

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
  const [picked, setPicked] = useState<[Record<string, BogoModifier[]>, Record<string, BogoModifier[]>]>(() => {
    if (!inches) return restored.picked;
    const next: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...restored.picked[0] }, { ...restored.picked[1] }];
    for (const index of [0, 1] as const) {
      const chosen = restored.styles[index];
      if (!chosen || !isBogoHalfStyle(chosen)) continue;
      const source = props.catalog.find((entry) => entry.name === bogoStyleSourceName(chosen));
      if (!source) continue;
      next[index] = { ...bogoSizeSelection(source, inches), ...next[index] };
    }
    return next;
  });
  const [groupId, setGroupId] = useState("");
  const [error, setError] = useState("");
  const [hhSauceLinked, setHhSauceLinked] = useState(true);

  const style = styles[slot];
  const source = style ? props.catalog.find((item) => item.name === bogoStyleSourceName(style)) : undefined;
  const groups = source && inches && !isBogoHalfStyle(style) ? bogoVisibleGroups(source, inches) : [];
  const activeGroup = groups.find((group) => group.id === groupId) ?? groups[0];
  const halfMode = Boolean(style && isBogoHalfStyle(style) && source && inches);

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

  const extraCents =
    slotMods[0].reduce((sum, mod) => sum + mod.priceCents, 0) +
    slotMods[1].reduce((sum, mod) => sum + mod.priceCents, 0);
  const charged = new Map<string, number>();
  for (const mod of slotMods[slot]) {
    if (mod.modifierId) charged.set(mod.modifierId, mod.priceCents);
  }

  const halfVisibleGroups = useMemo(() => {
    if (!source || !inches || !isBogoHalfStyle(style)) return [];
    return visiblePizzaModifierGroups(source.name, source.modifierGroups, picked[slot]);
  }, [source, inches, style, picked, slot]);

  const halfPreview = useMemo(() => {
    if (!source || !isBogoHalfStyle(style)) return [];
    return halfAndHalfSelectedModifierPicks(source.name, halfVisibleGroups, picked[slot]).map((row) => ({
      name: row.name,
      groupName: row.groupName,
    }));
  }, [source, style, halfVisibleGroups, picked, slot]);

  const halfTotal = props.pairPriceCents + extraCents;

  function chooseStyle(next: BogoStyle) {
    setError("");
    const sourceItem = props.catalog.find((entry) => entry.name === bogoStyleSourceName(next));
    setStyles((prev) => {
      const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
      if (copy[slot] === next) return prev;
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

  function applyHalfMods(next: Record<string, BogoModifier[]>) {
    if (!source) {
      setPicked((prev) => {
        const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
        copy[slot] = next;
        return copy;
      });
      return;
    }
    const normalized = normalizeHalfAndHalfRemoveSelectionState(
      source.name,
      source.modifierGroups,
      next
    ) as Record<string, BogoModifier[]>;
    const visibleIds = new Set(
      visiblePizzaModifierGroups(source.name, source.modifierGroups, normalized).map((group) => group.id)
    );
    const cleaned = { ...normalized };
    for (const key of Object.keys(cleaned)) {
      if (isHalfAndHalfRemoveSelectionKey(key)) {
        const groupId = halfAndHalfRemoveSelectionGroupId(key);
        if (!visibleIds.has(groupId)) delete cleaned[key];
        continue;
      }
      if (!visibleIds.has(key)) delete cleaned[key];
    }
    setPicked((prev) => {
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      copy[slot] = cleaned;
      return copy;
    });
  }

  function chooseHalfModifier(group: { id: string; name: string; maxSelect: number; modifiers: BogoModifier[] }, modifier: BogoModifier) {
    if (!source) return;
    if (isHalfAndHalfRemoveGroup(group.name)) return;
    setPicked((prev) => {
      const current = prev[slot][group.id] ?? [];
      let nextSelection: BogoModifier[];
      if (group.maxSelect <= 1) nextSelection = [modifier];
      else if (current.some((option) => option.id === modifier.id)) {
        nextSelection = current.filter((option) => option.id !== modifier.id);
      } else if (current.length >= group.maxSelect) return prev;
      else nextSelection = [...current, modifier];
      let next: Record<string, BogoModifier[]> = { ...prev[slot], [group.id]: nextSelection };
      if (group.name.trim().toLowerCase() === "size") {
        const visibleIds = new Set(
          visiblePizzaModifierGroups(source.name, source.modifierGroups, next).map((entry) => entry.id)
        );
        for (const key of Object.keys(next)) {
          if (isHalfAndHalfRemoveSelectionKey(key)) {
            const id = halfAndHalfRemoveSelectionGroupId(key);
            if (!visibleIds.has(id)) delete next[key];
            continue;
          }
          if (!visibleIds.has(key)) delete next[key];
        }
      }
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      copy[slot] = next;
      return copy;
    });
  }

  function chooseHalfRemove(
    group: { id: string; name: string; maxSelect: number },
    modifier: BogoModifier,
    side: "left" | "right"
  ) {
    if (!source) return;
    const key = halfAndHalfRemoveSelectionKey(group.id, side);
    setPicked((prev) => {
      const current = prev[slot][key] ?? [];
      let nextSelection: BogoModifier[];
      if (group.maxSelect <= 1) {
        nextSelection = current.some((option) => option.id === modifier.id) ? [] : [modifier];
      } else if (current.some((option) => option.id === modifier.id)) {
        nextSelection = current.filter((option) => option.id !== modifier.id);
      } else if (current.length >= group.maxSelect) {
        return prev;
      } else {
        nextSelection = [...current, modifier];
      }
      const next = { ...prev[slot], [key]: nextSelection };
      delete next[group.id];
      const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [{ ...prev[0] }, { ...prev[1] }];
      copy[slot] = normalizeHalfAndHalfRemoveSelectionState(
        source.name,
        source.modifierGroups,
        next
      ) as Record<string, BogoModifier[]>;
      return copy;
    });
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
      if (isBogoHalfStyle(chosen)) {
        const visible = visiblePizzaModifierGroups(item.name, item.modifierGroups, picked[index]);
        const picks = halfAndHalfSelectedModifierPicks(item.name, visible, picked[index]);
        const byGroup = new Map<string, number>();
        for (const pick of picks) {
          if (!pick.groupId) continue;
          byGroup.set(pick.groupId, (byGroup.get(pick.groupId) ?? 0) + 1);
        }
        for (const group of visible) {
          if (group.name.trim().toLowerCase() === "size") continue;
          // Half & half toppings (CYO): each side needs at least one topping.
          const need = /cyo/i.test(group.name) ? Math.max(1, group.minSelect) : group.minSelect;
          if ((byGroup.get(group.id) ?? 0) < need) {
            setSlot(index);
            setError(
              /cyo/i.test(group.name)
                ? `Add toppings on ${bogoGroupLabel(chosen, group.name)} for the ${which}.`
                : `Choose ${bogoGroupLabel(chosen, group.name)} for the ${which}.`
            );
            return;
          }
        }
        continue;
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

  if (halfMode && source && inches) {
    const priced = priceModifierPicks(
      source.name,
      source.modifierGroups,
      halfAndHalfSelectedModifierPicks(
        source.name,
        halfVisibleGroups,
        hhSauceLinked
          ? withLinkedHalfAndHalfSauces(halfVisibleGroups, picked[slot], true)
          : picked[slot]
      )
    );
    const chargedByModifierId = new Map(
      priced.flatMap((row) => (row.modifierId ? [[row.modifierId, row.priceCents] as const] : []))
    );
    const clearStyle = () => {
      setStyles((prev) => {
        const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
        copy[slot] = null;
        return copy;
      });
      setPicked((prev) => {
        const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [
          { ...prev[0] },
          { ...prev[1] },
        ];
        copy[slot] = {};
        return copy;
      });
      setError("");
    };
    return (
      <HalfAndHalfWizard
        key={`${slot}-${style}-${source.id}`}
        item={{
          id: source.id,
          name: source.name,
          color: source.color ?? "#B45309",
          variants: source.variants ?? [{ priceCents: 0 }],
          modifierGroups: source.modifierGroups,
        }}
        visibleGroups={halfVisibleGroups}
        selectedMods={picked[slot]}
        modifierPreview={halfPreview}
        modifierTotal={halfTotal}
        editingLineKey={props.editing ? "deal" : null}
        initialSauceLinked={hhSauceLinked}
        lockedSizeInches={inches}
        title={`${props.itemName}${slots === 2 ? ` · ${BOGO_SLOT_LABELS[slot]}` : ""}`}
        backLabel="Pizza type"
        toolbar={
          slots === 2 ? (
            <div className="chip-row modifier-tabs" role="tablist" aria-label="Which pizza">
              {indexes.map((index) => (
                <button
                  key={index}
                  type="button"
                  className={`chip ${slot === index ? "active" : ""}`}
                  onClick={() => {
                    setSlot(index);
                    setError("");
                  }}
                >
                  {BOGO_SLOT_LABELS[index]} pizza
                </button>
              ))}
            </div>
          ) : null
        }
        chargedByModifierId={chargedByModifierId}
        onChoose={chooseHalfModifier}
        onChooseRemove={chooseHalfRemove}
        onSetMods={applyHalfMods}
        onClose={clearStyle}
        onConfirm={confirm}
        onSauceLinkedChange={setHhSauceLinked}
      />
    );
  }

  return (
    <div className="options-picker">
      <div className="options-picker-head till-options-head">
        <div className="topbar">
          <button
            type="button"
            className="chip chip-back till-options-back"
            onClick={() => {
              if (style) {
                setStyles((prev) => {
                  const copy: [BogoStyle | null, BogoStyle | null] = [prev[0], prev[1]];
                  copy[slot] = null;
                  return copy;
                });
                setPicked((prev) => {
                  const copy: [Record<string, BogoModifier[]>, Record<string, BogoModifier[]>] = [
                    { ...prev[0] },
                    { ...prev[1] },
                  ];
                  copy[slot] = {};
                  return copy;
                });
                setGroupId("");
                setError("");
                return;
              }
              props.onClose();
            }}
          >
            ← {style ? "Pizza type" : "Groups"}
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
          <div className="grid modifier-options-grid">
            {BOGO_STYLE_CHOICES.map((entry) => (
              <ModifierOptionButton
                key={entry.id}
                name={entry.label}
                selected={false}
                priceLabel="Choose"
                onPick={() => chooseStyle(entry.id)}
              />
            ))}
          </div>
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
                <span className="options-bottom-bar-label">
                  {slots === 1 ? "Pizza" : BOGO_SLOT_LABELS[index]}
                </span>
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
