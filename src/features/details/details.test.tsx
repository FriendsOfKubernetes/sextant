import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KubeObject, ObjectRef } from "../../api";
import { resetAppStore, useAppStore } from "../../app/store";
import { DetailsPanel } from "../../layout/details/DetailsPanel";
import { status } from "../../resources";
import { registerAction, resetActions } from "../actions/registry";
import { useToast } from "../copy-name/toast";
import deploymentJson from "./fixtures/deployment.json";
import nodeJson from "./fixtures/node.json";
import podJson from "./fixtures/pod.json";
import secretJson from "./fixtures/secret.json";
import serviceJson from "./fixtures/service.json";
import widgetJson from "./fixtures/widget.json";
import "./index";
// Every details panel of the app has the "Related" tab (resource map, #139): test against the real tab strip.
import "../resource-map";
import { axeViolations } from "../../test/axe";
import { copy, emitDelta, emitSnapshot, watchBackend, watchOf, type WatchBackend } from "./testing";

const pod = podJson as KubeObject;
const deployment = deploymentJson as KubeObject;
const service = serviceJson as KubeObject;
const node = nodeJson as KubeObject;
const secret = secretJson as KubeObject;
const widget = widgetJson as KubeObject;

const POD_REF: ObjectRef = {
  kind: { group: "", version: "v1", kind: "Pod" },
  namespace: "sextant-demo",
  name: "nginx-9f755754d-g85tv",
};

let wb: WatchBackend;

beforeEach(() => {
  resetAppStore();
  resetActions();
  wb = watchBackend();
});

afterEach(() => wb.backend.restore());

/** Opens the details of `obj` and delivers it through the panel's own watch. */
async function openDetails(obj: KubeObject, ref: ObjectRef): Promise<string> {
  useAppStore.getState().openDetails(ref);
  render(<DetailsPanel clusterId="c1" objectRef={ref} />);
  const id = await watchOf(wb, ref.kind.kind, (s) => s.fieldSelector === `metadata.name=${ref.name}`);
  emitSnapshot(wb, id, [obj]);
  return id;
}

