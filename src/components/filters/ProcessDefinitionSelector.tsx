// SPDX-License-Identifier: Apache-2.0

/**
 * Searchable process-definition picker for the advanced filters.
 *
 * Two kinds of option per definition key:
 *   - "All versions" → sets the KEY filter (processDefinitionKey), which the
 *     engine matches across every deployed version of that definition.
 *   - one entry per version → sets the ID filter (processDefinitionId).
 *
 * The option list is loaded once per open from GET /repository/process-
 * definitions (bounded, tenant-scoped) and narrowed locally while typing.
 * When there are more definitions than that bound, typing searches the engine
 * instead (name OR key, merged here because Flowable has no OR between them).
 * Either way this filters the PICKER's options only; the list results are
 * always queried server-side. Keyboard: ↑/↓ move, Enter selects, Escape closes.
 */

import React from "react";
import { api, type FlowableProcessDefinition } from "../../api";
import { Icon } from "../../components";

export interface DefinitionSelection {
  key: string;
  id: string;
}

export interface ProcessDefinitionSelectorProps {
  id: string;
  value: DefinitionSelection;
  onChange: (next: DefinitionSelection) => void;
  tenantId: string;
}

const OPTION_LIMIT = 500;
const SEARCH_DEBOUNCE_MS = 250;

interface SearchResult {
  /** Tenant + query the result belongs to; a mismatch means it is stale. */
  request: string;
  defs: FlowableProcessDefinition[];
  truncated: boolean;
  error: string | null;
}

const listParams = (tenantId: string) => ({
  size: OPTION_LIMIT,
  sort: "key",
  order: "asc",
  ...(tenantId ? { tenantId } : {}),
});

async function searchDefinitions(q: string, tenantId: string) {
  const pattern = `%${q}%`;
  const pages = await Promise.all([
    api.listProcessDefinitions({ ...listParams(tenantId), nameLikeIgnoreCase: pattern }),
    api.listProcessDefinitions({ ...listParams(tenantId), keyLike: pattern }),
  ]);
  const byId = new Map(pages.flatMap((p) => p.data).map((d) => [d.id, d]));
  return {
    defs: [...byId.values()].sort((a, b) => a.key.localeCompare(b.key)),
    truncated: pages.some((p) => p.total > p.data.length),
  };
}

interface Option {
  kind: "key" | "version";
  key: string;
  id: string;
  label: string;
  meta: string;
}

function buildOptions(defs: FlowableProcessDefinition[], q: string): Option[] {
  const needle = q.trim().toLowerCase();
  const byKey = new Map<string, FlowableProcessDefinition[]>();
  for (const d of defs) {
    const hay = `${d.name ?? ""} ${d.key} ${d.id}`.toLowerCase();
    if (needle && !hay.includes(needle)) continue;
    const bucket = byKey.get(d.key);
    if (bucket) bucket.push(d);
    else byKey.set(d.key, [d]);
  }
  const out: Option[] = [];
  for (const [key, versions] of byKey) {
    versions.sort((a, b) => b.version - a.version);
    const latest = versions[0];
    out.push({
      kind: "key",
      key,
      id: "",
      label: `${latest?.name || key} — all versions`,
      meta: key,
    });
    for (const d of versions) {
      out.push({
        kind: "version",
        key,
        id: d.id,
        label: `${d.name || d.key} · v${d.version}`,
        meta: d.id,
      });
    }
  }
  return out;
}

