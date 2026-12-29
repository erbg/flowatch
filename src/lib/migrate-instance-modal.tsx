// SPDX-License-Identifier: Apache-2.0

/**
 * Migrate-instance modal: move a running process instance to another
 * version of its process definition.
 *
 * Wire: POST /runtime/process-instances/{id}/migrate with a migration
 * document `{toProcessDefinitionId, activityMappings?}`. The engine maps
 * every active activity whose id also exists in the target definition on
 * its own; an explicit mapping is only needed for ids that changed.
 *
 * Current activities come from the runtime executions (GET
 * /runtime/executions?processInstanceId=…), the same state the migration
 * works on. Historic "unfinished" activity rows are not used: they can stay
 * open after earlier migrations or for scopes and would list stale entries.
 * Scope executions with active children (sub-process containers) and
 * waiting boundary events are left out; the engine carries them along.
 *
 * Flowable REST has no per-instance validate endpoint, and the engine
 * silently accepts mappings for ids that are not active. So the modal
 * validates client-side: it loads the target's BPMN XML, lists its flow
 * nodes and blocks Migrate while an active activity has no allowed target
 * (same id or explicit mapping). Allowed targets are nodes where an instance
 * can wait, because mapping onto a synchronous task makes the engine run it
 * at once; see `allowedTargets` for the exceptions. A same-id target that no
 * longer waits stays allowed, with a warning (`runsAtOnce`). If the target
 * XML cannot be loaded, the check is skipped and the engine decides.
 *
 * The engine also accepts a suspended instance and a suspended target
 * version, so those are confirmed by the operator, not blocked.
 *
 * Retryable-creation shape (modal conventions): engine failure renders an
 * in-modal ErrorBox, the chosen target and mappings are preserved.
 */

import React from "react";
import {
  api,
  type FlowableExecution,
  type FlowableProcessDefinition,
  type FlowableProcessInstance,
  type ProcessInstanceMigrationDocument,
} from "../api";
import { Icon, toast } from "../components";
import { ErrorBox } from "./error-box";
import { useApi } from "./useApi";

const BPMN_MODEL_NS = "http://www.omg.org/spec/BPMN/20100524/MODEL";
const FLOW_NODE_RE =
  /(Task|^task|Event|Gateway|SubProcess|^subProcess|^callActivity|^transaction)$/;
const EXTENSION_NS = ["http://flowable.org/bpmn", "http://activiti.org/bpmn"];
const WAIT_TYPES = new Set([
  "userTask",
  "receiveTask",
  "intermediateCatchEvent",
  "eventBasedGateway",
  "callActivity",
  "subProcess",
  "transaction",
  "adHocSubProcess",
]);

export interface FlowNode {
  id: string;
  name?: string | undefined;
  type: string;
  /** The instance does not stop here: not a migration target by itself. */
  noWait?: true;
  /** Parallel or inclusive join: an instance can sit at it. */
  join?: true;
  /** Start event of an event sub-process. */
  eventStart?: true;
}

const extension = (el: Element, name: string) =>
  EXTENSION_NS.map((ns) => el.getAttributeNS(ns, name)).find(Boolean);

const isEventSubProcess = (el: Element | null) => el?.getAttribute("triggeredByEvent") === "true";

const flag = (el: Element, name: string) => extension(el, name)?.toLowerCase() === "true";

const canWait = (el: Element): boolean => {
  // Entered by its start event, never by a mapping.
  if (isEventSubProcess(el)) return false;
  if (WAIT_TYPES.has(el.localName)) return true;
  if (!/(Task|^task)$/.test(el.localName)) return false;
  const type = extension(el, "type");
  return (
    flag(el, "async") || flag(el, "triggerable") || type === "external-worker" || type === "case"
  );
};

