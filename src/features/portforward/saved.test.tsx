// Saved port forwards (#430): saving from the dialog, restoring on connect, the stopped ones in the list, and the
// question before a disconnect.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockBackend, type AppSettings, type ForwardInfo, type MockBackend, type SavedForward } from "../../api";
import { resetAppStore } from "../../app/store";
import { axeViolations } from "../../test/axe";
import { defaultClusterSettings } from "../clusters/clusterSettings";
import { resetClustersStore, useClustersStore } from "../clusters/clustersStore";
import { useLinksStore } from "../vcluster/links";
import { PortForwardHost, requestDisconnect } from "./disconnect";
import { ForwardDialog } from "./ForwardDialog";
import { PortForwardPage } from "./PortForwardPage";
import { MAX_SAVED_FORWARDS, saveForward } from "./saved";

const WEB = { type: "service", namespace: "apps", name: "web" } as const;
const saved = (over: Partial<SavedForward> = {}): SavedForward => ({ target: WEB, remotePort: 80, localPort: 8080, paused: false, ...over });
const forward = (over: Partial<ForwardInfo> = {}): ForwardInfo => ({
  id: "web", cluster: "c1", target: WEB, remotePort: 80, localPort: 8080, status: { state: "active" }, source: "user", ...over,
});

let backend: MockBackend;

function setup(list: SavedForward[], live: ForwardInfo[] = []) {
  const clusters = { c1: { ...defaultClusterSettings(), color: "#123456", savedForwards: list } } as AppSettings["clusters"];
  backend = mockBackend(
    {
      portforward_list: () => live,
      portforward_stop: () => undefined,
      portforward_start: (args) => forward({ id: "new", localPort: (args.localPort as number | null) ?? 41000 }),
      portforward_restore: (args) => forward({ id: `r-${String(args.localPort)}`, localPort: args.localPort as number }),
      cluster_disconnect: () => undefined,
    },
    { settings: { clusters } },
  );
}
const stored = () => backend.settings.clusters.c1?.savedForwards ?? [];
const commands = (cmd: string) => backend.calls.filter((c) => c.cmd === cmd).map((c) => c.args);
const connect = (state: "connected" | "connecting" | "disconnected") =>
  act(() => useClustersStore.setState((s) => ({ states: { ...s.states, c1: { state } } })));

beforeEach(() => {
  resetAppStore();
  resetClustersStore();
  useLinksStore.setState({ links: null });
});
afterEach(() => {
  cleanup();
  backend.restore();
  vi.restoreAllMocks();
});

