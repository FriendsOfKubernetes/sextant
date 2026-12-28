// Disconnecting a cluster closes its port forwards (#430): with any open, a question lists them first, the ones restored
// on the next connection apart from the ones lost. The host component also restores saved forwards on connect.
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api, loadSettings, useSettings, type ClusterId, type ForwardInfo } from "../../api";
import { ConfirmDialog } from "../../components";
import { displayNameOf } from "../clusters/clusterSettings";
import { disconnectCluster, useClustersStore } from "../clusters/clustersStore";
import { targetName } from "./model";
import { followConnections, isRestored } from "./saved";
import "./portforward.css";

interface Question {
  cluster: ClusterId;
  forwards: ForwardInfo[];
}

const useQuestion = create<{ asked: Question | null }>()(() => ({ asked: null }));

/** Disconnects a cluster; with port forwards open the user is asked first and sees which ones close. */
export async function requestDisconnect(cluster: ClusterId): Promise<void> {
  const open = await api.portForward.list().catch((): ForwardInfo[] => []);
  const forwards = open.filter((f) => f.cluster === cluster);
  if (forwards.length === 0) return disconnectCluster(cluster);
  // Whether a forward comes back is read from the settings.
  await loadSettings().catch(() => undefined);
  useQuestion.setState({ asked: { cluster, forwards } });
}

function ForwardLines({ forwards, title }: { forwards: ForwardInfo[]; title: string }) {
  const { t } = useTranslation();
  if (forwards.length === 0) return null;
  return (
    <>
      <p>{title}</p>
      <ul className="pf-confirm-targets">
        {forwards.map((f) => (
          <li key={f.id}>
            {t(`portforward:target.${f.target.type}`, { name: targetName(f.target) })}
            <span className="pf-route">{t("portforward:ports", { local: f.localPort, remote: f.remotePort })}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PortForwardHost() {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const clusters = useClustersStore((s) => s.clusters);
  const asked = useQuestion((s) => s.asked);
  useEffect(() => followConnections(), []);
  if (!asked) return null;
  const close = () => useQuestion.setState({ asked: null });
  const cluster = clusters.find((c) => c.id === asked.cluster);
  const restored = asked.forwards.filter((f) => isRestored(asked.cluster, f));
  const lost = asked.forwards.filter((f) => !restored.includes(f));
  return (
    <ConfirmDialog
      open
      title={t("portforward:disconnect.title", { name: cluster ? displayNameOf(cluster, settings) : asked.cluster })}
      confirmLabel={t("portforward:disconnect.confirm")}
      danger={lost.length > 0}
      onCancel={close}
      onConfirm={() => {
        close();
        void disconnectCluster(asked.cluster);
      }}
    >
      <ForwardLines forwards={lost} title={t("portforward:disconnect.lost")} />
      <ForwardLines forwards={restored} title={t("portforward:disconnect.restored")} />
    </ConfirmDialog>
  );
}