/** Flow nodes (tasks, events, gateways, sub-processes) of a BPMN XML. */
export const parseFlowNodes = (xml: string): FlowNode[] => {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) return [];
  const out: FlowNode[] = [];
  const all = Array.from(doc.getElementsByTagNameNS(BPMN_MODEL_NS, "*"));
  const incoming = new Map<string, number>();
  for (const el of all) {
    const to = el.localName === "sequenceFlow" ? el.getAttribute("targetRef") : null;
    if (to) incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  for (const el of all) {
    const id = el.getAttribute("id");
    if (!id || !FLOW_NODE_RE.test(el.localName)) continue;
    const node: FlowNode = { id, name: el.getAttribute("name") ?? undefined, type: el.localName };
    if (!canWait(el)) node.noWait = true;
    if (/^(parallel|inclusive)Gateway$/.test(el.localName) && (incoming.get(id) ?? 0) > 1)
      node.join = true;
    if (el.localName === "startEvent" && isEventSubProcess(el.parentElement)) {
      node.eventStart = true;
    }
    out.push(node);
  }
  return out;
};

/**
 * Distinct ids of the activities the instance currently sits in, in
 * first-seen order. Leaves only: an execution whose children also carry an
 * activity is a scope (sub-process container) and is skipped. Boundary
 * events are skipped when the source model is known (they move with the
 * activity they are attached to).
 */
export const currentActivityIds = (
  executions: FlowableExecution[],
  sourceNodes: FlowNode[] | null,
): string[] => {
  const withActivity = executions.filter((e) => !!e.activityId);
  const scopeIds = new Set(withActivity.map((e) => e.parentId).filter(Boolean));
  const boundary = new Set(
    (sourceNodes ?? []).filter((n) => n.type === "boundaryEvent").map((n) => n.id),
  );
  const ids = withActivity
    .filter((e) => !scopeIds.has(e.id))
    .map((e) => e.activityId as string)
    .filter((id) => !boundary.has(id));
  return [...new Set(ids)];
};

/**
 * Target nodes a current activity may be mapped to: wait states, plus
 * - the same id with the same element type (any type if the source model is
 *   unknown),
 * - for a parallel/inclusive join, a join of the same element type,
 * - for an event sub-process start, another event sub-process start.
 */
export const allowedTargets = (
  from: string,
  sourceNodes: FlowNode[] | null,
  targetNodes: FlowNode[],
): FlowNode[] => {
  const source = sourceNodes?.find((n) => n.id === from);
  return targetNodes.filter(
    (n) =>
      !n.noWait ||
      (n.id === from && (!source || source.type === n.type)) ||
      (!!source?.join && !!n.join && source.type === n.type) ||
      (!!source?.eventStart && !!n.eventStart),
  );
};

/**
 * Active ids mapped to their own id where the current node holds the instance
 * (a wait state or a join) and the target node does not: the engine runs it on
 * migration. Empty when either model is unknown.
 */
export const runsAtOnce = (
  activeIds: string[],
  targetNodes: FlowNode[] | null,
  mapping: Record<string, string>,
  sourceNodes: FlowNode[] | null,
): string[] =>
  activeIds.filter((id) => {
    const source = sourceNodes?.find((n) => n.id === id);
    const target = targetNodes?.find((n) => n.id === id);
    if (mapping[id] !== id || !source || !target?.noWait || source.type !== target.type) {
      return false;
    }
    return !source.noWait || (!!source.join && !target.join);
  });

/** Default target per active id: the same id if it is allowed, else "". */
export const defaultMapping = (
  activeIds: string[],
  targetNodes: FlowNode[] | null,
  sourceNodes: FlowNode[] | null = null,
): Record<string, string> =>
  Object.fromEntries(
    activeIds.map((from) => [
      from,
      targetNodes === null ||
      allowedTargets(from, sourceNodes, targetNodes).some((n) => n.id === from)
        ? from
        : "",
    ]),
  );

/**
 * Active ids that would have no allowed place in the target. Empty when the
 * target nodes are unknown (XML not loadable): the engine is then the judge.
 */
export const unmappedActivities = (
  activeIds: string[],
  targetNodes: FlowNode[] | null,
  mapping: Record<string, string>,
  sourceNodes: FlowNode[] | null = null,
): string[] => {
  if (targetNodes === null) return [];
  return activeIds.filter(
    (from) => !allowedTargets(from, sourceNodes, targetNodes).some((n) => n.id === mapping[from]),
  );
};

export const buildMigrationDocument = (
  toProcessDefinitionId: string,
  mapping: Record<string, string>,
): ProcessInstanceMigrationDocument => {
  const activityMappings = Object.entries(mapping)
    .filter(([from, to]) => to !== "" && to !== from)
    .map(([fromActivityId, toActivityId]) => ({ fromActivityId, toActivityId }));
  return activityMappings.length > 0
    ? { toProcessDefinitionId, activityMappings }
    : { toProcessDefinitionId };
};

