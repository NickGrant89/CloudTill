/** Compact pizza wizard chrome: path row + one open step + collapsed completed lines. */

import type { ReactNode } from "react";

export type PizzaPathStep = {
  id: string;
  title: string;
  /** Short summary when done, e.g. "Thin Crust". */
  summary?: string;
  done: boolean;
  optional?: boolean;
};

export function PizzaStepPath(props: {
  steps: PizzaPathStep[];
  currentId: string;
  onSelect: (id: string) => void;
  children: ReactNode;
}) {
  const current = props.steps.find((step) => step.id === props.currentId) ?? props.steps[0];
  const currentIndex = Math.max(
    0,
    props.steps.findIndex((step) => step.id === (current?.id ?? props.currentId))
  );

  return (
    <div className="pizza-flow">
      <div className="pizza-path" role="tablist" aria-label="Pizza steps">
        {props.steps.map((step, index) => {
          const state =
            step.id === current?.id ? "current" : index < currentIndex || step.done ? "done" : "todo";
          return (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={state === "current"}
              className={`pizza-path-chip ${state}`}
              onClick={() => props.onSelect(step.id)}
            >
              {step.title}
            </button>
          );
        })}
      </div>

      {props.steps.map((step, index) => {
        if (index >= currentIndex) return null;
        return (
          <button
            key={`done-${step.id}`}
            type="button"
            className="pizza-step-done"
            onClick={() => props.onSelect(step.id)}
          >
            <span className="pizza-step-done-title">{step.title}</span>
            <span className="pizza-step-done-summary">{step.summary || (step.optional ? "Skipped" : "Chosen")}</span>
            <span className="pizza-step-done-edit">Change</span>
          </button>
        );
      })}

      {current && (
        <div className="pizza-step-open" role="tabpanel" aria-label={current.title}>
          <div className="pizza-step-open-head">
            <h3>{current.title}</h3>
            <span>{current.optional ? "Optional" : "Required"}</span>
          </div>
          {props.children}
        </div>
      )}

      {props.steps.some((step, index) => index > currentIndex) && (
        <p className="pizza-path-next muted">
          Next:{" "}
          {props.steps
            .filter((_, index) => index > currentIndex)
            .map((step) => step.title)
            .join(" · ")}
        </p>
      )}
    </div>
  );
}
