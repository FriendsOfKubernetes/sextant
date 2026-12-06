// ConfigMap (every key with its value) and Secret (keys only: the backend sends no values; "Show" reads one). "Edit"
// on the Data block turns it into a form of keys and values (`DataEditor`), not offered on an immutable object.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ClusterId } from "../../../api";
import { Button } from "../../../components";
import { status } from "../../../resources";
import { Block, Fields, KINDS, link, muted, nsOf, pre, table, type FieldRow } from "../ui";
import { DataEditor } from "./dataEditor";
import type { DataKind } from "./dataEdit";
import type { KindViewProps } from "./index";
import { useSecretReveal } from "./secretReveal";

const { get, record, str } = status;

const CONFIG_MAP: DataKind = "configMap";
const SECRET: DataKind = "secret";

export function ConfigMapDetails({ obj, clusterId, objectRef }: KindViewProps) {
  const { t } = useTranslation();
  const data = table(
    "configMap.data",
    [t("details:columns.key"), t("details:columns.value")],
    Object.entries(record(get(obj, "data"))).map(([key, value]) => [key, pre(String(value))]),
  );
  const binary = table(
    "configMap.binaryData",
    [t("details:columns.key"), t("details:columns.size")],
    Object.entries(record(get(obj, "binaryData"))).map(([key, value]) => [
      key,
      t("details:configMap.bytes", { count: Math.floor((String(value).replace(/=+$/, "").length * 3) / 4) }),
    ]),
  );
  return (
    <>
      <DataBlock kind={CONFIG_MAP} obj={obj} clusterId={clusterId} objectRef={objectRef} view={data} />
      {binary && <Block id="details:configMap.binaryData" title={t("details:configMap.binaryData")}>{binary}</Block>}
    </>
  );
}

export function SecretDetails({ obj, clusterId, objectRef }: KindViewProps) {
  const { t } = useTranslation();
  const annotations = record(obj.metadata?.annotations);
  const namespace = obj.metadata?.namespace ?? "";
  const name = obj.metadata?.name ?? "";
  const rows: FieldRow[] = [
    ["type", str(get(obj, "type"))],
    ["serviceAccount", link(KINDS.serviceAccount, str(annotations["kubernetes.io/service-account.name"]), nsOf(obj))],
  ];
  // The backend sends the keys with empty values; each value is read on its own when asked for.
  const data = table(
    "secret.data",
    [t("details:columns.key"), t("details:columns.value")],
    Object.keys(record(get(obj, "data"))).map((field) => [
      <span key="key" className="dt-secret-key">
        {field}
      </span>,
      <SecretValue key={field} clusterId={clusterId} namespace={namespace} name={name} field={field} />,
    ]),
  );
  return (
    <>
      <Fields rows={rows} />
      <DataBlock kind={SECRET} obj={obj} clusterId={clusterId} objectRef={objectRef} view={data} />
    </>
  );
}

/**
 * The "Data" block: `view` (the keys as shown), or the form while editing. "Edit" is offered unless the object is
 * immutable; without keys the block still shows, so keys can be added.
 */
function DataBlock({ kind, obj, clusterId, objectRef, view }: KindViewProps & { kind: DataKind; view: ReactNode }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const immutable = get(obj, "immutable") === true;
  const title = t(kind === "secret" ? "details:secret.data" : "details:configMap.data");
  const id = kind === "secret" ? "details:secret.data" : "details:configMap.data";
  if (!view && immutable) return null;
  const actions =
    editing || immutable ? undefined : (
      <Button size="compact" icon="edit" onClick={() => setEditing(true)}>
        {t("details:dataEdit.edit")}
      </Button>
    );
  let body: ReactNode;
  if (editing) {
    body = <DataEditor kind={kind} obj={obj} clusterId={clusterId} objectRef={objectRef} onClose={() => setEditing(false)} />;
  } else {
    body = (
      <>
        {view ?? muted(t("details:dataEdit.empty"))}
        {immutable && <p className="dt-data-edit__note">{t("details:dataEdit.immutable")}</p>}
      </>
    );
  }
  return (
    <Block id={id} title={title} actions={actions}>
      {body}
    </Block>
  );
}

interface SecretValueProps {
  clusterId: ClusterId;
  namespace: string;
  name: string;
  field: string;
}

/** Hidden until "Show" (`useSecretReveal`): one value of this Secret. */
function SecretValue({ clusterId, namespace, name, field }: SecretValueProps) {
  const { t } = useTranslation();
  const { state, toggle } = useSecretReveal(clusterId, namespace, name, field);

  let content;
  if (state.phase === "hidden") content = muted(t("details:secret.hidden"));
  else if (state.phase === "loading") content = muted(t("details:secret.loading"));
  else if (state.phase === "shown") content = pre(state.value);
  else content = muted(t("details:secret.unreadable", { message: state.error.message }));
  const open = state.phase !== "hidden";
  const label = t(open ? "details:secret.hideKey" : "details:secret.showKey", { key: field });
  return (
    <span className="dt-secret-value">
      {content}
      <Button iconOnly icon={open ? "eyeOff" : "eye"} label={label} aria-pressed={open} onClick={toggle} />
    </span>
  );
}