const fetchVersions = async (
  instance: FlowableProcessInstance,
): Promise<FlowableProcessDefinition[]> => {
  const key = instance.processDefinitionKey;
  if (!key) {
    const current = await api.getProcessDefinition(instance.processDefinitionId);
    if (!current.key) throw new Error("Cannot resolve the process key of this instance.");
    return fetchVersions({ ...instance, processDefinitionKey: current.key });
  }
  const params: Record<string, string | number> = {
    key,
    sort: "version",
    order: "desc",
    size: 100,
  };
  if (instance.tenantId) params.tenantId = instance.tenantId;
  const page = await api.listProcessDefinitions(params);
  return page.data ?? [];
};

const EXECUTIONS_PAGE_SIZE = 500;

const fetchCurrentActivities = async (
  instance: FlowableProcessInstance,
): Promise<{ ids: string[]; sourceNodes: FlowNode[] | null }> => {
  const [page, sourceNodes] = await Promise.all([
    api.listExecutions({ processInstanceId: instance.id, size: EXECUTIONS_PAGE_SIZE }),
    fetchTargetNodes(instance.processDefinitionId),
  ]);
  const executions = page.data ?? [];
  // A truncated page would hide current activities from the mapping table and
  // the unmapped check, leaving Migrate enabled on an incomplete mapping.
  if ((page.total ?? executions.length) > executions.length) {
    throw new Error(
      `This instance has ${page.total} executions; only ${executions.length} could be loaded, so the migration cannot be validated safely.`,
    );
  }
  return { ids: currentActivityIds(executions, sourceNodes), sourceNodes };
};

const fetchTargetNodes = async (definitionId: string): Promise<FlowNode[] | null> => {
  if (!definitionId) return null;
  try {
    const nodes = parseFlowNodes(await api.getProcessDefinitionResource(definitionId));
    return nodes.length > 0 ? nodes : null;
  } catch {
    // No XML (404) or unparsable: skip the client-side check.
    return null;
  }
};

export interface MigrateInstanceModalProps {
  /** When null, the modal is closed. */
  instance: FlowableProcessInstance | null;
  onClose: () => void;
  /** Fired after the engine accepted the migration. */
  onMigrated: (toDefinition: FlowableProcessDefinition) => void;
  triggerRef?: React.RefObject<HTMLElement | null> | undefined;
}

export const MigrateInstanceModal: React.FC<MigrateInstanceModalProps> = ({
  instance,
  onClose,
  onMigrated,
  triggerRef,
}) => {
  if (!instance) return null;
  return (
    <MigrateInstanceDialog
      // Remount per instance so no state leaks between openings.
      key={instance.id}
      instance={instance}
      onClose={onClose}
      onMigrated={onMigrated}
      triggerRef={triggerRef}
    />
  );
};

