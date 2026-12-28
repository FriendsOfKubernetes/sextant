// The keys of a ConfigMap or Secret as fields (#431): the key and its buttons on one line, the value below across the
// whole width, a long one scrolling inside its field. "Copy" puts the whole value, exactly as stored, on the clipboard; a
// Secret's is copied by the backend (`secret_copy`) and not shown.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, toApiError, type ClusterId } from "../../../api";
import { Button } from "../../../components";
import { copyValue } from "../../copy-name/clipboard";
import { showToast } from "../../copy-name/toast";
import { muted } from "../ui";
import { useSecretReveal } from "./secretReveal";

interface SecretRef {
  clusterId: ClusterId;
  namespace: string;
  name: string;
}

/**
 * Copies the value of `name`: a `value` the window has, or one of a Secret (`secret`), written by the backend. Nothing may
 * be awaited before the window's own write: WebKit allows it only while the click is handled.
 */
export function CopyValueButton({ name, ...source }: { name: string } & ({ value: string } | { secret: SecretRef })) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    const copied = t("details:dataView.copied", { key: name });
    if ("value" in source) return copyValue(source.value, copied);
    const { clusterId, namespace, name: secret } = source.secret;
    setBusy(true);
    try {
      await api.resources.copySecretValue(clusterId, namespace, secret, name);
      showToast(copied);
    } catch (err) {
      showToast(t("details:dataView.notCopied", { key: name, message: toApiError(err).message }), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      iconOnly
      size="compact"
      icon="copy"
      label={t("details:dataView.copy", { key: name })}
      disabled={busy}
      onClick={() => void copy()}
    />
  );
}

function DataField({ name, tools, children }: { name: string; tools: ReactNode; children: ReactNode }) {
  return (
    <li className="dt-data__field">
      <div className="dt-data__head">
        <span className="dt-data__key">{name}</span>
        <span className="dt-data__tools">{tools}</span>
      </div>
      {children}
    </li>
  );
}

function ValueText({ name, value }: { name: string; value: string }) {
  const { t } = useTranslation();
  if (value === "") return <div className="dt-data__value">{muted(t("details:dataView.empty"))}</div>;
  return (
    // Focusable, so a long value scrolls from the keyboard.
    <pre className="dt-data__value" tabIndex={0} role="group" aria-label={t("details:dataEdit.valueOf", { key: name })}>
      {value}
    </pre>
  );
}

export function ConfigMapFields({ data }: { data: readonly (readonly [string, string])[] }) {
  return (
    <ul className="dt-data">
      {data.map(([key, value]) => (
        <DataField key={key} name={key} tools={<CopyValueButton name={key} value={value} />}>
          <ValueText name={key} value={value} />
        </DataField>
      ))}
    </ul>
  );
}

type SecretFieldProps = SecretRef & { field: string };

export function SecretFields({ fields, ...secret }: Omit<SecretFieldProps, "field"> & { fields: readonly string[] }) {
  return (
    <ul className="dt-data">
      {fields.map((field) => (
        <SecretField key={field} {...secret} field={field} />
      ))}
    </ul>
  );
}

/** Hidden until "Show" (`useSecretReveal`): one value of a Secret. */
function SecretField({ clusterId, namespace, name, field }: SecretFieldProps) {
  const { t } = useTranslation();
  const { state, toggle } = useSecretReveal(clusterId, namespace, name, field);
  const open = state.phase !== "hidden";
  const label = t(open ? "details:secret.hideKey" : "details:secret.showKey", { key: field });
  const note = (text: string) => <div className="dt-data__value">{muted(text)}</div>;
  let content: ReactNode;
  if (state.phase === "hidden") content = note(t("details:secret.hidden"));
  else if (state.phase === "loading") content = note(t("details:secret.loading"));
  else if (state.phase === "shown") content = <ValueText name={field} value={state.value} />;
  else content = note(t("details:secret.unreadable", { message: state.error.message }));
  return (
    <DataField
      name={field}
      tools={
        <>
          <Button iconOnly size="compact" icon={open ? "eyeOff" : "eye"} label={label} aria-pressed={open} onClick={toggle} />
          <CopyValueButton name={field} secret={{ clusterId, namespace, name }} />
        </>
      }
    >
      {content}
    </DataField>
  );
}
