// A container's "Environment": each variable with its value or where the value comes from, sortable by either column
// (`SortableTable`, the sort kept as `container.env`). A variable from a Secret key links to the Secret and shows its
// value on "Show" (`useSecretReveal`: one `secret_value` read, never before the click); one from a ConfigMap key links
// to the ConfigMap.
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ClusterId } from "../../../api";
import { Button } from "../../../components";
import { status } from "../../../resources";
import { SortableTable } from "../sortTable";
import { KINDS, link, muted, pre } from "../ui";
import { useSecretReveal } from "./secretReveal";

const { arr, get, str } = status;

/** The "Environment" table of a container's `env`; `null` without variables. */
export function EnvTable({
  env,
  clusterId,
  namespace,
}: {
  env: unknown;
  /** Without a cluster (or a namespace) a Secret's value cannot be read: no "Show". */
  clusterId?: ClusterId;
  namespace: string | null;
}) {
  const { t } = useTranslation();
  const rows = arr(env).map((e, index) => {
    const name = str(get(e, "name")) ?? "";
    return {
      key: index,
      cells: [name, <EnvValue key="value" env={e} variable={name} clusterId={clusterId} namespace={namespace} t={t} />],
      values: [name, envText(e, t)],
    };
  });
  const columns = [
    { id: "name", header: t("details:columns.name") },
    { id: "value", header: t("details:columns.value") },
  ];
  return <SortableTable tableId="container.env" columns={columns} rows={rows} />;
}

/** What the value column shows, as text: the value, or where it comes from. */
function envText(env: unknown, t: TFunction): string {
  const value = get(env, "value");
  if (typeof value === "string") return value;
  const from = get(env, "valueFrom");
  const ref = (field: string) => ({ name: str(get(from, field, "name")), key: str(get(from, field, "key")) });
  if (get(from, "secretKeyRef")) return t("details:env.secretKey", ref("secretKeyRef"));
  if (get(from, "configMapKeyRef")) return t("details:env.configMapKey", ref("configMapKeyRef"));
  if (get(from, "fieldRef")) return t("details:env.field", { path: str(get(from, "fieldRef", "fieldPath")) });
  if (get(from, "resourceFieldRef"))
    return t("details:env.resource", { resource: str(get(from, "resourceFieldRef", "resource")) });
  return "";
}

function EnvValue({
  env,
  variable,
  clusterId,
  namespace,
  t,
}: {
  env: unknown;
  variable: string;
  clusterId?: ClusterId;
  namespace: string | null;
  t: TFunction;
}): ReactNode {
  const value = get(env, "value");
  if (typeof value === "string") return pre(value);
  const from = get(env, "valueFrom");
  const ref = (field: string) => ({
    name: str(get(from, field, "name")),
    key: str(get(from, field, "key")),
  });
  if (get(from, "secretKeyRef")) {
    const { name, key } = ref("secretKeyRef");
    const label = t("details:env.secretKey", { name, key });
    const target = link(KINDS.secret, name, namespace, label) ?? label;
    if (!clusterId || !namespace || !name || !key) return target;
    return (
      <SecretKeyValue
        target={target}
        clusterId={clusterId}
        namespace={namespace}
        name={name}
        secretKey={key}
        variable={variable}
      />
    );
  }
  if (get(from, "configMapKeyRef")) {
    const { name, key } = ref("configMapKeyRef");
    const label = t("details:env.configMapKey", { name, key });
    return link(KINDS.configMap, name, namespace, label) ?? label;
  }
  if (get(from, "fieldRef"))
    return t("details:env.field", {
      path: str(get(from, "fieldRef", "fieldPath")),
    });
  if (get(from, "resourceFieldRef"))
    return t("details:env.resource", {
      resource: str(get(from, "resourceFieldRef", "resource")),
    });
  return null;
}

/** "secret <name> / <key>" (a link to the Secret) with "Show": the value read only on the click. */
function SecretKeyValue({
  target,
  clusterId,
  namespace,
  name,
  secretKey,
  variable,
}: {
  target: ReactNode;
  clusterId: ClusterId;
  namespace: string;
  name: string;
  secretKey: string;
  variable: string;
}) {
  const { t } = useTranslation();
  const { state, toggle } = useSecretReveal(clusterId, namespace, name, secretKey);
  const open = state.phase !== "hidden";
  let content: ReactNode = null;
  if (state.phase === "loading") content = muted(t("details:secret.loading"));
  else if (state.phase === "shown") content = pre(state.value);
  else if (state.phase === "failed") content = muted(t("details:secret.unreadable", { message: state.error.message }));
  const label = t(open ? "details:secret.hideKey" : "details:secret.showKey", { key: variable });
  return (
    <div className="dt-env-secret">
      <span className="dt-env-secret__ref">
        {target}
        <Button
          iconOnly
          size="compact"
          icon={open ? "eyeOff" : "eye"}
          label={label}
          aria-pressed={open}
          onClick={toggle}
        />
      </span>
      {content}
    </div>
  );
}
