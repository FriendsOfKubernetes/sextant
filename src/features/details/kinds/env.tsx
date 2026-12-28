// A container's "Environment" (#432): one table of every variable, from its `env` and from the whole ConfigMaps and
// Secrets of its `envFrom` — name, value, type (ConfigMap, Secret or none) and the object it comes from, a link —,
// sortable by any column (`SortableTable`, the sort kept as `container.env`). A ConfigMap's values are shown; a Secret's
// only on "Show" (`useSecretReveal`: one `secret_value` read, never before the click). A variable another one overrides
// is marked.
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ClusterId } from "../../../api";
import { Button } from "../../../components";
import { SortableTable } from "../sortTable";
import { KINDS, link, muted, pre } from "../ui";
import { variablesOf, type EnvValue, type EnvVariable, type SourceRef } from "./envModel";
import { useEnvSources } from "./envSources";
import { useSecretReveal } from "./secretReveal";

const NO_SOURCE = "—";

/** The "Environment" table of a container. */
export function EnvTable({
  container,
  clusterId,
  namespace,
}: {
  container: unknown;
  /** Without a cluster (or a namespace) ConfigMaps and Secrets cannot be read: their keys and values are not shown. */
  clusterId?: ClusterId;
  namespace: string | null;
}) {
  const { t } = useTranslation();
  const states = useEnvSources(container, clusterId, namespace);
  const variables = variablesOf(container, states);
  const rows = variables.map((v) => {
    const type = v.source ? KINDS[v.source.kind].kind : NO_SOURCE;
    return {
      key: v.id,
      cells: [
        <VariableName key="name" variable={v} />,
        <VariableValue key="value" variable={v} clusterId={clusterId} namespace={namespace} />,
        v.source ? type : muted(type),
        v.source ? <SourceName key="source" source={v.source} sourceKey={v.key} namespace={namespace} /> : muted(NO_SOURCE),
      ],
      values: [v.name ?? "", valueText(v.value, t), v.source ? type : "", v.source ? [v.source.name, v.key ?? ""].join("/") : ""],
    };
  });
  const columns = [
    { id: "name", header: t("details:columns.name") },
    { id: "value", header: t("details:columns.value") },
    { id: "type", header: t("details:columns.type") },
    { id: "source", header: t("details:columns.source") },
  ];
  const referenced = states !== null && variables.some((v) => v.source !== null);
  return (
    <div className="dt-env">
      <SortableTable tableId="container.env" columns={columns} rows={rows} />
      {referenced && <p className="dt-env__note">{t("details:env.currentValues")}</p>}
    </div>
  );
}

function VariableName({ variable }: { variable: EnvVariable }) {
  const { t } = useTranslation();
  if (variable.name === null) return muted(variable.prefix ? t("details:env.prefix", { prefix: variable.prefix }) : NO_SOURCE);
  if (!variable.overridden) return variable.name;
  return (
    <span className="dt-env__overridden" title={t("details:env.overriddenHint")}>
      <s>{variable.name}</s> <span className="dt-tag">{t("details:env.overridden")}</span>
    </span>
  );
}

/** The ConfigMap or Secret, a link; the key too when the variable is named otherwise. */
function SourceName({ source, sourceKey, namespace }: { source: SourceRef; sourceKey: string | null; namespace: string | null }) {
  const target = link(KINDS[source.kind], source.name, namespace);
  if (!sourceKey) return target;
  const key = `/ ${sourceKey}`;
  return (
    <>
      {target} <span className="dt-muted">{key}</span>
    </>
  );
}

/** What the value column shows, as text; a Secret's value is never part of it. */
function valueText(value: EnvValue, t: TFunction): string {
  switch (value.type) {
    case "text":
      return value.text;
    case "field":
      return t("details:env.field", { path: value.path });
    case "resource":
      return t("details:env.resource", { resource: value.resource });
    case "secret":
      return t("details:secret.hidden");
    case "loading":
      return t("details:secret.loading");
    case "missing":
      return t("details:env.missing");
    case "missingKey":
      return t("details:env.missingKey", { key: value.key });
    case "unreadable":
      return t("details:secret.unreadable", { message: value.message });
    case "noKeys":
      return t("details:dataEdit.empty");
    case "allKeys":
      return t("details:env.allKeys");
    case "none":
      return "";
  }
}

function VariableValue({
  variable,
  clusterId,
  namespace,
}: {
  variable: EnvVariable;
  clusterId?: ClusterId;
  namespace: string | null;
}): ReactNode {
  const { t } = useTranslation();
  const { value, source, name } = variable;
  if (value.type === "text") return pre(value.text);
  if (value.type === "secret" && clusterId && namespace && source?.name && value.key)
    return (
      <SecretKeyValue
        clusterId={clusterId}
        namespace={namespace}
        name={source.name}
        secretKey={value.key}
        variable={name ?? value.key}
      />
    );
  return muted(valueText(value, t));
}

/** A Secret key's value, hidden until "Show" reads it. */
function SecretKeyValue({
  clusterId,
  namespace,
  name,
  secretKey,
  variable,
}: {
  clusterId: ClusterId;
  namespace: string;
  name: string;
  secretKey: string;
  variable: string;
}) {
  const { t } = useTranslation();
  const { state, toggle } = useSecretReveal(clusterId, namespace, name, secretKey);
  const open = state.phase !== "hidden";
  let content: ReactNode;
  if (state.phase === "hidden") content = muted(t("details:secret.hidden"));
  else if (state.phase === "loading") content = muted(t("details:secret.loading"));
  else if (state.phase === "shown") content = pre(state.value);
  else content = muted(t("details:secret.unreadable", { message: state.error.message }));
  const label = t(open ? "details:secret.hideKey" : "details:secret.showKey", { key: variable });
  return (
    <div className="dt-env-secret">
      {content}
      <Button iconOnly size="compact" icon={open ? "eyeOff" : "eye"} label={label} aria-pressed={open} onClick={toggle} />
    </div>
  );
}
