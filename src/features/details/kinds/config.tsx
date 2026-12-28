// ConfigMap (every key with its value) and Secret (keys only: the backend sends no values; "Show" reads one), each key a
// field with "Copy" (`dataFields.tsx`). "Edit" on the Data block turns it into a form of keys and values (`DataEditor`), not offered on an immutable object.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../../components";
import { status } from "../../../resources";
import { Block, Fields, KINDS, link, muted, nsOf, table, type FieldRow } from "../ui";
import { DataEditor } from "./dataEditor";
import type { DataKind } from "./dataEdit";
import { ConfigMapFields, SecretFields } from "./dataFields";
import type { KindViewProps } from "./index";

const { get, record, str } = status;

const CONFIG_MAP: DataKind = "configMap";
const SECRET: DataKind = "secret";

export function ConfigMapDetails({ obj, clusterId, objectRef }: KindViewProps) {
  const { t } = useTranslation();
  const entries = Object.entries(record(get(obj, "data"))).map(([key, value]) => [key, String(value)] as const);
  const data = entries.length > 0 ? <ConfigMapFields data={entries} /> : null;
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
  const annotations = record(obj.metadata?.annotations);
  const namespace = obj.metadata?.namespace ?? "";
  const name = obj.metadata?.name ?? "";
  const rows: FieldRow[] = [
    ["type", str(get(obj, "type"))],
    ["serviceAccount", link(KINDS.serviceAccount, str(annotations["kubernetes.io/service-account.name"]), nsOf(obj))],
  ];
  // The backend sends the keys with empty values; each value is read on its own when asked for.
  const keys = Object.keys(record(get(obj, "data")));
  const data = keys.length > 0 ? <SecretFields clusterId={clusterId} namespace={namespace} name={name} fields={keys} /> : null;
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
