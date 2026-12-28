// SPDX-License-Identifier: Apache-2.0

/**
 * Unit suite for the migrate-instance modal: pure helpers (BPMN flow-node
 * parsing, default mapping, unmapped check, migration document) and the
 * modal flow (target preselect, mapping gate, submit, in-modal error).
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  FlowableError,
  type FlowableExecution,
  type FlowablePage,
  type FlowableProcessDefinition,
  type FlowableProcessInstance,
} from "../../api";
import {
  allowedTargets,
  buildMigrationDocument,
  currentActivityIds,
  defaultMapping,
  MigrateInstanceModal,
  parseFlowNodes,
  unmappedActivities,
} from "../migrate-instance-modal";

const xml = (taskId: string) => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" targetNamespace="t">
  <process id="loanApproval" name="Loan">
    <startEvent id="start" />
    <sequenceFlow id="f1" sourceRef="start" targetRef="${taskId}" />
    <userTask id="${taskId}" name="Approve" />
    <subProcess id="sub"><serviceTask id="inner" /></subProcess>
    <exclusiveGateway id="gw" />
    <endEvent id="end" />
  </process>
  <bpmndi:BPMNDiagram id="d"><bpmndi:BPMNPlane id="pl" bpmnElement="loanApproval" /></bpmndi:BPMNDiagram>
</definitions>`;

describe("migrate-instance helpers", () => {
  it("parseFlowNodes keeps tasks, events, gateways, sub-processes; drops flows and DI", () => {
    const ids = parseFlowNodes(xml("approveTask")).map((n) => n.id);
    expect(ids).toEqual(["start", "approveTask", "sub", "inner", "gw", "end"]);
    expect(parseFlowNodes(xml("approveTask"))[1]).toEqual({
      id: "approveTask",
      name: "Approve",
      type: "userTask",
    });
  });

  it("parseFlowNodes returns [] for unparsable XML", () => {
    expect(parseFlowNodes("<not-xml")).toEqual([]);
  });

  it("currentActivityIds keeps leaf executions only, de-duplicated", () => {
    const ex = (id: string, activityId: string | null, parentId: string | null = "pi") =>
      ({ id, activityId, parentId }) as FlowableExecution;
    const executions = [
      ex("pi", null, null), // process-instance root
      ex("e-sub", "sub", "pi"), // sub-process scope with an active child
      ex("e-inner", "inner", "e-sub"),
      ex("e-mi1", "approveTask"), // multi-instance children: same activity
      ex("e-mi2", "approveTask"),
      ex("e-idle", null), // concurrent root without activity
    ];
    expect(currentActivityIds(executions, null)).toEqual(["inner", "approveTask"]);
  });

  it("currentActivityIds drops waiting boundary events when the source model is known", () => {
    const nodes = [
      { id: "approveTask", type: "userTask" },
      { id: "timeout", type: "boundaryEvent" },
    ];
    const executions = [
      { id: "e1", activityId: "approveTask", parentId: "pi" },
      { id: "e2", activityId: "timeout", parentId: "pi" },
    ] as FlowableExecution[];
    expect(currentActivityIds(executions, nodes)).toEqual(["approveTask"]);
    // Unknown model: keep everything, the engine decides.
    expect(currentActivityIds(executions, null)).toEqual(["approveTask", "timeout"]);
  });

  it("defaultMapping keeps the same id when the target has it, else empty", () => {
    const nodes = parseFlowNodes(xml("approveTask"));
    expect(defaultMapping(["approveTask", "gone"], nodes)).toEqual({
      approveTask: "approveTask",
      gone: "",
    });
    // Target unknown: assume same id (engine decides).
    expect(defaultMapping(["gone"], null)).toEqual({ gone: "gone" });
  });

  it("unmappedActivities lists ids without a valid target; empty when target unknown", () => {
    const nodes = parseFlowNodes(xml("approveTask"));
    expect(
      unmappedActivities(["approveTask", "gone"], nodes, { approveTask: "approveTask", gone: "" }),
    ).toEqual(["gone"]);
    expect(unmappedActivities(["gone"], nodes, { gone: "approveTask" })).toEqual([]);
    expect(unmappedActivities(["gone"], nodes, { gone: "end" })).toEqual(["gone"]);
    expect(unmappedActivities(["gone"], null, {})).toEqual([]);
  });

  it("buildMigrationDocument only sends mappings for changed ids", () => {
    expect(buildMigrationDocument("def:2", { a: "a" })).toEqual({ toProcessDefinitionId: "def:2" });
    expect(buildMigrationDocument("def:2", { a: "a", b: "c" })).toEqual({
      toProcessDefinitionId: "def:2",
      activityMappings: [{ fromActivityId: "b", toActivityId: "c" }],
    });
  });
});

const model = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:flowable="http://flowable.org/bpmn" xmlns:activiti="http://activiti.org/bpmn"
  targetNamespace="t"><process id="p">${body}</process></definitions>`;

const flow = (id: string, to: string) =>
  `<sequenceFlow id="${id}" sourceRef="x" targetRef="${to}" />`;

describe("migrate-instance wait-state filter", () => {
  const target = parseFlowNodes(
    model(`
    <startEvent id="start" />
    <userTask id="user" /><receiveTask id="receive" />
    <intermediateCatchEvent id="catch" /><eventBasedGateway id="eventGw" />
    <callActivity id="call" /><subProcess id="sub" /><transaction id="tx" /><adHocSubProcess id="adhoc" />
    <serviceTask id="async" flowable:async="true" />
    <scriptTask id="legacyAsync" activiti:async="true" />
    <serviceTask id="triggerable" flowable:triggerable="true" />
    <serviceTask id="worker" flowable:type="external-worker" />
    <serviceTask id="case" flowable:type="case" />
    <serviceTask id="service" /><scriptTask id="script" /><businessRuleTask id="rule" />
    <sendTask id="send" /><manualTask id="manual" /><task id="plain" />
    <serviceTask id="notAsync" flowable:async="false" />
    <intermediateThrowEvent id="throw" /><boundaryEvent id="boundary" /><endEvent id="end" />
    <exclusiveGateway id="xor" />
    <parallelGateway id="fork" />
    <parallelGateway id="joinRenamed" />${flow("a", "joinRenamed")}${flow("b", "joinRenamed")}
    <inclusiveGateway id="orJoin" />${flow("c", "orJoin")}${flow("d", "orJoin")}
    <subProcess id="esub" triggeredByEvent="true"><startEvent id="esubStartRenamed" /></subProcess>
  `),
  );
  const WAITING = [
    "user",
    "receive",
    "catch",
    "eventGw",
    "call",
    "sub",
    "tx",
    "adhoc",
    "async",
    "legacyAsync",
    "triggerable",
    "worker",
    "case",
  ];
  const source = parseFlowNodes(
    model(`
    <userTask id="user" />
    <parallelGateway id="join" />${flow("a", "join")}${flow("b", "join")}
    <subProcess id="esub" triggeredByEvent="true"><startEvent id="esubStart" /></subProcess>
    <serviceTask id="service" />
  `),
  );
  const ids = (from: string, src = source as typeof source | null) =>
    allowedTargets(from, src, target).map((n) => n.id);

  it("offers only nodes where an instance can wait", () => {
    expect(ids("user")).toEqual(WAITING);
  });

  it("lets a join move to a join of the same element type, also renamed", () => {
    expect(ids("join")).toEqual([...WAITING, "joinRenamed"]);
  });

  it("lets an event sub-process start move to another one, not to the process start", () => {
    expect(ids("esubStart")).toEqual([...WAITING, "esubStartRenamed"]);
  });

  it("keeps the same id with the same element type, or any type if the source is unknown", () => {
    expect(ids("service")).toContain("service");
    expect(ids("service", null)).toContain("service");
    expect(ids("end", null)).toContain("end");
    expect(ids("user", null)).not.toContain("service");
  });

  it("does not treat an exclusive merge as a join", () => {
    const merge = (id: string) =>
      `<exclusiveGateway id="${id}" />${flow(`${id}-a`, id)}${flow(`${id}-b`, id)}`;
    const nodes = parseFlowNodes(model(merge("m1") + merge("m2")));
    expect(allowedTargets("m1", nodes, nodes).map((n) => n.id)).toEqual(["m1"]);
  });

  it("reads async and triggerable whatever their case", () => {
    const nodes = parseFlowNodes(
      model(`<serviceTask id="a" flowable:async="TRUE" />
        <serviceTask id="t" flowable:triggerable="True" />`),
    );
    expect(nodes.filter((n) => n.noWait)).toEqual([]);
  });

  it("counts a same id turned non-wait as unmapped", () => {
    const changed = parseFlowNodes(model(`<serviceTask id="user" />`));
    expect(defaultMapping(["user"], changed, source)).toEqual({ user: "" });
    expect(unmappedActivities(["user"], changed, { user: "user" }, source)).toEqual(["user"]);
  });
});

const def = (version: number): FlowableProcessDefinition => ({
  id: `loanApproval:${version}:x`,
  key: "loanApproval",
  name: "Loan",
  version,
  deploymentId: `dep-${version}`,
});

const INSTANCE: FlowableProcessInstance = {
  id: "pi-1",
  processDefinitionId: "loanApproval:1:x",
  processDefinitionKey: "loanApproval",
  startTime: "2026-05-26T10:00:00.000Z",
};

const page = <T,>(data: T[]): FlowablePage<T> => ({
  data,
  total: data.length,
  start: 0,
  size: 100,
  sort: "id",
  order: "asc",
});

type Mutable = Record<string, unknown>;
const KEYS = [
  "listProcessDefinitions",
  "listExecutions",
  "getProcessDefinitionResource",
  "migrateProcessInstance",
] as const;

describe("<MigrateInstanceModal>", () => {
  const real: Mutable = {};
  let spies: Record<(typeof KEYS)[number], ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    spies = {} as typeof spies;
    for (const k of KEYS) {
      real[k] = (api as unknown as Mutable)[k];
      spies[k] = vi.fn();
      (api as unknown as Mutable)[k] = spies[k];
    }
    spies.listProcessDefinitions.mockResolvedValue(page([def(3), def(2), def(1)]));
    spies.listExecutions.mockResolvedValue(
      page([
        { id: "pi-1", activityId: null, parentId: null },
        { id: "e1", activityId: "approveTask", parentId: "pi-1" },
      ]),
    );
    spies.getProcessDefinitionResource.mockResolvedValue(xml("approveTask"));
    spies.migrateProcessInstance.mockResolvedValue(undefined);
  });

  afterEach(() => {
    for (const k of KEYS) (api as unknown as Mutable)[k] = real[k];
    cleanup();
  });

  it("renders nothing when closed", () => {
    render(<MigrateInstanceModal instance={null} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(screen.queryByTestId("migrate-instance-modal")).toBeNull();
  });

  it("preselects the newest other version and migrates without mappings when ids match", async () => {
    const onMigrated = vi.fn();
    const onClose = vi.fn();
    render(<MigrateInstanceModal instance={INSTANCE} onClose={onClose} onMigrated={onMigrated} />);
    const select = await screen.findByTestId("migrate-target");
    await waitFor(() => expect(select).toHaveValue("loanApproval:3:x"));
    // Current version is not offered as a target.
    expect(screen.queryByRole("option", { name: /^v1/ })).toBeNull();
    expect(spies.listProcessDefinitions).toHaveBeenCalledWith({
      key: "loanApproval",
      sort: "version",
      order: "desc",
      size: 100,
    });
    // Current activities come from the runtime executions, shown with the
    // name from the current definition's model.
    expect(spies.listExecutions).toHaveBeenCalledWith({ processInstanceId: "pi-1", size: 500 });
    expect(spies.getProcessDefinitionResource).toHaveBeenCalledWith("loanApproval:1:x");
    const row = await screen.findByTestId("migrate-mapping-row-approveTask");
    expect(row).toHaveTextContent("Approve");
    expect(screen.getAllByTestId(/^migrate-mapping-row-/)).toHaveLength(1);
    const submit = screen.getByTestId("migrate-instance-submit");
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(spies.migrateProcessInstance).toHaveBeenCalledWith("pi-1", {
        toProcessDefinitionId: "loanApproval:3:x",
      }),
    );
    await waitFor(() => expect(onMigrated).toHaveBeenCalledWith(def(3)));
    expect(onClose).toHaveBeenCalled();
  });

  it("blocks Migrate until a missing activity is mapped, then sends the mapping", async () => {
    spies.getProcessDefinitionResource.mockResolvedValue(xml("reviewTask"));
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-unmapped")).toHaveTextContent("approveTask");
    const submit = screen.getByTestId("migrate-instance-submit");
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId("migrate-mapping-approveTask"), {
      target: { value: "reviewTask" },
    });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.queryByTestId("migrate-unmapped")).toBeNull();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(spies.migrateProcessInstance).toHaveBeenCalledWith("pi-1", {
        toProcessDefinitionId: "loanApproval:3:x",
        activityMappings: [{ fromActivityId: "approveTask", toActivityId: "reviewTask" }],
      }),
    );
  });

  it("announces unmapped activities and describes the disabled button with them", async () => {
    spies.getProcessDefinitionResource.mockImplementation(async (id: string) =>
      xml(id === INSTANCE.processDefinitionId ? "approveTask" : "reviewTask"),
    );
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    const message = await screen.findByTestId("migrate-unmapped");
    expect(message.parentElement).toHaveAttribute("role", "status");
    const submit = screen.getByTestId("migrate-instance-submit");
    expect(submit).toHaveAttribute("aria-describedby", message.id);
    fireEvent.change(screen.getByTestId("migrate-mapping-approveTask"), {
      target: { value: "reviewTask" },
    });
    expect(submit).not.toHaveAttribute("aria-describedby");
  });

  it("never flashes the unmapped message when the ids match, also on a target change", async () => {
    // Activities last: a mapping filled in by a later effect would flash here.
    spies.listExecutions.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 100));
      return page([{ id: "e1", activityId: "approveTask", parentId: "pi-1" }]);
    });
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      const el = document.querySelector('[data-testid="migrate-unmapped"]');
      if (el) seen.push(el.textContent ?? "");
    });
    observer.observe(document.body, { childList: true, subtree: true });
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    const submit = await screen.findByTestId("migrate-instance-submit");
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.change(screen.getByTestId("migrate-target"), {
      target: { value: "loanApproval:2:x" },
    });
    // The previous target's model must not validate the new one.
    expect(submit).toBeDisabled();
    await waitFor(() => expect(submit).toBeEnabled());
    observer.disconnect();
    expect(seen).toEqual([]);
  });

  it("maps an activity named like an Object.prototype member to itself", async () => {
    spies.listExecutions.mockResolvedValue(
      page([{ id: "e1", activityId: "constructor", parentId: "pi-1" }]),
    );
    spies.getProcessDefinitionResource.mockResolvedValue(xml("constructor"));
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-mapping-constructor")).toHaveValue("constructor");
    expect(screen.queryByTestId("migrate-unmapped")).toBeNull();
    expect(screen.getByTestId("migrate-instance-submit")).toBeEnabled();
  });

  it("keeps the modal open with an ErrorBox when the engine rejects the migration", async () => {
    spies.migrateProcessInstance.mockRejectedValue(new FlowableError("Migration failed", 400));
    const onMigrated = vi.fn();
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={onMigrated} />);
    const submit = await screen.findByTestId("migrate-instance-submit");
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByTestId("error-box")).toHaveTextContent("Migration failed");
    expect(screen.getByTestId("migrate-instance-modal")).toBeInTheDocument();
    expect(onMigrated).not.toHaveBeenCalled();
  });

  it("never preselects a downgrade: on the newest version the operator must choose", async () => {
    render(
      <MigrateInstanceModal
        instance={{ ...INSTANCE, processDefinitionId: "loanApproval:3:x" }}
        onClose={vi.fn()}
        onMigrated={vi.fn()}
      />,
    );
    const select = await screen.findByTestId("migrate-target");
    await waitFor(() => expect(spies.listExecutions).toHaveBeenCalled());
    expect(select).toHaveValue("");
    expect(screen.getByTestId("migrate-instance-submit")).toBeDisabled();
  });

  it("refuses to validate when the executions page is truncated", async () => {
    spies.listExecutions.mockResolvedValue({
      ...page([{ id: "e1", activityId: "approveTask", parentId: "pi-1" }]),
      total: 900,
    });
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("error-box")).toHaveTextContent("900 executions");
    expect(screen.getByTestId("migrate-instance-submit")).toBeDisabled();
  });

  it("leaves a synchronous task out of the options and counts it as unmapped", async () => {
    spies.getProcessDefinitionResource.mockImplementation(async (id: string) =>
      id === INSTANCE.processDefinitionId
        ? xml("approveTask")
        : model(`<serviceTask id="approveTask" /><userTask id="review" />`),
    );
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-unmapped")).toHaveTextContent("approveTask");
    const options = Array.from(
      screen.getByTestId("migrate-mapping-approveTask").querySelectorAll("option"),
    ).map((o) => o.value);
    expect(options).toEqual(["", "review"]);
    expect(screen.getByTestId("migrate-instance-submit")).toBeDisabled();
  });

  it("requires a confirmation that names a suspended instance", async () => {
    render(
      <MigrateInstanceModal
        instance={{ ...INSTANCE, suspended: true }}
        onClose={vi.fn()}
        onMigrated={vi.fn()}
      />,
    );
    const warning = await screen.findByTestId("migrate-suspended");
    expect(warning).toHaveTextContent("stays suspended on the new version");
    const submit = screen.getByTestId("migrate-instance-submit");
    const confirm = screen.getByRole("checkbox", { name: "Migrate anyway" });
    expect(confirm).toHaveAttribute("aria-describedby", warning.id);
    // Rendered only once the preselected target has loaded.
    await screen.findByTestId("migrate-mapping-approveTask");
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("aria-describedby", warning.id);
    fireEvent.click(confirm);
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("aria-describedby");
  });

  it("requires a confirmation for a suspended target and resets it on a target change", async () => {
    spies.listProcessDefinitions.mockResolvedValue(
      page([{ ...def(3), suspended: true }, { ...def(2), suspended: true }, def(1)]),
    );
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    const warning = await screen.findByTestId("migrate-suspended");
    expect(warning).toHaveTextContent("Target version 3 is suspended");
    expect(warning).toHaveTextContent("stays active and runs on a suspended version");
    const submit = screen.getByTestId("migrate-instance-submit");
    fireEvent.click(screen.getByRole("checkbox", { name: "Migrate anyway" }));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.change(screen.getByTestId("migrate-target"), {
      target: { value: "loanApproval:2:x" },
    });
    expect(screen.getByRole("checkbox", { name: "Migrate anyway" })).not.toBeChecked();
    await screen.findByTestId("migrate-mapping-approveTask");
    expect(submit).toBeDisabled();
  });

  it("describes the button with both texts when unmapped and suspended", async () => {
    spies.getProcessDefinitionResource.mockImplementation(async (id: string) =>
      xml(id === INSTANCE.processDefinitionId ? "approveTask" : "reviewTask"),
    );
    render(
      <MigrateInstanceModal
        instance={{ ...INSTANCE, suspended: true }}
        onClose={vi.fn()}
        onMigrated={vi.fn()}
      />,
    );
    const unmapped = await screen.findByTestId("migrate-unmapped");
    const warning = screen.getByTestId("migrate-suspended");
    expect(screen.getByTestId("migrate-instance-submit")).toHaveAttribute(
      "aria-describedby",
      `${unmapped.id} ${warning.id}`,
    );
  });

  const models = (current: string, other: string) =>
    spies.getProcessDefinitionResource.mockImplementation(async (id: string) =>
      model(id === INSTANCE.processDefinitionId ? current : other),
    );

  it("warns, without blocking, when a same id stops being a wait state", async () => {
    models(
      `<serviceTask id="approveTask" flowable:type="external-worker" />`,
      `<serviceTask id="approveTask" />`,
    );
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    const warning = await screen.findByTestId("migrate-runs-at-once");
    expect(warning).toHaveTextContent("approveTask");
    expect(warning).toHaveTextContent("runs it at once");
    const submit = screen.getByTestId("migrate-instance-submit");
    expect(submit).toBeEnabled();
    expect(submit).toHaveAttribute("aria-describedby", warning.id);
  });

  it("warns when a same-id join is no longer a join", async () => {
    const join = `<parallelGateway id="approveTask" />`;
    models(join + flow("a", "approveTask") + flow("b", "approveTask"), join);
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-runs-at-once")).toHaveTextContent("approveTask");
  });

  it("offers join counterparts and keeps a same-id join without warning", async () => {
    const join = (id: string) =>
      `<parallelGateway id="${id}" />${flow(`${id}-a`, id)}${flow(`${id}-b`, id)}`;
    models(join("approveTask"), join("approveTask") + join("other"));
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    const select = await screen.findByTestId("migrate-mapping-approveTask");
    expect(select).toHaveValue("approveTask");
    expect(Array.from(select.querySelectorAll("option")).map((o) => o.value)).toEqual([
      "",
      "approveTask",
      "other",
    ]);
    expect(screen.queryByTestId("migrate-unmapped")).toBeNull();
    expect(screen.queryByTestId("migrate-runs-at-once")).toBeNull();
    expect(screen.getByTestId("migrate-instance-submit")).toBeEnabled();
  });

  it("keeps a same-id event sub-process start mapped", async () => {
    const esub = `<subProcess id="s" triggeredByEvent="true"><startEvent id="approveTask" /></subProcess>`;
    models(esub, esub);
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-mapping-approveTask")).toHaveValue("approveTask");
    expect(screen.queryByTestId("migrate-unmapped")).toBeNull();
  });

  it("explains when there is no other version", async () => {
    spies.listProcessDefinitions.mockResolvedValue(page([def(1)]));
    render(<MigrateInstanceModal instance={INSTANCE} onClose={vi.fn()} onMigrated={vi.fn()} />);
    expect(await screen.findByTestId("migrate-no-versions")).toBeInTheDocument();
    expect(screen.getByTestId("migrate-instance-submit")).toBeDisabled();
  });
});
