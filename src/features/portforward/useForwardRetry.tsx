import { useState } from "react";
import { toApiError, type ApiError, type ClusterId, type ForwardInfo, type SavedForward } from "../../api";
import { ForwardDialog } from "./ForwardDialog";
import { restartForward, startForward } from "./hooks";
import { isRestored, saveForward, type ForwardPorts } from "./saved";

interface Failed {
  cluster: ClusterId;
  forward: ForwardPorts;
  /** The forward was a saved one: what is started from the dialog takes its place. */
  saved: boolean;
  error: ApiError;
}

/** A failed retry may already have stopped the old listener; keep its editable parameters outside that row. */
export function useForwardRetry() {
  const [failed, setFailed] = useState<Failed | null>(null);
  const retry = async (forward: ForwardInfo) => {
    const saved = isRestored(forward.cluster, forward);
    try { await restartForward(forward); }
    catch (err) { setFailed({ cluster: forward.cluster, forward, saved, error: toApiError(err) }); }
  };
  /** Starts a saved forward that is not running; it is restored on connect again. */
  const start = async (cluster: ClusterId, forward: SavedForward) => {
    try {
      await startForward(cluster, forward.target, forward.remotePort, forward.localPort);
      await saveForward(cluster, forward);
    } catch (err) { setFailed({ cluster, forward, saved: true, error: toApiError(err) }); }
  };
  return {
    retry,
    start,
    retryDialog: failed && <ForwardDialog clusterId={failed.cluster} target={failed.forward.target}
      ports={[failed.forward.remotePort]} initialLocalPort={failed.forward.localPort} initialError={failed.error}
      initialSave={failed.saved} replaces={failed.saved ? failed.forward : undefined}
      close={() => setFailed(null)} />,
  };
}