function section(id: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-section='${id}']`);
  if (!el) throw new Error(`no section ${id}`);
  return el;
}

describe("details of a pod", () => {
  it("shows containers with image, ports, env, mounts, state and restarts, and the node", async () => {
    const obj = copy(pod);
    const containers = (obj.spec as { containers: Record<string, unknown>[] }).containers;
    containers[0]!.env = [
      { name: "GREETING", value: "hello" },
      { name: "DB_PASSWORD", valueFrom: { secretKeyRef: { name: "demo-secret", key: "password" } } },
    ];
    await openDetails(obj, POD_REF);

    const fields = section("fields");
    expect(within(fields).getByText("nginx:stable-alpine")).toBeInTheDocument();
    expect(within(fields).getByText("http: 80/TCP")).toBeInTheDocument();
    expect(within(fields).getByText("GREETING")).toBeInTheDocument();
    expect(within(fields).getByText("hello")).toBeInTheDocument();
    expect(within(fields).getByText("DB_PASSWORD")).toBeInTheDocument();
    // A reference to a secret key is shown as a reference, never as a value.
    expect(within(fields).getByRole("button", { name: "Open Secret demo-secret" }).closest("tr")).toHaveTextContent("DB_PASSWORD••••••Secretdemo-secret / password");
    expect(within(fields).getByText("/var/run/secrets/kubernetes.io/serviceaccount")).toBeInTheDocument();
    expect(within(fields).getAllByText("running").length).toBeGreaterThan(0);
    expect(within(fields).getByText("Restarts")).toBeInTheDocument();
    expect(within(fields).getByRole("button", { name: "Open Node sextant-test-control-plane" })).toBeInTheDocument();
    expect(within(fields).getByText("10.244.0.4")).toBeInTheDocument();
    expect(within(fields).getByText("Burstable")).toBeInTheDocument();
  });

  it("sorts the environment by name on a click of Name, one choice for every container, kept in the settings", async () => {
    const obj = copy(pod);
    const containers = (obj.spec as { containers: Record<string, unknown>[] }).containers;
    containers[0]!.env = [
      { name: "ZONE", value: "a" },
      { name: "API_URL", value: "b" },
      { name: "LOG_LEVEL", value: "c" },
    ];
    await openDetails(obj, POD_REF);
    const env = () => within(section("fields")).getByRole("heading", { name: "Environment" }).closest(".dt-block") as HTMLElement;
    const names = () => within(env()).getAllByRole("row").slice(1).map((row) => row.querySelector("td")?.textContent);
    const header = () => within(env()).getByRole("columnheader", { name: "Name" });
    expect(names()).toEqual(["ZONE", "API_URL", "LOG_LEVEL"]);
    expect(header()).toHaveAttribute("aria-sort", "none");

    fireEvent.click(within(env()).getByRole("button", { name: "Name" }));
    await waitFor(() => expect(names()).toEqual(["API_URL", "LOG_LEVEL", "ZONE"]));
    expect(header()).toHaveAttribute("aria-sort", "ascending");
    expect(wb.backend.settings.appearance.detailsSorts["container.env"]).toEqual({ column: "name", descending: false });

    fireEvent.click(within(env()).getByRole("button", { name: "Name" }));
    await waitFor(() => expect(names()).toEqual(["ZONE", "LOG_LEVEL", "API_URL"]));
    expect(header()).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(within(env()).getByRole("button", { name: "Name" }));
    await waitFor(() => expect(names()).toEqual(["ZONE", "API_URL", "LOG_LEVEL"]));
    expect(wb.backend.settings.appearance.detailsSorts["container.env"]).toBeUndefined();

    // The values sort too; another column starts ascending.
    fireEvent.click(within(env()).getByRole("button", { name: "Value" }));
    await waitFor(() => expect(within(env()).getByRole("columnheader", { name: "Value" })).toHaveAttribute("aria-sort", "ascending"));
    expect(names()).toEqual(["ZONE", "API_URL", "LOG_LEVEL"]);
    fireEvent.click(within(env()).getByRole("button", { name: "Value" }));
    await waitFor(() => expect(names()).toEqual(["LOG_LEVEL", "API_URL", "ZONE"]));
  });

  it("sorts the volumes by any of their columns", async () => {
    const obj = copy(pod);
    (obj.spec as { volumes: unknown[] }).volumes = [
      { name: "data", persistentVolumeClaim: { claimName: "web-data" } },
      { name: "config", configMap: { name: "web-config" } },
      { name: "tls", secret: { secretName: "a-tls" } },
    ];
    await openDetails(obj, POD_REF);
    const volumes = () => within(section("fields")).getByRole("heading", { name: "Volumes" }).closest(".dt-block") as HTMLElement;
    const names = () => within(volumes()).getAllByRole("row").slice(1).map((row) => row.querySelector("td")?.textContent);
    expect(names()).toEqual(["data", "config", "tls"]);

    fireEvent.click(within(volumes()).getByRole("button", { name: "Name" }));
    await waitFor(() => expect(names()).toEqual(["config", "data", "tls"]));
    fireEvent.click(within(volumes()).getByRole("button", { name: "Type" }));
    await waitFor(() => expect(names()).toEqual(["config", "data", "tls"]));
    fireEvent.click(within(volumes()).getByRole("button", { name: "Type" }));
    await waitFor(() => expect(names()).toEqual(["tls", "data", "config"]));
    expect(within(volumes()).getByRole("columnheader", { name: "Type" })).toHaveAttribute("aria-sort", "descending");
    fireEvent.click(within(volumes()).getByRole("button", { name: "Source" }));
    await waitFor(() => expect(names()).toEqual(["tls", "data", "config"]));
    expect(wb.backend.settings.appearance.detailsSorts["pod.volumes"]).toEqual({ column: "source", descending: false });
    // The links still open their objects.
    fireEvent.click(within(volumes()).getByRole("button", { name: "Open PersistentVolumeClaim web-data" }));
    expect(useAppStore.getState().details?.name).toBe("web-data");
  });

  it("links a variable to its Secret or ConfigMap and shows a Secret key's value only on Show", async () => {
    wb.backend.on("secret_value", () => "not-a-real-password");
    const obj = copy(pod);
    const containers = (obj.spec as { containers: Record<string, unknown>[] }).containers;
    containers[0]!.env = [
      { name: "DB_PASSWORD", valueFrom: { secretKeyRef: { name: "demo-secret", key: "password" } } },
      { name: "MODE", valueFrom: { configMapKeyRef: { name: "demo-config", key: "mode" } } },
    ];
    await openDetails(obj, POD_REF);
    const fields = within(section("fields"));
    const valueCalls = () => wb.backend.calls.filter((c) => c.cmd === "secret_value").map((c) => c.args);
    expect(fields.getByRole("button", { name: "Open Secret demo-secret" })).toBeInTheDocument();
    expect(document.querySelector(".details")!.textContent).not.toContain("not-a-real-password");
    expect(valueCalls()).toEqual([]);

    fireEvent.click(fields.getByRole("button", { name: "Show value of DB_PASSWORD" }));
    expect(await fields.findByText("not-a-real-password")).toBeInTheDocument();
    expect(valueCalls()).toEqual([{ clusterId: "c1", namespace: "sextant-demo", name: "demo-secret", key: "password" }]);
    fireEvent.click(fields.getByRole("button", { name: "Hide value of DB_PASSWORD" }));
    expect(document.querySelector(".details")!.textContent).not.toContain("not-a-real-password");

    fireEvent.click(fields.getByRole("button", { name: "Open Secret demo-secret" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "", version: "v1", kind: "Secret" },
      namespace: "sextant-demo",
      name: "demo-secret",
    });
  });

  it("links a ConfigMap key of the environment to the ConfigMap", async () => {
    const obj = copy(pod);
    const containers = (obj.spec as { containers: Record<string, unknown>[] }).containers;
    containers[0]!.env = [{ name: "MODE", valueFrom: { configMapKeyRef: { name: "demo-config", key: "mode" } } }];
    await openDetails(obj, POD_REF);
    fireEvent.click(within(section("fields")).getByRole("button", { name: "Open ConfigMap demo-config" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "", version: "v1", kind: "ConfigMap" },
      namespace: "sextant-demo",
      name: "demo-config",
    });
  });

  it("lists the variables of whole ConfigMaps and Secrets in the one Environment table, with type and source", async () => {
    const objects: Record<string, unknown> = {
      "ConfigMap/shared": { data: { LEVEL: "info", MODE: "prod" }, binaryData: { logo: "AAEC" } },
      "Secret/creds": { data: { TOKEN: "", LEVEL: "" } },
      "ConfigMap/demo-config": { data: { mode: "test" } },
    };
    const read: string[] = [];
    wb.backend.on("resource_get", (args) => {
      const ref = args.ref as ObjectRef;
      const id = `${ref.kind.kind}/${ref.name}`;
      read.push(id);
      if (!objects[id]) throw { code: "notFound", message: `${id} not found` };
      return objects[id];
    });
    wb.backend.on("secret_value", () => "not-a-real-token");
    const obj = copy(pod);
    const container = (obj.spec as { containers: Record<string, unknown>[] }).containers[0]!;
    container.env = [
      { name: "GREETING", value: "hello" },
      { name: "MODE", valueFrom: { configMapKeyRef: { name: "demo-config", key: "mode" } } },
      { name: "GONE", valueFrom: { configMapKeyRef: { name: "demo-config", key: "nope" } } },
      { name: "NODE", valueFrom: { fieldRef: { fieldPath: "spec.nodeName" } } },
    ];
    container.envFrom = [
      { configMapRef: { name: "shared" } },
      { prefix: "DB_", secretRef: { name: "creds" } },
      { configMapRef: { name: "absent" } },
    ];
    await openDetails(obj, POD_REF);
    const env = within(section("fields")).getByRole("heading", { name: "Environment" }).closest(".dt-block") as HTMLElement;
    const rows = () => within(env).getAllByRole("row").slice(1).map((row) => [...row.querySelectorAll("td")].map((c) => c.textContent));
    await waitFor(() =>
      expect(rows()).toEqual([
        ["GREETING", "hello", "—", "—"],
        ["MODE", "test", "ConfigMap", "demo-config / mode"],
        ["GONE", "no key nope", "ConfigMap", "demo-config / nope"],
        ["NODE", "field spec.nodeName", "—", "—"],
        ["LEVEL", "info", "ConfigMap", "shared"],
        ["MODE overridden", "prod", "ConfigMap", "shared"],
        ["DB_TOKEN", "••••••", "Secret", "creds / TOKEN"],
        ["DB_LEVEL", "••••••", "Secret", "creds / LEVEL"],
        ["—", "not found", "ConfigMap", "absent"],
      ]),
    );
    expect(within(section("fields")).queryByRole("heading", { name: "Environment from" })).toBeNull();
    expect(within(env).getByText(/Values from ConfigMaps and Secrets are the current ones/)).toBeInTheDocument();
    // Each object is read once, and no Secret value before "Show".
    expect(read.sort()).toEqual(["ConfigMap/absent", "ConfigMap/demo-config", "ConfigMap/shared", "Secret/creds"]);
    expect(wb.backend.calls.some((c) => c.cmd === "secret_value")).toBe(false);

    fireEvent.click(within(env).getByRole("button", { name: "Show value of DB_TOKEN" }));
    expect(await within(env).findByText("not-a-real-token")).toBeInTheDocument();
    expect(wb.backend.calls.find((c) => c.cmd === "secret_value")?.args).toEqual({ clusterId: "c1", namespace: "sextant-demo", name: "creds", key: "TOKEN" });
    fireEvent.click(within(env).getByRole("button", { name: "Type" }));
    await waitFor(() => expect(rows().map((r) => r[2])).toEqual(["—", "—", "ConfigMap", "ConfigMap", "ConfigMap", "ConfigMap", "ConfigMap", "Secret", "Secret"]));
    fireEvent.click(within(env).getAllByRole("button", { name: "Open ConfigMap shared" })[0]!);
    expect(useAppStore.getState().details).toMatchObject({ kind: { kind: "ConfigMap" }, name: "shared" });
  });

  it("shows each probe's check and timing, defaults muted, and the time failing checks take", async () => {
    const obj = copy(pod);
    const container = (obj.spec as { containers: Record<string, unknown>[] }).containers[0]!;
    container.livenessProbe = {
      httpGet: { path: "/healthz", port: "http", httpHeaders: [{ name: "X-Probe", value: "secret-value" }] },
      periodSeconds: 5,
      failureThreshold: 4,
      terminationGracePeriodSeconds: 7,
    };
    container.readinessProbe = { tcpSocket: { port: 80 } };
    container.startupProbe = { exec: { command: ["sh", "-c", "test -f /tmp/ready"] }, failureThreshold: 30 };
    await openDetails(obj, POD_REF);

    const probes = within(section("fields")).getByRole("heading", { name: "Probes" }).closest(".dt-block") as HTMLElement;
    const rows = within(probes).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual(["Liveness", "Readiness", "Startup"]);

    const [liveness, readiness, startup] = rows.map((row) => within(row));
    expect(liveness!.getByText("HTTP GET")).toBeInTheDocument();
    expect(liveness!.getByText(":http/healthz")).toBeInTheDocument();
    // A header is named, never its value.
    expect(liveness!.getByText("+1 header")).toHaveAttribute("title", "X-Probe");
    expect(probes.textContent).not.toContain("secret-value");
    // Set values are plain; omitted ones are the Kubernetes defaults, muted and said so.
    expect(liveness!.getByText("period").parentElement).not.toHaveClass("dt-muted");
    expect(liveness!.getByText("period").parentElement).toHaveTextContent("period 5s");
    const timeout = liveness!.getByText("timeout").parentElement!;
    expect(timeout).toHaveClass("dt-muted");
    expect(timeout).toHaveAttribute("title", "Kubernetes default");
    expect(timeout).toHaveTextContent("timeout 1s Kubernetes default");
    expect(liveness!.getByText("grace period").parentElement).toHaveTextContent("grace period 7s");
    expect(liveness!.getByText("The container is restarted after about 20 seconds of failed checks")).toBeInTheDocument();

    expect(readiness!.getByText("TCP")).toBeInTheDocument();
    expect(readiness!.getByText(":80")).toBeInTheDocument();
    expect(readiness!.getByText("The Pod is marked not ready after about 30 seconds of failed checks")).toBeInTheDocument();

    expect(startup!.getByText("exec")).toBeInTheDocument();
    expect(startup!.getByText("sh -c 'test -f /tmp/ready'")).toBeInTheDocument();
    expect(startup!.getByText("The container has about 300 seconds to start before it is restarted")).toBeInTheDocument();

    expect(await axeViolations(section("fields"))).toEqual([]);
  });

  it("says a container has no probes", async () => {
    await openDetails(pod, POD_REF);
    const probes = within(section("fields")).getByRole("heading", { name: "Probes" }).closest(".dt-block") as HTMLElement;
    expect(within(probes).getByText("No probes")).toBeInTheDocument();
  });

  it("follows the object live and says so when it is deleted", async () => {
    const id = await openDetails(pod, POD_REF);
    expect(within(section("fields")).getByText("nginx:stable-alpine")).toBeInTheDocument();

    const updated = copy(pod);
    (updated.spec as { containers: { image: string }[] }).containers[0]!.image = "nginx:1.27";
    emitDelta(wb, id, [updated]);
    expect(within(section("fields")).getByText("nginx:1.27")).toBeInTheDocument();

    emitDelta(wb, id, [], [pod.metadata!.uid!]);
    expect(screen.getByText("This Pod has been deleted.")).toBeInTheDocument();
    expect(document.querySelector("[data-section='fields']")?.textContent ?? "").not.toContain("nginx:1.27");
  });
});

describe("containers of a pod in tabs", () => {
  const OTHER_REF: ObjectRef = { ...POD_REF, name: "other-pod" };

  function containerStatus(name: string, state: Record<string, unknown>, restartCount = 0) {
    return {
      name,
      ready: Object.keys(state)[0] === "running",
      restartCount,
      state,
    };
  }

  /** The nginx pod with a `web` and a `proxy` container and a `setup` init container. */
  function crowded(name = POD_REF.name): KubeObject {
    const obj = copy(pod);
    obj.metadata!.name = name;
    obj.spec = {
      ...(obj.spec as object),
      initContainers: [{ name: "setup", image: "busybox:1.36", command: ["sh", "-c", "true"] }],
      containers: [
        {
          name: "web",
          image: "nginx:stable-alpine",
          ports: [{ containerPort: 80 }],
        },
        { name: "proxy", image: "envoy:v1.30" },
      ],
    };
    obj.status = {
      ...(obj.status as object),
      initContainerStatuses: [
        containerStatus("setup", {
          terminated: { reason: "Completed", exitCode: 0 },
        }),
      ],
      containerStatuses: [
        containerStatus("web", { running: { startedAt: "2026-10-11T18:26:13Z" } }, 2),
        containerStatus("proxy", { waiting: { reason: "CrashLoopBackOff" } }, 5),
      ],
    };
    return obj;
  }

  // The details panel has tabs of its own ("Overview", "Related"): container queries stay inside the containers' tabs.
  const containerList = () => screen.getByRole("tablist", { name: "Containers" });
  const containers = () => within(containerList().parentElement!);
  const tabNames = () => within(containerList()).getAllByRole("tab").map((tab) => tab.textContent);
  const shownContainers = () =>
    [...document.querySelectorAll<HTMLElement>("[data-container]")].map((el) => el.getAttribute("data-container"));

  it("shows the main container first, init containers last and marked, with state and restarts, one at a time", async () => {
    await openDetails(crowded(), POD_REF);
    expect(screen.getByRole("tablist", { name: "Containers" })).toBeInTheDocument();
    expect(tabNames()).toEqual(["web running 2 restarts", "proxy waiting 5 restarts", "setup init terminated"]);
    expect(screen.getByRole("tab", { name: /^web/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /^proxy/ })).toHaveAttribute("title", "waiting: CrashLoopBackOff");
    expect(shownContainers()).toEqual(["web"]);
    expect(within(containers().getByRole("tabpanel")).getByText("nginx:stable-alpine")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /^setup/ }));
    expect(shownContainers()).toEqual(["setup"]);
    expect(within(containers().getByRole("tabpanel")).getByText("busybox:1.36")).toBeInTheDocument();
    expect(screen.queryByText("nginx:stable-alpine")).toBeNull();
  });

  it("puts the container kubectl.kubernetes.io/default-container names first, in the tabs and the Containers column alike", async () => {
    const obj = crowded();
    obj.metadata!.annotations = { "kubectl.kubernetes.io/default-container": "proxy" };
    // The kubelet lists statuses by name, not as the spec does.
    (obj.status as { containerStatuses: unknown[] }).containerStatuses.reverse();
    await openDetails(obj, POD_REF);
    expect(tabNames()).toEqual(["proxy waiting 5 restarts", "web running 2 restarts", "setup init terminated"]);
    expect(shownContainers()).toEqual(["proxy"]);
    expect(status.containerStates(obj).map((c) => c.name)).toEqual(["proxy", "web", "setup"]);
    delete obj.metadata!.annotations;
    expect(status.containerStates(obj).map((c) => c.name)).toEqual(["web", "proxy", "setup"]);
  });

  it("shows probes for containers and sidecars, not for plain init containers", async () => {
    const obj = crowded();
    const spec = obj.spec as { initContainers: Record<string, unknown>[] };
    spec.initContainers.push({
      name: "mesh",
      image: "envoy:v1.30",
      restartPolicy: "Always",
      readinessProbe: { httpGet: { port: 15021, path: "/healthz/ready" } },
    });
    await openDetails(obj, POD_REF);
    const panel = () => within(containers().getByRole("tabpanel"));

    fireEvent.click(screen.getByRole("tab", { name: /^setup/ }));
    expect(shownContainers()).toEqual(["setup"]);
    expect(panel().queryByRole("heading", { name: "Probes" })).toBeNull();
    expect(panel().queryByText("No probes")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^mesh/ }));
    expect(panel().getByRole("heading", { name: "Probes" })).toBeInTheDocument();
    expect(panel().getByText(":15021/healthz/ready")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /^proxy/ }));
    expect(panel().getByText("No probes")).toBeInTheDocument();
  });

  it("is operated from the keyboard: arrows, Home and End move the selection", async () => {
    await openDetails(crowded(), POD_REF);
    const selected = () => containers().getByRole("tab", { selected: true }).textContent;
    screen.getByRole("tab", { name: /^web/ }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(selected()).toMatch(/^proxy/);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^proxy/ }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(selected()).toMatch(/^setup/);
    expect(shownContainers()).toEqual(["setup"]);
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(selected()).toMatch(/^web/);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(selected()).toMatch(/^setup/);
  });

  it("keeps the selected container when the same pod is updated", async () => {
    const id = await openDetails(crowded(), POD_REF);
    fireEvent.click(screen.getByRole("tab", { name: /^proxy/ }));
    const updated = crowded();
    (updated.status as { containerStatuses: { restartCount: number }[] }).containerStatuses[1]!.restartCount = 6;
    emitDelta(wb, id, [updated]);
    expect(tabNames()[1]).toBe("proxy waiting 6 restarts");
    expect(containers().getByRole("tab", { selected: true }).textContent).toMatch(/^proxy/);
    expect(shownContainers()).toEqual(["proxy"]);
  });

  it("falls back to the first container when the selected one is gone", async () => {
    const id = await openDetails(crowded(), POD_REF);
    fireEvent.click(screen.getByRole("tab", { name: /^proxy/ }));
    const updated = crowded();
    (updated.spec as { containers: unknown[] }).containers.pop();
    (updated.status as { containerStatuses: unknown[] }).containerStatuses.pop();
    emitDelta(wb, id, [updated]);
    expect(tabNames()).toHaveLength(2);
    expect(containers().getByRole("tab", { selected: true }).textContent).toMatch(/^web/);
    expect(shownContainers()).toEqual(["web"]);
  });

  it("starts at the first container again for another pod", async () => {
    const view = render(<DetailsPanel clusterId="c1" objectRef={POD_REF} />);
    emitSnapshot(wb, await watchOf(wb, "Pod", (s) => s.fieldSelector === `metadata.name=${POD_REF.name}`), [crowded()]);
    fireEvent.click(await screen.findByRole("tab", { name: /^proxy/ }));
    expect(shownContainers()).toEqual(["proxy"]);

    view.rerender(<DetailsPanel clusterId="c1" objectRef={OTHER_REF} />);
    emitSnapshot(wb, await watchOf(wb, "Pod", (s) => s.fieldSelector === `metadata.name=${OTHER_REF.name}`), [
      crowded(OTHER_REF.name),
    ]);
    await waitFor(() => expect(containers().getByRole("tab", { selected: true }).textContent).toMatch(/^web/));
    expect(shownContainers()).toEqual(["web"]);
  });

  it("shows a pod with a single container as before, without tabs", async () => {
    await openDetails(pod, POD_REF);
    expect(screen.queryByRole("tablist", { name: "Containers" })).toBeNull();
    // Only the panel's own tabs.
    expect(within(screen.getByRole("tablist", { name: "Details views" })).getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Overview",
      "Related",
    ]);
    expect(shownContainers()).toEqual(["nginx"]);
    expect(screen.getByRole("heading", { name: "Containers" })).toBeInTheDocument();
  });

  it("puts the containers of a pod template in tabs too, without states", async () => {
    const obj = copy(deployment);
    const spec = (obj.spec as { template: { spec: Record<string, unknown> } }).template.spec;
    spec.initContainers = [{ name: "migrate", image: "app:1" }];
    (spec.containers as unknown[]).push({
      name: "metrics",
      image: "exporter:2",
    });
    await openDetails(obj, {
      kind: { group: "apps", version: "v1", kind: "Deployment" },
      namespace: "sextant-demo",
      name: "nginx",
    });
    expect(screen.getByRole("tablist", { name: "Containers" })).toBeInTheDocument();
    expect(tabNames()).toEqual(["nginx", "metrics", "migrate init"]);
    expect(shownContainers()).toEqual(["nginx"]);
    fireEvent.click(screen.getByRole("tab", { name: "metrics" }));
    expect(within(containers().getByRole("tabpanel")).getByText("exporter:2")).toBeInTheDocument();
  });
});

describe("links between objects", () => {
  it("opens the ReplicaSet owning a pod and the node it runs on", async () => {
    await openDetails(pod, POD_REF);
    fireEvent.click(screen.getByRole("button", { name: "Open ReplicaSet nginx-9f755754d" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "apps", version: "v1", kind: "ReplicaSet" },
      namespace: "sextant-demo",
      name: "nginx-9f755754d",
    });
    fireEvent.click(screen.getByRole("button", { name: "Open Node sextant-test-control-plane" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "", version: "v1", kind: "Node" },
      namespace: null,
      name: "sextant-test-control-plane",
    });
  });
});

describe("links between objects: storage", () => {
  it("opens the PersistentVolume bound to a claim", async () => {
    const pvc: KubeObject = {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: "data", namespace: "sextant-demo", uid: "pvc-uid", creationTimestamp: "2026-10-11T17:16:38Z" },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "1Gi" } },
        storageClassName: "standard",
        volumeName: "pvc-0a1b2c",
        volumeMode: "Filesystem",
      },
      status: { phase: "Bound", accessModes: ["ReadWriteOnce"], capacity: { storage: "1Gi" } },
    };
    await openDetails(pvc, { kind: { group: "", version: "v1", kind: "PersistentVolumeClaim" }, namespace: "sextant-demo", name: "data" });
    fireEvent.click(within(section("fields")).getByRole("button", { name: "Open PersistentVolume pvc-0a1b2c" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "", version: "v1", kind: "PersistentVolume" },
      namespace: null,
      name: "pvc-0a1b2c",
    });
  });
});

describe("details of other kinds", () => {
  it("shows replicas, selector, strategy and conditions of a deployment", async () => {
    await openDetails(deployment, { kind: { group: "apps", version: "v1", kind: "Deployment" }, namespace: "sextant-demo", name: "nginx" });
    const fields = section("fields");
    expect(within(fields).getByText("2 desired, 2 updated, 2 total, 2 ready, 2 available")).toBeInTheDocument();
    expect(within(fields).getByText("app=nginx")).toBeInTheDocument();
    expect(within(fields).getByText("RollingUpdate (max surge 25%, max unavailable 25%)")).toBeInTheDocument();
    expect(within(fields).getByText("nginx:stable-alpine")).toBeInTheDocument();
    const conditions = section("conditions");
    expect(within(conditions).getByText("Available")).toBeInTheDocument();
    expect(within(conditions).getByText("MinimumReplicasAvailable")).toBeInTheDocument();
  });

  it("keeps condition words whole: short columns on one line, the message wraps at word boundaries, a wide table scrolls", async () => {
    const gateway = {
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "Gateway",
      metadata: { name: "public-gw", namespace: "sextant-demo", uid: "g1", creationTimestamp: "2026-10-01T00:00:00Z" },
      spec: { gatewayClassName: "eg", listeners: [] },
      status: {
        conditions: [
          {
            type: "Programmed",
            status: "False",
            reason: "ListenersNotValid",
            message: "Listener https references secret sextant-demo/www.example.com-tls which does not exist.",
            lastTransitionTime: "2026-10-01T00:00:00Z",
          },
        ],
      },
    };
    await openDetails(gateway, {
      kind: { group: "gateway.networking.k8s.io", version: "v1", kind: "Gateway" },
      namespace: "sextant-demo",
      name: "public-gw",
    });
    const conditions = section("conditions");
    const table = within(conditions).getByRole("table");
    expect(table.parentElement).toHaveClass("dt-table-wrap");
    expect(table).toHaveClass("dt-table--words");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.classList.contains("dt-col--nowrap"))).toEqual([true, true, true, false, true]);
    const cells = within(table).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("Programmed");
    expect(cells[0]).toHaveClass("dt-col--nowrap");
    expect(cells[2]).toHaveTextContent("ListenersNotValid");
    expect(cells[2]).toHaveClass("dt-col--nowrap");
    // The message keeps its text and gets break opportunities after "/" and "." only.
    expect(cells[3]).toHaveTextContent("Listener https references secret sextant-demo/www.example.com-tls which does not exist.");
    expect(cells[3]).not.toHaveClass("dt-col--nowrap");
    expect(cells[3]!.querySelectorAll("wbr").length).toBeGreaterThan(0);
  });

  it("cuts credentials, signed queries and fragments out of the URIs in condition messages (#259)", async () => {
    const gateway = {
      apiVersion: "gateway.networking.k8s.io/v1",
      kind: "Gateway",
      metadata: { name: "public-gw", namespace: "sextant-demo", uid: "g2", creationTimestamp: "2026-10-01T00:00:00Z" },
      spec: { gatewayClassName: "eg", listeners: [] },
      status: {
        conditions: [
          {
            type: "Ready",
            status: "False",
            reason: "FetchFailed",
            message: "pull from https://reader:s3cr3t@models.example.com/m.tar.gz failed: 403",
            lastTransitionTime: "2026-10-01T00:00:00Z",
          },
          {
            type: "Synced",
            status: "False",
            reason: "Denied",
            message: "GET https://acct.blob.core.windows.net/c/model.bin?sv=2024-01-01&sig=SAS%2Bsecret#part refused",
            lastTransitionTime: "2026-10-01T00:00:00Z",
          },
        ],
      },
    };
    await openDetails(gateway, {
      kind: { group: "gateway.networking.k8s.io", version: "v1", kind: "Gateway" },
      namespace: "sextant-demo",
      name: "public-gw",
    });
    const conditions = section("conditions");
    expect(conditions).toHaveTextContent("pull from https://models.example.com/m.tar.gz failed: 403");
    expect(conditions).toHaveTextContent("GET https://acct.blob.core.windows.net/c/model.bin refused");
    expect(conditions.textContent).not.toMatch(/reader|s3cr3t|sig=|SAS|#part/);
  });

  it("shows type, cluster IP, ports and selector of a service, with a link to its endpoints", async () => {
    await openDetails(service, { kind: { group: "", version: "v1", kind: "Service" }, namespace: "sextant-demo", name: "nginx" });
    const fields = section("fields");
    expect(within(fields).getByText("ClusterIP")).toBeInTheDocument();
    expect(within(fields).getByText("10.96.74.36")).toBeInTheDocument();
    const ports = within(fields).getByRole("table");
    expect(within(ports).getByText("80")).toBeInTheDocument();
    expect(within(ports).getByText("TCP")).toBeInTheDocument();
    expect(within(fields).getByText("app=nginx")).toBeInTheDocument();
    fireEvent.click(within(fields).getByRole("button", { name: "Open Endpoints nginx" }));
    expect(useAppStore.getState().details).toEqual({
      kind: { group: "", version: "v1", kind: "Endpoints" },
      namespace: "sextant-demo",
      name: "nginx",
    });
  });

  it("shows addresses, capacity, system info and taints of a node", async () => {
    const obj = copy(node);
    (obj.spec as Record<string, unknown>).taints = [{ key: "dedicated", value: "gpu", effect: "NoSchedule" }];
    await openDetails(obj, { kind: { group: "", version: "v1", kind: "Node" }, namespace: null, name: "sextant-test-control-plane" });
    const fields = section("fields");
    expect(within(fields).getByText("InternalIP: 172.25.0.2")).toBeInTheDocument();
    // Capacity and allocatable of the kind node are equal.
    expect(within(fields).getAllByText("28578828Ki")).toHaveLength(2);
    expect(within(fields).getAllByText("110")).toHaveLength(2);
    expect(within(fields).getByText("dedicated=gpu:NoSchedule")).toBeInTheDocument();
    const info = (obj.status as { nodeInfo: Record<string, string> }).nodeInfo;
    expect(within(fields).getByText(info.kubeletVersion!)).toBeInTheDocument();
    expect(within(fields).getByText(info.containerRuntimeVersion!)).toBeInTheDocument();
    expect(within(section("conditions")).getByText("KubeletReady")).toBeInTheDocument();
  });
});

describe("secrets", () => {
  const SECRET_REF: ObjectRef = { kind: { group: "", version: "v1", kind: "Secret" }, namespace: "sextant-demo", name: "demo-secret" };
  const VALUES: Record<string, string> = { password: "not-a-real-password", username: "demo" };

  beforeEach(() => {
    wb.backend.on("secret_value", (args) => VALUES[args.key as string]);
  });

  const valueCalls = () => wb.backend.calls.filter((c) => c.cmd === "secret_value").map((c) => c.args);

  it("hides every value until Show is pressed for that key, then asks the backend for that one value", async () => {
    await openDetails(secret, SECRET_REF);
    const panel = document.querySelector<HTMLElement>(".details")!;
    expect(panel.textContent).not.toContain("not-a-real-password");
    expect(valueCalls()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Show value of password" }));
    expect(await screen.findByText("not-a-real-password")).toBeInTheDocument();
    expect(valueCalls()).toEqual([{ clusterId: "c1", namespace: "sextant-demo", name: "demo-secret", key: "password" }]);
    // The other key stays hidden and is not fetched.
    expect(screen.queryByText("demo")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide value of password" }));
    expect(panel.textContent).not.toContain("not-a-real-password");
  });

  it("toggles with an eye button that has no text, a tooltip and aria-pressed", async () => {
    await openDetails(secret, SECRET_REF);
    const show = screen.getByRole("button", { name: "Show value of password" });
    expect(show).toHaveAttribute("title", "Show value of password");
    expect(show).toHaveAttribute("aria-pressed", "false");
    expect(show).toHaveTextContent("");
    expect(show.className).toContain("btn--icon");
    expect(show.querySelector("svg")).not.toBeNull();
    const eye = show.innerHTML;

    fireEvent.click(show);
    await screen.findByText("not-a-real-password");
    const hide = screen.getByRole("button", { name: "Hide value of password" });
    expect(hide).toHaveAttribute("title", "Hide value of password");
    expect(hide).toHaveAttribute("aria-pressed", "true");
    expect(hide.innerHTML).not.toBe(eye);
  });

  it("shows why a binary value cannot be shown", async () => {
    wb.backend.on("secret_value", () => {
      throw { code: "invalid", message: "binary value, 3 bytes" };
    });
    await openDetails(secret, SECRET_REF);
    fireEvent.click(screen.getByRole("button", { name: "Show value of password" }));
    expect(await screen.findByText(/binary value, 3 bytes/)).toBeInTheDocument();
  });

  it("is hidden again when the secret is opened again", async () => {
    await openDetails(secret, SECRET_REF);
    fireEvent.click(screen.getByRole("button", { name: "Show value of username" }));
    expect(await screen.findByText("demo")).toBeInTheDocument();
    cleanup();
    await openDetails(secret, SECRET_REF);
    expect(screen.queryByText("demo")).toBeNull();
    expect(screen.getByRole("button", { name: "Show value of username" })).toBeInTheDocument();
  });

  it("has the backend copy a whole value: the window neither reads nor shows it", async () => {
    wb.backend.on("secret_copy", (args) => {
      if (args.key === "username") throw { code: "invalid", message: "binary value, 3 bytes" };
    });
    await openDetails(secret, SECRET_REF);
    fireEvent.click(screen.getByRole("button", { name: "Copy the value of password" }));
    await waitFor(() => expect(useToast.getState().message?.text).toBe("Copied the value of password"));
    expect(wb.backend.calls.filter((c) => c.cmd.startsWith("secret_"))).toEqual([
      { cmd: "secret_copy", args: { clusterId: "c1", namespace: "sextant-demo", name: "demo-secret", key: "password" } },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Copy the value of username" }));
    await waitFor(() => expect(useToast.getState().message).toMatchObject({ text: "Could not copy username: binary value, 3 bytes", tone: "error" }));
  });

  it("does not list the hidden-values marker among the annotations", async () => {
    await openDetails(secret, SECRET_REF);
    expect(document.querySelector(".details")!.textContent).not.toContain("sextant.dev/values-hidden");
  });
});

describe("editing data", () => {
  const SECRET_REF: ObjectRef = { kind: { group: "", version: "v1", kind: "Secret" }, namespace: "sextant-demo", name: "demo-secret" };
  const CONFIG_MAP_REF: ObjectRef = { kind: { group: "", version: "v1", kind: "ConfigMap" }, namespace: "sextant-demo", name: "demo-config" };
  const configMap: KubeObject = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "demo-config", namespace: "sextant-demo", uid: "cm-uid", resourceVersion: "900" },
    data: { "app.conf": "port=8080\nmode=prod", LEVEL: "info" },
    binaryData: { logo: "AAEC" },
  };
  const patches = () => wb.backend.calls.filter((c) => c.cmd === "resource_patch").map((c) => c.args);
  const fields = () => within(section("fields"));

  beforeEach(() => {
    wb.backend.on("secret_value", (args) => ({ password: "not-a-real-password", username: "demo" })[args.key as string]);
    wb.backend.on("resource_patch", () => ({}));
  });

  it("changes a Secret through a form: a value is read only for the key changed, and only the changes are sent", async () => {
    await openDetails(secret, SECRET_REF);
    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    const form = screen.getByRole("group", { name: "Editing data" });
    // Nothing is read until a value is asked for.
    expect(wb.backend.calls.filter((c) => c.cmd === "secret_value")).toEqual([]);
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.click(within(form).getAllByRole("button", { name: "Change value" })[0]!);
    const password = await within(form).findByRole("textbox", { name: "Value of password" });
    expect(password).toHaveValue("not-a-real-password");
    expect(wb.backend.calls.filter((c) => c.cmd === "secret_value").map((c) => c.args.key)).toEqual(["password"]);
    fireEvent.change(password, { target: { value: "пароль-2" } });
    fireEvent.click(within(form).getByRole("button", { name: "Remove username" }));
    expect(within(form).getByText("Will be removed")).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: "Add key" }));
    fireEvent.change(within(form).getByRole("textbox", { name: "Key name" }), { target: { value: "token" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "Value of token" }), { target: { value: "abc" } });

    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog", { name: "Save the changes to Secret sextant-demo/demo-secret?" });
    expect(within(dialog).getByText("Added: token")).toBeInTheDocument();
    expect(within(dialog).getByText("Changed: password")).toBeInTheDocument();
    expect(within(dialog).getByText("Removed: username")).toBeInTheDocument();
    // The confirmation names keys, never values.
    expect(dialog.textContent).not.toContain("abc");
    expect(patches()).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toEqual({
      clusterId: "c1",
      ref: SECRET_REF,
      patchType: "merge",
      patch: {
        metadata: { resourceVersion: "574" },
        data: { password: btoa(String.fromCharCode(...new TextEncoder().encode("пароль-2"))), username: null, token: btoa("abc") },
      },
    });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Editing data" })).toBeNull());
  });

  it("edits a ConfigMap's values in place and refuses a key that is taken or malformed", async () => {
    await openDetails(configMap, CONFIG_MAP_REF);
    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    const form = screen.getByRole("group", { name: "Editing data" });
    const conf = within(form).getByRole("textbox", { name: "Value of app.conf" });
    expect(conf).toHaveValue("port=8080\nmode=prod");
    fireEvent.change(conf, { target: { value: "port=9090\nmode=prod" } });

    fireEvent.click(within(form).getByRole("button", { name: "Add key" }));
    const key = within(form).getByRole("textbox", { name: "Key name" });
    fireEvent.change(key, { target: { value: "LEVEL" } });
    expect(within(form).getByText("This key is already there.")).toBeInTheDocument();
    expect(key).toHaveAttribute("aria-invalid", "true");
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    // A binaryData key is taken too.
    fireEvent.change(key, { target: { value: "logo" } });
    expect(within(form).getByText("This key is already there.")).toBeInTheDocument();
    fireEvent.change(key, { target: { value: "bad key" } });
    expect(within(form).getByText("Only letters, digits, “-”, “_” and “.”.")).toBeInTheDocument();
    // A new key removed before saving is simply dropped.
    fireEvent.click(within(form).getByRole("button", { name: "Remove bad key" }));

    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Changed: app.conf")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]!.patch).toEqual({ metadata: { resourceVersion: "900" }, data: { "app.conf": "port=9090\nmode=prod" } });
  });

  it("shows each ConfigMap key as a field and copies its value exactly, also from the form", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void written.push(text) }, configurable: true });
    const obj = { ...configMap, data: { "app.conf": "  port=8080\nmode=prod\n\n", NONE: "" } } as KubeObject;
    await openDetails(obj, CONFIG_MAP_REF);
    expect(fields().getByRole("group", { name: "Value of app.conf" }).textContent).toBe("  port=8080\nmode=prod\n\n");
    expect(fields().getByText("empty")).toBeInTheDocument();
    fireEvent.click(fields().getByRole("button", { name: "Copy the value of app.conf" }));
    await waitFor(() => expect(written).toEqual(["  port=8080\nmode=prod\n\n"]));
    expect(await axeViolations(section("fields"))).toEqual([]);

    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Value of app.conf" }), { target: { value: "port=1" } });
    fireEvent.click(fields().getByRole("button", { name: "Copy the value of app.conf" }));
    await waitFor(() => expect(written.at(-1)).toBe("port=1"));
  });

  it("tells a conflict apart and keeps the form", async () => {
    wb.backend.on("resource_patch", () => {
      throw { code: "conflict", message: "the object has been modified" };
    });
    await openDetails(configMap, CONFIG_MAP_REF);
    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    const form = screen.getByRole("group", { name: "Editing data" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Value of LEVEL" }), { target: { value: "debug" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText(/This object was changed since you began editing/)).toBeInTheDocument();
    expect(within(form).getByRole("textbox", { name: "Value of LEVEL" })).toHaveValue("debug");
  });

  it("offers no Edit on an immutable object and says why", async () => {
    await openDetails({ ...configMap, immutable: true } as KubeObject, CONFIG_MAP_REF);
    expect(fields().queryByRole("button", { name: "Edit data" })).toBeNull();
    expect(fields().getByText("Immutable: its data cannot be changed.")).toBeInTheDocument();
  });

  it("lets keys be added to an object without data", async () => {
    const empty = { ...configMap, data: undefined, binaryData: undefined } as KubeObject;
    await openDetails(empty, CONFIG_MAP_REF);
    expect(fields().getByText("No keys.")).toBeInTheDocument();
    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    expect(screen.getByRole("group", { name: "Editing data" })).toBeInTheDocument();
  });

  it("has no axe violations while editing", async () => {
    await openDetails(configMap, CONFIG_MAP_REF);
    fireEvent.click(fields().getByRole("button", { name: "Edit data" }));
    fireEvent.click(screen.getByRole("button", { name: "Add key" }));
    expect(await axeViolations(section("fields"))).toEqual([]);
  });
});

describe("actions", () => {
  it("offers the registered actions of the kind in the ActionBar", async () => {
    let ran: string[] = [];
    registerAction("delete", {
      labelKey: "details:actions",
      icon: "delete",
      placement: "primary",
      appliesTo: () => true,
      run: (ctx) => {
        ran = ctx.refs.map((r) => r.name);
      },
    });
    await openDetails(pod, POD_REF);
    const bar = within(section("summary")).getByRole("toolbar");
    fireEvent.click(within(bar).getByRole("button", { name: "Actions" }));
    await waitFor(() => expect(ran).toEqual(["nginx-9f755754d-g85tv"]));
  });
});

describe("YAML", () => {
  function yamlText(): string {
    const editor = section("yaml").querySelector(".cm-content");
    if (!editor) throw new Error("no YAML editor");
    // CodeMirror renders one element per line.
    return [...editor.querySelectorAll(".cm-line")].map((l) => l.textContent).join("\n");
  }

  it("shows any kind, including a custom resource, as YAML without managedFields", async () => {
    const obj = copy(widget);
    obj.metadata!.managedFields = [{ manager: "kubectl", operation: "Apply", fieldsV1: { "f:spec": {} } }];
    await openDetails(obj, {
      kind: { group: "demo.sextant.dev", version: "v1", kind: "Widget" },
      namespace: "sextant-demo",
      name: "demo-widget",
    });
    fireEvent.click(within(section("yaml")).getByRole("button", { name: "YAML" }));
    const yaml = yamlText();
    expect(yaml).toMatch(/^apiVersion: demo\.sextant\.dev\/v1\nkind: Widget\nmetadata:\n/);
    expect(yaml).toContain("  name: demo-widget\n");
    expect(yaml).toContain("spec:\n  replicas: 3\n  size: large");
    expect(yaml).not.toContain("managedFields");
    expect(yaml).not.toContain("f:spec");
    // Read only: the editor does not accept input.
    expect(section("yaml").querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
  });

  it("does not reveal secret values", async () => {
    await openDetails(secret, { kind: { group: "", version: "v1", kind: "Secret" }, namespace: "sextant-demo", name: "demo-secret" });
    fireEvent.click(within(section("yaml")).getByRole("button", { name: "YAML" }));
    const yaml = yamlText();
    expect(yaml).toContain("data:\n  password: <hidden>\n  username: <hidden>");
    expect(yaml).not.toContain("bm90LWEtcmVhbC1wYXNzd29yZA==");
    expect(yaml).not.toContain("not-a-real-password");
  });
});
