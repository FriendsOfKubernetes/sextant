// Clusters from the kubeconfig, their connection states and the cluster the user is connecting to.
// The window-wide UI state (active cluster, per-cluster view) stays in src/app/store.
import { create } from "zustand";
import {
  api,
  events,
  loadSettings,
  toApiError,
  withBackendSettingsChange,
  type ApiError,
  type ClusterId,
  type ClusterInfo,
  type ConnectionState,
  type KubeconfigSource,
  type Unsubscribe,
} from "../../api";
import { useAppStore } from "../../app/store";
import { refreshClusterKinds } from "../../resources/useKinds";
import { tabOfSection } from "./settingsRegistry";
import { startViewPersistence } from "./viewPersistence";

export interface ClustersState {
  /** The first list was loaded (successfully or not). */
  loaded: boolean;
  loading: boolean;
  clusters: ClusterInfo[];
  /** Every kubeconfig source, the checked default paths first. */
  sources: KubeconfigSource[];
  /** Reading the kubeconfig failed and no cluster could be listed. */
  listError: ApiError | null;
  states: Record<ClusterId, ConnectionState>;
  /** The cluster the user picked that is not connected yet; the welcome area shows its progress or error. */
  pendingId: ClusterId | null;
  /** Cluster whose settings dialog is open. */
  settingsFor: ClusterId | null;
  /**
   * What the settings dialog opens at: "icon" ("Change icon…" — the icon field) or the id of a section (its tab is
   * selected and the section scrolled to and focused). Cleared when the user picks a tab.
   */
  settingsFocus: string | null;
  /** The tab of the settings dialog picked last; kept for the window's lifetime (not in settings.json). */
  settingsTab: string | null;
}

const initialState = (): ClustersState => ({
  loaded: false,
  loading: false,
  clusters: [],
  sources: [],
  listError: null,
  states: {},
  pendingId: null,
  settingsFor: null,
  settingsFocus: null,
  settingsTab: null,
});

export const useClustersStore = create<ClustersState>()(initialState);

const DISCONNECTED: ConnectionState = { state: "disconnected" };

export function stateOf(id: ClusterId): ConnectionState {
  return useClustersStore.getState().states[id] ?? DISCONNECTED;
}

function setClusterState(id: ClusterId, state: ConnectionState): void {
  const was = useClustersStore.getState().states[id]?.state;
  useClustersStore.setState((s) => ({ states: { ...s.states, [id]: state } }));
  // A new connection may serve other kinds (a CRD created since the last one): discovery is read again.
  if (state.state === "connected" && was !== "connected") refreshClusterKinds(id);
}

/** Re-reads the kubeconfig files ("Refresh"). */
export async function refreshClusters(): Promise<void> {
  useClustersStore.setState({ loading: true });
  const [list, sources] = await Promise.allSettled([api.clusters.list(), api.clusters.sources()]);
  useClustersStore.setState((s) => ({
    loaded: true,
    loading: false,
    clusters: list.status === "fulfilled" ? list.value : [],
    listError: list.status === "rejected" ? toApiError(list.reason) : null,
    sources: sources.status === "fulfilled" ? sources.value : s.sources,
  }));
}

let initialized: Promise<void> | null = null;
let teardown: Unsubscribe[] = [];

/**
 * Loads the clusters once, follows `cluster-state` events and reopens the last active cluster
 * (`settings.window.lastCluster`) unless `settings.connectLastCluster` is off. Safe to call from every component that
 * needs the list.
 */
export function initClusters(): Promise<void> {
  initialized ??= (async () => {
    teardown.push(startViewPersistence());
    const unlisten = events.onClusterState(({ clusterId, state }) => onStateEvent(clusterId, state));
    teardown.push(() => void unlisten.then((fn) => fn()));
    const unlistenFolders = events.onKubeconfigFoldersChanged((moved) => void onFoldersChanged(moved));
    teardown.push(() => void unlistenFolders.then((fn) => fn()));
    await refreshClusters();

    // The backend may already hold connections (e.g. the window was reloaded).
    const { clusters } = useClustersStore.getState();
    await Promise.all(
      clusters.map(async (c) => {
        try {
          const state = await api.clusters.state(c.id);
          if (!useClustersStore.getState().states[c.id]) setClusterState(c.id, state);
        } catch {
          // Unknown state = disconnected.
        }
      }),
    );

    const settings = await loadSettings().catch(() => null);
    const last = settings?.window.lastCluster;
    // Off (#426): nothing is connected at start; a cluster the backend already holds (a reload) is still opened.
    const connect = settings?.connectLastCluster !== false || (!!last && stateOf(last).state === "connected");
    if (last && connect && useAppStore.getState().activeClusterId === null && clusters.some((c) => c.id === last)) {
      selectCluster(last);
    }
  })();
  return initialized;
}

function onStateEvent(id: ClusterId, state: ConnectionState): void {
  setClusterState(id, state);
  if (state.state === "connected" && useClustersStore.getState().pendingId === id) void activate(id);
}

/** Opens a cluster: switches to it when connected, otherwise connects and shows the progress. */
export function selectCluster(id: ClusterId): void {
  const state = stateOf(id).state;
  if (state === "connected") {
    void activate(id);
    return;
  }
  useClustersStore.setState({ pendingId: id });
  useAppStore.getState().setActiveCluster(null);
  if (state !== "connecting") void connectCluster(id);
}

