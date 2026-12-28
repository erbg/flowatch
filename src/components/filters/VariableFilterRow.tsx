// SPDX-License-Identifier: Apache-2.0

/**
 * One variable condition: Scope · Name · Operator · Type · Value · remove.
 *
 * Operators are offered per value type (operatorsForType) and per endpoint
 * (operatorUnsupportedReason) — an operator the engine rejects stays visible
 * but disabled, with the reason in its label. Changing the type to one that
 * does not allow the current operator resets the operator to "equals".
 */

import type React from "react";
import { Icon } from "../../components";
import {
  OPERATOR_LABELS,
  operatorsForType,
  operatorUnsupportedReason,
  type QueryTarget,
  scopesForTarget,
  VARIABLE_TYPES,
  type VariableCondition,
  type VariableOperator,
  type VariableType,
} from "../../lib/filters/variables";

export interface VariableFilterRowProps {
  index: number;
  condition: VariableCondition;
  target: QueryTarget;
  onChange: (next: VariableCondition) => void;
  onRemove: () => void;
  error?: string | null | undefined;
}

const ALL_OPS = Object.keys(OPERATOR_LABELS) as VariableOperator[];

export const VariableFilterRow: React.FC<VariableFilterRowProps> = ({
  index,
  condition: c,
  target,
  onChange,
  onRemove,
  error,
}) => {
  const id = `var-${c.id}`;
  const typeOps = operatorsForType(c.type);
  const scopes = scopesForTarget(target);
  const scopeUnsupported = !scopes.includes(c.scope);
  const dateEquality = c.type === "date" && (c.operator === "equals" || c.operator === "notEquals");
  // No live region here: the panel announces the same messages once typing stops.
  const errorId = error || scopeUnsupported ? `${id}-error` : undefined;
  const valueDescribedBy =
    [dateEquality ? `${id}-date-hint` : null, errorId].filter(Boolean).join(" ") || undefined;

  const setType = (type: VariableType) => {
    const ops = operatorsForType(type);
    onChange({
      ...c,
      type,
      operator: ops.includes(c.operator) ? c.operator : "equals",
      // Boolean uses a select — default to "true" instead of a stale string.
      value:
        type === "boolean"
          ? c.value === "false"
            ? "false"
            : "true"
          : c.type === "boolean"
            ? ""
            : c.value,
    });
  };

  return (
    <div className="adv-var-row" data-testid="variable-filter-row" data-var-id={c.id}>
      <div className="adv-field">
        <label htmlFor={`${id}-scope`}>Scope</label>
        <select
          id={`${id}-scope`}
          className="select"
          value={c.scope}
          onChange={(e) => onChange({ ...c, scope: e.target.value as VariableCondition["scope"] })}
          aria-invalid={scopeUnsupported || undefined}
          aria-describedby={errorId}
          data-testid="variable-scope"
        >
          <option value="process">Process</option>
          <option value="task" disabled={!scopes.includes("task")}>
            {scopes.includes("task") ? "Task" : "Task (tasks only)"}
          </option>
        </select>
      </div>
      <div className="adv-field">
        <label htmlFor={`${id}-name`}>Variable #{index + 1} name</label>
        <input
          id={`${id}-name`}
          className="input"
          value={c.name}
          onChange={(e) => onChange({ ...c, name: e.target.value })}
          placeholder="e.g. companyId"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!error || undefined}
          aria-describedby={errorId}
          data-testid="variable-name"
        />
      </div>
      <div className="adv-field">
        <label htmlFor={`${id}-op`}>Operator</label>
        <select
          id={`${id}-op`}
          className="select"
          value={c.operator}
          onChange={(e) => onChange({ ...c, operator: e.target.value as VariableOperator })}
          aria-describedby={errorId}
          data-testid="variable-operator"
        >
          {ALL_OPS.filter((op) => typeOps.includes(op)).map((op) => {
            const reason = operatorUnsupportedReason(target, op);
            return (
              <option key={op} value={op} disabled={!!reason} title={reason ?? undefined}>
                {OPERATOR_LABELS[op]}
                {reason ? " (n/a here)" : ""}
              </option>
            );
          })}
        </select>
      </div>
      <div className="adv-field">
        <label htmlFor={`${id}-type`}>Type</label>
        <select
          id={`${id}-type`}
          className="select"
          value={c.type}
          onChange={(e) => setType(e.target.value as VariableType)}
          data-testid="variable-type"
        >
          {VARIABLE_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <div className="adv-field">
        <label htmlFor={`${id}-value`}>Value</label>
        {c.type === "boolean" ? (
          <select
            id={`${id}-value`}
            className="select"
            value={c.value === "false" ? "false" : "true"}
            onChange={(e) => onChange({ ...c, value: e.target.value })}
            aria-describedby={errorId}
            data-testid="variable-value"
          >
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : (
          <input
            id={`${id}-value`}
            className="input"
            type={c.type === "date" ? "datetime-local" : "text"}
            inputMode={
              c.type === "integer" || c.type === "long"
                ? "numeric"
                : c.type === "double"
                  ? "decimal"
                  : undefined
            }
            value={c.value}
            onChange={(e) => onChange({ ...c, value: e.target.value })}
            placeholder={c.operator === "like" || c.operator === "likeIgnoreCase" ? "%value%" : ""}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!error || undefined}
            aria-describedby={valueDescribedBy}
            data-testid="variable-value"
          />
        )}
        {dateEquality && (
          <span id={`${id}-date-hint`} className="adv-hint">
            {c.operator === "equals"
              ? "Matches the exact timestamp (seconds are sent as :00). For a whole day, use ≥ that day and < the next day."
              : "Excludes only this exact timestamp (seconds are sent as :00), not the whole day."}
          </span>
        )}
      </div>
      <button
        type="button"
        className="icon-btn"
        onClick={onRemove}
        aria-label={`Remove variable condition ${index + 1}${c.name ? ` (${c.name})` : ""}`}
        data-testid="variable-remove"
        style={{ marginBottom: 2 }}
      >
        <Icon name="x" size={13} />
      </button>
      {(error || scopeUnsupported) && (
        <span
          id={errorId}
          className="adv-hint"
          style={{ gridColumn: "1 / -1", color: "var(--bad-fg)" }}
        >
          {error ?? "Task-variable conditions are only available on the Tasks page."}
        </span>
      )}
    </div>
  );
};