function MigrateInstanceDialog({
  instance,
  onClose,
  onMigrated,
  triggerRef,
}: MigrateInstanceModalProps & { instance: FlowableProcessInstance }) {
  const versions = useApi<FlowableProcessDefinition[]>(
    () => fetchVersions(instance),
    [instance.id],
  );
  const active = useApi<{ ids: string[]; sourceNodes: FlowNode[] | null }>(
    () => fetchCurrentActivities(instance),
    [instance.id],
  );
  const [targetId, setTargetId] = React.useState("");
  // Only the operator's choices are state; defaults are derived on render.
  const [overrides, setOverrides] = React.useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const selectRef = React.useRef<HTMLSelectElement | null>(null);

  const candidates = (versions.data ?? []).filter((d) => d.id !== instance.processDefinitionId);
  const current = (versions.data ?? []).find((d) => d.id === instance.processDefinitionId);

  // Preselect the newest version NEWER than the current one once the list
  // arrives. Never default to a downgrade: when the instance already runs the
  // newest version (or the current one is unknown) the operator must choose.
  React.useEffect(() => {
    const newer = current ? candidates.find((d) => d.version > current.version) : undefined;
    if (!targetId && newer) setTargetId(newer.id);
  }, [candidates, current, targetId]);

  // Tagged with its definition id: right after a target change useApi still
  // holds the previous target's nodes.
  const target = useApi(
    async () => ({ id: targetId, nodes: await fetchTargetNodes(targetId) }),
    [targetId],
  );
  const activeIds = React.useMemo(() => active.data?.ids ?? [], [active.data]);
  const sourceNodes = active.data?.sourceNodes ?? null;
  const sourceName = (id: string) => sourceNodes?.find((n) => n.id === id)?.name;

  React.useEffect(() => {
    setTimeout(() => selectRef.current?.focus(), 0);
  }, []);

  const closeWithFocus = React.useCallback(() => {
    triggerRef?.current?.focus();
    onClose();
  }, [onClose, triggerRef]);

  React.useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeWithFocus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, closeWithFocus]);

  const targetLoading = target.loading || target.data?.id !== targetId;
  const targetNodes = targetLoading ? null : (target.data?.nodes ?? null);
  const defaults = defaultMapping(activeIds, targetNodes, sourceNodes);
  const mapping = Object.fromEntries(
    // Own keys only: an activity may be called "constructor" or "toString".
    activeIds.map((from) => [
      from,
      (Object.hasOwn(overrides, from) ? overrides[from] : defaults[from]) ?? "",
    ]),
  );
  const missing = targetLoading
    ? activeIds
    : unmappedActivities(activeIds, targetNodes, mapping, sourceNodes);
  const loading = versions.loading || active.loading || targetLoading;
  const immediate = loading ? [] : runsAtOnce(activeIds, targetNodes, mapping, sourceNodes);
  const targetDef = candidates.find((d) => d.id === targetId);
  const showSuspended = candidates.length > 0 && (!!instance.suspended || !!targetDef?.suspended);
  const unconfirmed = showSuspended && !confirmed;
  const canSubmit =
    !busy && !loading && !active.error && !!targetId && missing.length === 0 && !unconfirmed;
  const showUnmapped = candidates.length > 0 && !loading && missing.length > 0;
  const unmappedId = React.useId();
  const suspendedId = React.useId();
  const runsId = React.useId();
  const showRuns = candidates.length > 0 && immediate.length > 0;
  const describedBy = [showUnmapped && unmappedId, showRuns && runsId, unconfirmed && suspendedId]
    .filter(Boolean)
    .join(" ");

  const submit = async () => {
    if (!canSubmit || !targetDef) return;
    setError(null);
    setBusy(true);
    try {
      await api.migrateProcessInstance(instance.id, buildMigrationDocument(targetId, mapping));
      setBusy(false);
      toast({
        kind: "ok",
        text: `Migrated to version ${targetDef.version}`,
        sub: `instance ${instance.id}`,
        ttl: 4000,
      });
      onClose();
      onMigrated(targetDef);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
      setBusy(false);
    }
  };

  const nodeLabel = (n: FlowNode) => (n.name ? `${n.name} (${n.id})` : n.id);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop is mouse-dismissal; keyboard Escape handler lives on the document
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop is a decorative click target; the modal itself owns interactivity
    <div
      className="modal-back"
      data-testid="migrate-instance-modal"
      onClick={() => {
        if (!busy) closeWithFocus();
      }}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: stopPropagation only — no interactive role on the panel itself */}
      <div
        className="modal modal-migrate"
        role="dialog"
        aria-modal="true"
        aria-labelledby="migrate-instance-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-hd">
          <h3 id="migrate-instance-title">Migrate process instance</h3>
          <button
            type="button"
            className="icon-btn modal-close-end"
            onClick={closeWithFocus}
            disabled={busy}
            aria-label="Close migrate instance modal"
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="modal-bd">
          <p className="mute migrate-intro">
            Instance <span className="mono">{instance.id}</span>
            {current && (
              <>
                {" "}
                runs on <strong>{current.name || current.key}</strong>{" "}
                <span className="mono">version {current.version}</span>
              </>
            )}
            .
          </p>

          {versions.error && <ErrorBox error={versions.error} onRetry={versions.reload} />}
          {!versions.loading && !versions.error && candidates.length === 0 && (
            <p data-testid="migrate-no-versions" className="fs-12">
              There is no other version of this process definition to migrate to. Deploy a new
              version first.
            </p>
          )}

          {candidates.length > 0 && (
            <>
              <label htmlFor="migrate-target" className="migrate-label">
                Target version
              </label>
              <select
                ref={selectRef}
                id="migrate-target"
                data-testid="migrate-target"
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value);
                  setOverrides({});
                  setConfirmed(false);
                  setError(null);
                }}
                disabled={busy}
                className="migrate-target"
              >
                {!targetId && <option value="">— choose a target version —</option>}
                {candidates.map((d) => (
                  <option key={d.id} value={d.id}>
                    v{d.version}
                    {current && d.version > current.version ? " (newer)" : ""}
                    {current && d.version < current.version ? " (older)" : ""}
                    {d.suspended ? " · suspended" : ""} — {d.id}
                  </option>
                ))}
              </select>

              <div className="migrate-subhd">Current activities</div>
              {active.error && <ErrorBox error={active.error} onRetry={active.reload} />}
              {loading && !active.error && <p className="mute fs-12">Loading…</p>}
              {!loading && !active.error && activeIds.length === 0 && (
                <p className="mute fs-12">
                  The instance is not waiting in any activity: it is moved without activity
                  mappings.
                </p>
              )}
              {!loading && !active.error && activeIds.length > 0 && (
                <table className="tbl" data-testid="migrate-mapping-table">
                  <thead>
                    <tr>
                      <th scope="col">Current activity</th>
                      <th scope="col">Target activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeIds.map((from) => {
                      const unmapped = missing.includes(from);
                      return (
                        <tr key={from} data-testid={`migrate-mapping-row-${from}`}>
                          <td>
                            {sourceName(from) && <div>{sourceName(from)}</div>}
                            <div className="mono mute cell-sub">{from}</div>
                          </td>
                          <td>
                            {targetNodes ? (
                              <select
                                aria-label={`Target activity for ${from}`}
                                data-testid={`migrate-mapping-${from}`}
                                value={mapping[from] ?? ""}
                                onChange={(e) =>
                                  setOverrides((o) => ({ ...o, [from]: e.target.value }))
                                }
                                disabled={busy}
                                className="migrate-map"
                                data-invalid={unmapped ? "1" : undefined}
                              >
                                <option value="">— choose a target activity —</option>
                                {allowedTargets(from, sourceNodes, targetNodes).map((n) => (
                                  <option key={n.id} value={n.id}>
                                    {nodeLabel(n)}
                                    {n.id === from ? " · same id" : ""}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="mute fs-12">
                                same id (target diagram not available, engine decides)
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}

          <div role="status">
            {showUnmapped && (
              <p id={unmappedId} data-testid="migrate-unmapped" className="migrate-unmapped">
                {missing.join(", ")} {missing.length === 1 ? "has" : "have"} no matching activity in
                the target version where the instance can wait. Choose a target activity.
              </p>
            )}
            {showRuns && (
              <p id={runsId} data-testid="migrate-runs-at-once" className="migrate-suspended">
                {immediate.join(", ")} {immediate.length === 1 ? "is" : "are"} not a wait state in
                the target version: the engine runs it at once on migration.
              </p>
            )}
            {showSuspended && (
              <p id={suspendedId} data-testid="migrate-suspended" className="migrate-suspended">
                {instance.suspended &&
                  "This instance is suspended: it stays suspended on the new version. "}
                {targetDef?.suspended &&
                  `Target version ${targetDef.version} is suspended${
                    instance.suspended
                      ? "."
                      : ": the instance stays active and runs on a suspended version."
                  }`}
              </p>
            )}
          </div>
          {showSuspended && (
            <label className="migrate-confirm">
              <input
                type="checkbox"
                aria-describedby={suspendedId}
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={busy}
              />
              Migrate anyway
            </label>
          )}

          {error && (
            <div className="mt-3">
              <ErrorBox error={error} />
            </div>
          )}
        </div>
        <div className="modal-ft">
          <button type="button" className="btn" onClick={closeWithFocus} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-variant="primary"
            data-testid="migrate-instance-submit"
            onClick={submit}
            disabled={!canSubmit}
            aria-describedby={describedBy || undefined}
          >
            {busy ? "Migrating…" : "Migrate"}
          </button>
        </div>
      </div>
    </div>
  );
}