/** Connects (or reconnects) a cluster. */
export async function connectCluster(id: ClusterId): Promise<void> {
  setClusterState(id, { state: "connecting" });
  try {
    await api.clusters.connect(id);
    setClusterState(id, { state: "connected" });
    if (useClustersStore.getState().pendingId === id) await activate(id);
  } catch (err) {
    const error = toApiError(err);
    setClusterState(id, { state: "error", ...error.toCoreError() });
    // A failed reconnect of the open cluster shows the error instead of a broken view.
    if (useAppStore.getState().activeClusterId === id) {
      useClustersStore.setState({ pendingId: id });
      useAppStore.getState().setActiveCluster(null);
    }
  }
}

export async function disconnectCluster(id: ClusterId): Promise<void> {
  try {
    await api.clusters.disconnect(id);
  } finally {
    setClusterState(id, DISCONNECTED);
    if (useClustersStore.getState().pendingId === id) useClustersStore.setState({ pendingId: null });
    if (useAppStore.getState().activeClusterId === id) useAppStore.getState().setActiveCluster(null);
  }
}

/** Bumped by every choice of where the window goes; an activation that waited and is no longer the latest gives up. */
let choiceSeq = 0;

/**
 * A later choice of the user (the overview of several clusters, say) wins over a cluster still being activated:
 * that activation, waiting for the settings, then does nothing.
 */
export function supersedeActivation(): void {
  choiceSeq++;
}

/** Makes a connected cluster the active one, reopening its last section when it was not opened yet. */
async function activate(id: ClusterId): Promise<void> {
  const seq = ++choiceSeq;
  useClustersStore.setState({ pendingId: null });
  const app = useAppStore.getState();
  if (!app.clusterViews[id]?.view) {
    const settings = await loadSettings().catch(() => null);
    if (seq !== choiceSeq) return;
    const lastView = settings?.clusters[id]?.lastView;
    if (lastView && !useAppStore.getState().clusterViews[id]?.view) app.setView(id, lastView);
  }
  if (seq !== choiceSeq) return;
  useAppStore.getState().setActiveCluster(id);
}

export async function addKubeconfigFile(path: string): Promise<KubeconfigSource> {
  const source = await api.clusters.addFile(path);
  await refreshClusters();
  return source;
}

/** Adds a folder of kubeconfig files (ADR-0148). */
export async function addKubeconfigFolder(path: string): Promise<KubeconfigSource> {
  const source = await api.clusters.addFolder(path);
  await refreshClusters();
  return source;
}

/** Shows a folder's subfolders as workspaces, or not. */
export async function setFolderWorkspaces(sourceId: string, enabled: boolean): Promise<void> {
  await api.clusters.folderWorkspaces(sourceId, enabled);
  await refreshClusters();
}

/**
 * A kubeconfig folder's files changed: the clusters are read again; a cluster whose file moved to another subfolder
 * takes its settings along, applied between the window's own settings writes (ADR-0148).
 */
async function onFoldersChanged(moved: boolean): Promise<void> {
  if (moved) await withBackendSettingsChange(() => api.clusters.folderMovesApply()).catch(() => undefined);
  await refreshClusters();
}

export async function addPastedKubeconfig(text: string): Promise<KubeconfigSource> {
  const source = await api.clusters.addPasted(text);
  await refreshClusters();
  return source;
}

export async function removeKubeconfigSource(sourceId: string): Promise<void> {
  // A folder's clusters go with it.
  const gone = useClustersStore
    .getState()
    .clusters.filter((c) => c.sourceId === sourceId || c.folder?.sourceId === sourceId)
    .map((c) => c.id);
  // The backend forgets that Sextant may edit the source: the settings are read again, so a stale copy cannot bring
  // the permission back.
  await withBackendSettingsChange(() => api.clusters.removeSource(sourceId));
  for (const id of gone) {
    setClusterState(id, DISCONNECTED);
    if (useAppStore.getState().activeClusterId === id) useAppStore.getState().setActiveCluster(null);
    if (useClustersStore.getState().pendingId === id) useClustersStore.setState({ pendingId: null });
  }
  await refreshClusters();
}

/**
 * Opens (or with `null` closes) the settings of a cluster. `target` is "icon" (the icon field of "General") or the id
 * of a section (e.g. "metrics", "agentAccess"): its tab is selected and the section is shown. Without a target the tab
 * picked last opens.
 */
export function openClusterSettings(id: ClusterId | null, target: string | null = null): void {
  const focus = id ? target : null;
  const tab = focus === null ? null : tabOfSection(focus === "icon" ? "general" : focus);
  useClustersStore.setState(
    tab === null ? { settingsFor: id, settingsFocus: focus } : { settingsFor: id, settingsFocus: focus, settingsTab: tab },
  );
}

/** The user picked a tab of the settings dialog: remembered for the next opening. */
export function selectClusterSettingsTab(tab: string): void {
  useClustersStore.setState({ settingsTab: tab, settingsFocus: null });
}

/** Forgets everything (tests). */
export function resetClustersStore(): void {
  for (const fn of teardown) fn();
  teardown = [];
  initialized = null;
  useClustersStore.setState(initialState(), true);
}