export const ProcessDefinitionSelector: React.FC<ProcessDefinitionSelectorProps> = ({
  id,
  value,
  onChange,
  tenantId,
}) => {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [defs, setDefs] = React.useState<FlowableProcessDefinition[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [active, setActive] = React.useState(0);
  const [search, setSearch] = React.useState<SearchResult | null>(null);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const listId = `${id}-listbox`;

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    api
      .listProcessDefinitions(listParams(tenantId))
      .then((page) => {
        if (cancelled) return;
        setDefs(page.data);
        setTotal(page.total);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message || "Failed to load definitions");
      });
    setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      cancelled = true;
    };
  }, [open, tenantId]);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const needle = query.trim();
  const serverMode = total > OPTION_LIMIT && needle !== "";
  const request = JSON.stringify([tenantId, needle]);
  // Results of an older query or tenant are never shown (or selectable).
  const result = serverMode && search?.request === request ? search : null;
  const searching = serverMode && !result;

  React.useEffect(() => {
    if (!open || !serverMode) return;
    let cancelled = false;
    setSearch(null);
    const timer = setTimeout(() => {
      searchDefinitions(needle, tenantId)
        .then((found) => {
          if (cancelled) return;
          setSearch({ request, ...found, error: null });
          setActive(0);
        })
        .catch((e: Error) => {
          if (cancelled) return;
          const message = e.message || "Failed to search definitions";
          setSearch({ request, defs: [], truncated: false, error: message });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, serverMode, needle, tenantId, request]);

  // Server results are already filtered by the engine: no client-side needle.
  const options = React.useMemo(
    () => (serverMode ? buildOptions(result?.defs ?? [], "") : buildOptions(defs ?? [], query)),
    [serverMode, result, defs, query],
  );
  // A failed list load says nothing about a search that is running or done.
  const shownError = serverMode ? result?.error : error;
  const loading = !shownError && (defs === null || searching);
  const messages: string[] = [];
  if (shownError) messages.push(shownError);
  if (loading) messages.push(searching ? "Searching…" : "Loading…");
  if (!shownError && !loading && options.length === 0) {
    messages.push(`No matching definitions${serverMode ? " (keys are case-sensitive)" : ""}`);
  }
  if (result?.truncated) {
    messages.push("Too many matches to show them all — refine the search.");
  }
  if (!serverMode && defs !== null && total > defs.length) {
    messages.push(
      `Showing the first ${defs.length} of ${total} definitions — type to search them all.`,
    );
  }

  const select = (o: Option) => {
    onChange(o.kind === "key" ? { key: o.key, id: "" } : { key: "", id: o.id });
    setOpen(false);
    setQuery("");
    setActive(0);
    triggerRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, Math.max(0, options.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      // Never let Enter inside the picker submit the surrounding filter form.
      e.preventDefault();
      const o = options[active];
      if (o) select(o);
    }
  };

  const display = value.id
    ? value.id
    : value.key
      ? `${value.key} (all versions)`
      : "Any definition";

  return (
    <div className="adv-field adv-def" ref={rootRef}>
      <label htmlFor={id}>Process definition</label>
      <div style={{ display: "flex", gap: 4 }}>
        <button
          id={id}
          ref={triggerRef}
          type="button"
          className="input adv-def-trigger"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen((o) => !o)}
          data-testid="definition-selector"
          title={display}
        >
          <span
            style={{ overflow: "hidden", textOverflow: "ellipsis" }}
            className={value.id || value.key ? "" : "mute"}
          >
            {display}
          </span>
          <Icon name="chevron" size={11} />
        </button>
        {(value.id || value.key) && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Clear process definition"
            onClick={() => onChange({ key: "", id: "" })}
            data-testid="definition-clear"
          >
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {/* Mounted while the popup is closed too: a live region added together
          with its text is often not announced. */}
      <div className="sr-only" role="status" data-testid="definition-announcer">
        {open ? messages.join(" ") : ""}
      </div>
      {open && (
        <div className="adv-def-pop">
          <input
            ref={searchRef}
            className="input"
            placeholder="Search name or key…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
            aria-label="Search process definitions"
            data-testid="definition-search"
          />
          <div
            id={listId}
            role="listbox"
            className="adv-def-list"
            aria-label="Process definitions"
            aria-busy={loading || undefined}
          >
            {options.map((o, i) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection is handled on the combobox input (↑/↓/Enter via aria-activedescendant)
              <div
                key={`${o.kind}-${o.key}-${o.id}`}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                data-active={i === active ? "1" : "0"}
                data-kind={o.kind}
                className="adv-def-option"
                style={o.kind === "version" ? { paddingLeft: 20 } : undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => select(o)}
                data-testid={`definition-option-${o.kind}`}
              >
                <span>{o.label}</span>
                <span className="mono">{o.meta}</span>
              </div>
            ))}
          </div>
          {/* Outside the listbox (options only); announced by the region above. */}
          <div className="adv-def-status" data-testid="definition-status">
            {messages.map((m) => (
              <div key={m}>{m}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