describe("the dialog", () => {
  const dialog = () => render(<ForwardDialog clusterId="c1" target={WEB} ports={[80]} close={() => undefined} />);

  it("saves the forward with the local port it got, keeping the cluster's other settings", async () => {
    setup([]);
    dialog();
    expect(screen.getByRole("checkbox", { name: "Restore when this cluster connects" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Start forwarding" }));
    await waitFor(() => expect(stored()).toEqual([saved({ localPort: 41000 })]));
    expect(backend.settings.clusters.c1?.color).toBe("#123456");
    expect(await screen.findByText("It will be restored when this cluster connects.")).toBeInTheDocument();
  });

  it("does not save it when unticked", async () => {
    setup([]);
    dialog();
    fireEvent.click(screen.getByRole("checkbox", { name: "Restore when this cluster connects" }));
    fireEvent.click(screen.getByRole("button", { name: "Start forwarding" }));
    await waitFor(() => expect(commands("portforward_start")).toHaveLength(1));
    await screen.findByText(/Forwarding localhost:41000/);
    expect(stored()).toEqual([]);
    expect(commands("settings_update")).toEqual([]);
  });

  it("says so when the running forward could not be saved", async () => {
    setup([]);
    backend.on("settings_update", () => { throw { code: "other", message: "read-only file" }; });
    dialog();
    fireEvent.click(screen.getByRole("button", { name: "Start forwarding" }));
    expect(await screen.findByText("The forward runs, but it could not be saved.")).toBeInTheDocument();
    expect(screen.queryByText("It will be restored when this cluster connects.")).toBeNull();
  });

  it("offers nothing to save in a virtual cluster, whose entry ends with its forward", () => {
    setup([]);
    useLinksStore.setState({ links: [{ clusterId: "c1", hostClusterId: "h", namespace: "n", name: "v" } as never] });
    dialog();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("on connect", () => {
  it("restores the saved forwards that were not stopped, once per connection", async () => {
    setup([saved(), saved({ localPort: 8081, paused: true }), saved({ target: { type: "pod", namespace: "db", name: "pg-0" }, remotePort: 5432, localPort: 5432 })]);
    backend.on("portforward_restore", (args) => {
      if (args.localPort === 8080) throw { code: "notFound", message: "not connected" };
      return forward();
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<PortForwardHost />);
    connect("connecting");
    expect(commands("portforward_restore")).toEqual([]);
    connect("connected");
    // One that fails does not keep the next from starting.
    await waitFor(() => expect(commands("portforward_restore").map((a) => a.localPort)).toEqual([8080, 5432]));
    expect(commands("portforward_restore")[1]).toEqual({ clusterId: "c1", target: { type: "pod", namespace: "db", name: "pg-0" }, remotePort: 5432, localPort: 5432 });
    connect("connected");
    connect("disconnected");
    await act(async () => undefined);
    expect(commands("portforward_restore")).toHaveLength(2);
    connect("connected");
    await waitFor(() => expect(commands("portforward_restore")).toHaveLength(4));
  });

  it("stops restoring when the cluster is left meanwhile", async () => {
    setup([saved(), saved({ localPort: 8081 })]);
    let answer!: (info: ForwardInfo) => void;
    backend.on("portforward_restore", () => new Promise<ForwardInfo>((done) => { answer = done; }));
    render(<PortForwardHost />);
    connect("connected");
    await waitFor(() => expect(commands("portforward_restore")).toHaveLength(1));
    connect("disconnected");
    await act(async () => answer(forward()));
    expect(commands("portforward_restore")).toHaveLength(1);
  });
});

describe("the list", () => {
  const row = (text: string) => screen.getByText(text).closest("tr") as HTMLElement;
  const restore = (port: number) => screen.getByRole("checkbox", { name: `Restore web on port ${port} when this cluster connects` });

  it("keeps a saved forward the user stops, not restored, and starts or removes it", async () => {
    setup([saved()], [forward()]);
    render(<PortForwardPage clusterId="c1" />);
    await waitFor(() => expect(restore(8080)).toBeChecked());
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stored()).toEqual([saved({ paused: true })]));
    expect(await within(row("Service web")).findByText("Stopped")).toBeInTheDocument();
    expect(restore(8080)).not.toBeChecked();
    expect(await axeViolations(document)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(commands("portforward_start")).toEqual([{ clusterId: "c1", target: WEB, remotePort: 80, localPort: 8080 }]));
    await waitFor(() => expect(stored()).toEqual([saved()]));
    expect(screen.getAllByRole("row")).toHaveLength(2);

    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(stored()).toEqual([]));
    expect(await screen.findByText("No active port forwards.")).toBeInTheDocument();
  }, 30_000);

  it("ticks and unticks what is restored, for the user's own forwards only", async () => {
    setup([], [forward(), forward({ id: "agent", source: "agent", localPort: 8081 })]);
    render(<PortForwardPage clusterId="c1" />);
    await screen.findAllByText("Service web");
    expect(screen.queryByRole("checkbox", { name: /Restore web on port 8081/ })).toBeNull();
    fireEvent.click(restore(8080));
    await waitFor(() => expect(stored()).toEqual([saved()]));
    await waitFor(() => expect(restore(8080)).toBeChecked());
    fireEvent.click(restore(8080));
    await waitFor(() => expect(stored()).toEqual([]));
  });

  it("forgets a failed forward that is removed", async () => {
    setup([saved()], [forward({ status: { state: "error", code: "notFound", message: "gone" } })]);
    render(<PortForwardPage clusterId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(stored()).toEqual([]));
  });

  it("keeps its place when a taken port is replaced by another", async () => {
    setup([saved({ paused: true }), saved({ localPort: 9000, paused: true })]);
    backend.on("portforward_start", (args) => {
      if (args.localPort === 8080) throw { code: "portInUse", message: "local port 8080 is already in use" };
      return forward({ id: "new", localPort: args.localPort as number });
    });
    render(<PortForwardPage clusterId="c1" />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Start" }))[0]!);
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Local port"), { target: { value: "8088" } });
    fireEvent.click(dialog.getByRole("button", { name: "Start forwarding" }));
    await waitFor(() => expect(stored()).toEqual([saved({ localPort: 8088 }), saved({ localPort: 9000, paused: true })]));
  });

  it("keeps at most the backend's number of saved forwards, the newest ones", async () => {
    setup(Array.from({ length: MAX_SAVED_FORWARDS }, (_, i) => saved({ localPort: 10000 + i })));
    await saveForward("c1", saved());
    expect(stored()).toHaveLength(MAX_SAVED_FORWARDS);
    expect(stored().at(-1)).toEqual(saved());
    expect(stored()[0]?.localPort).toBe(10001);
  });
});

describe("disconnecting", () => {
  it("asks first and names the forwards lost and the ones restored", async () => {
    setup([saved()], [forward(), forward({ id: "other", localPort: 9090 }), forward({ id: "elsewhere", cluster: "c2", localPort: 7070 })]);
    render(<PortForwardHost />);
    await act(() => requestDisconnect("c1"));
    const dialog = await screen.findByRole("dialog", { name: "Disconnect from c1?" });
    const lists = within(dialog).getAllByRole("list");
    expect(lists[0]).toHaveTextContent("localhost:9090 → 80");
    expect(lists[1]).toHaveTextContent("localhost:8080 → 80");
    expect(dialog).not.toHaveTextContent("7070");
    expect(await axeViolations(document)).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(commands("cluster_disconnect")).toEqual([]);

    await act(() => requestDisconnect("c1"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(commands("cluster_disconnect")).toEqual([{ clusterId: "c1" }]));
    // Closed by the disconnect, not stopped by the user: still restored next time.
    expect(stored()).toEqual([saved()]);
  }, 30_000);

  it("does not ask without open forwards", async () => {
    setup([saved()]);
    render(<PortForwardHost />);
    await act(() => requestDisconnect("c1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(commands("cluster_disconnect")).toHaveLength(1);
  });
});
