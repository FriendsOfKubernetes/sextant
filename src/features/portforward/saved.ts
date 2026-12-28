// Saved port forwards (#430, ADR-0176): kept in `clusters[id].savedForwards`, started again on the same local ports when
// the cluster connects. One the user stopped stays saved as `paused` and is not started on connect.
import { api, getSettingsSnapshot, loadSettings, updateSettings, type AppSettings, type ClusterId, type ForwardInfo, type SavedForward } from "../../api";
import { useSettingsSelector } from "../../api/settings";
import { clusterSettingsOf } from "../clusters/clusterSettings";
import { useClustersStore } from "../clusters/clustersStore";
import { useLinksStore } from "../vcluster/links";
import { stopForward } from "./hooks";
import { sameTarget } from "./model";

/** Saved forwards kept per cluster (Rust `MAX_SAVED_FORWARDS`). */
export const MAX_SAVED_FORWARDS = 100;

const NONE: readonly SavedForward[] = [];

/** What names a forward: its target and both ports. */
export type ForwardPorts = Pick<SavedForward, "target" | "remotePort" | "localPort">;

export function sameForward(a: ForwardPorts, b: ForwardPorts): boolean {
  return sameTarget(a.target, b.target) && a.remotePort === b.remotePort && a.localPort === b.localPort;
}

export function savedIn(settings: AppSettings | null, cluster: ClusterId): readonly SavedForward[] {
  return settings?.clusters[cluster]?.savedForwards ?? NONE;
}

export function useSavedForwards(cluster: ClusterId): readonly SavedForward[] {
  return useSettingsSelector((s) => savedIn(s.settings, cluster));
}

/** The saved entry of a live forward: only the user's own forwards are saved. */
export function savedEntryOf(saved: readonly SavedForward[], forward: ForwardInfo): SavedForward | undefined {
  return forward.source === "user" ? saved.find((s) => sameForward(s, forward)) : undefined;
}

/** A virtual cluster's entry lives only as long as its forward, so there is nothing to save its forwards with. */
export function useCanSave(cluster: ClusterId): boolean {
  return useLinksStore((s) => !s.links?.some((l) => l.clusterId === cluster));
}

/** Saves what `next` makes of the cluster's list; nothing is written when it answers the list it was given. */
async function change(cluster: ClusterId, next: (saved: readonly SavedForward[]) => readonly SavedForward[]): Promise<void> {
  const now = savedIn(await loadSettings(), cluster);
  if (next(now) === now) return;
  await updateSettings((settings) => {
    const saved = next(savedIn(settings, cluster));
    const own = { ...clusterSettingsOf(settings, cluster), savedForwards: saved.length > 0 ? [...saved] : null };
    return { ...settings, clusters: { ...settings.clusters, [cluster]: own } };
  });
}

/** Saves a forward to be restored; `replaces` is the saved one it stands for now (the same forward on another port). */
export function saveForward(cluster: ClusterId, forward: ForwardPorts, replaces?: ForwardPorts): Promise<void> {
  const entry: SavedForward = { target: forward.target, remotePort: forward.remotePort, localPort: forward.localPort, paused: false };
  return change(cluster, (saved) => {
    const at = saved.findIndex((s) => sameForward(s, entry) || (replaces !== undefined && sameForward(s, replaces)));
    const rest = saved.filter((s) => !sameForward(s, entry) && !(replaces && sameForward(s, replaces)));
    if (at < 0) return [...rest.slice(-(MAX_SAVED_FORWARDS - 1)), entry];
    return [...rest.slice(0, at), entry, ...rest.slice(at)];
  });
}

export function forgetForward(cluster: ClusterId, forward: ForwardPorts): Promise<void> {
  return change(cluster, (saved) => (saved.some((s) => sameForward(s, forward)) ? saved.filter((s) => !sameForward(s, forward)) : saved));
}

/** The user stopped a saved forward: it stays in the list and is not started on connect. */
export function pauseForward(cluster: ClusterId, forward: ForwardPorts): Promise<void> {
  return change(cluster, (saved) =>
    saved.some((s) => sameForward(s, forward) && !s.paused)
      ? saved.map((s) => (sameForward(s, forward) ? { ...s, paused: true } : s))
      : saved,
  );
}

/**
 * The user's Stop: a saved forward stays in the list as stopped and is not started on connect. With `remove` (the button
 * of a failed forward) it is forgotten instead.
 */
export async function stopByUser(forward: ForwardInfo, { allowMissing = false, remove = false } = {}): Promise<void> {
  await stopForward(forward.id, allowMissing);
  if (forward.source === "user") await (remove ? forgetForward : pauseForward)(forward.cluster, forward);
}

/** Whether the settings say this forward comes back on the next connection. */
export function isRestored(cluster: ClusterId, forward: ForwardInfo): boolean {
  return savedEntryOf(savedIn(getSettingsSnapshot(), cluster), forward)?.paused === false;
}

/** Starts the cluster's saved forwards that are not paused; the ones already running are left alone by the backend. */
export async function restoreForwards(cluster: ClusterId): Promise<void> {
  const settings = await loadSettings();
  for (const forward of savedIn(settings, cluster)) {
    if (forward.paused) continue;
    // Disconnected meanwhile: nothing is started on a cluster the user left.
    if (useClustersStore.getState().states[cluster]?.state !== "connected") return;
    try {
      await api.portForward.restore(cluster, forward.target, forward.remotePort, forward.localPort);
    } catch (err) {
      console.error("cannot restore a port forward", err);
    }
  }
}

/** Restores saved forwards whenever a cluster becomes connected; returns the unsubscribe. */
export function followConnections(): () => void {
  return useClustersStore.subscribe((s, prev) => {
    if (s.states === prev.states) return;
    for (const [id, state] of Object.entries(s.states)) {
      if (state.state !== "connected" || prev.states[id]?.state === "connected") continue;
      void restoreForwards(id).catch(() => undefined);
    }
  });
}
