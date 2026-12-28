// The "Data" block of a ConfigMap or Secret in edit mode (`dataEdit.ts` is its model): each key with its value in a
// text field, "Add key", remove/undo per key, and Save after a confirmation naming the keys that change. A Secret's
// value is read only on "Change value" of its key; a binary value cannot be read as text and stays as stored.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, toApiError, type ApiError, type ClusterId, type KubeObject, type ObjectRef } from "../../../api";
import { Button, ConfirmDialog, ErrorState } from "../../../components";
import { formatList } from "../../../i18n";
import { muted } from "../ui";
import { CopyValueButton } from "./dataFields";
import {
  binaryKeys,
  changesOf,
  dataPatch,
  hasChanges,
  initialEntries,
  keyProblems,
  type DataEntry,
  type DataKind,
} from "./dataEdit";

type ReadState = "loading" | ApiError;

function resourceVersionOf(obj: KubeObject): string | undefined {
  const version = obj.metadata?.resourceVersion;
  return typeof version === "string" ? version : undefined;
}

export function DataEditor({
  kind,
  obj,
  clusterId,
  objectRef,
  onClose,
}: {
  kind: DataKind;
  obj: KubeObject;
  clusterId: ClusterId;
  objectRef: ObjectRef;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // What the form was opened on: the patch carries this resourceVersion.
  const [opened] = useState(() => ({ entries: initialEntries(kind, obj), resourceVersion: resourceVersionOf(obj) }));
  const [entries, setEntries] = useState<DataEntry[]>(opened.entries);
  const [reads, setReads] = useState<ReadonlyMap<number, ReadState>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const nextId = useRef(opened.entries.length);
  const reading = useRef(new Set<number>());

  const problems = keyProblems(entries, kind === "configMap" ? binaryKeys(obj) : []);
  const changes = changesOf(entries);
  const changedSince = resourceVersionOf(obj) !== opened.resourceVersion;
  const canSave = hasChanges(changes) && problems.size === 0 && !saving;

  const update = (id: number, change: Partial<DataEntry>) =>
    setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...change } : e)));
  const setRead = (id: number, state: ReadState | null) =>
    setReads((map) => {
      const next = new Map(map);
      if (state === null) next.delete(id);
      else next.set(id, state);
      return next;
    });

  const readValue = (entry: DataEntry) => {
    if (entry.original === undefined || reading.current.has(entry.id)) return;
    reading.current.add(entry.id);
    setRead(entry.id, "loading");
    api.resources.secretValue(clusterId, objectRef.namespace ?? "", objectRef.name, entry.original).then(
      (value) => {
        reading.current.delete(entry.id);
        setRead(entry.id, null);
        update(entry.id, { stored: value, value });
      },
      (err: unknown) => {
        reading.current.delete(entry.id);
        setRead(entry.id, toApiError(err));
      },
    );
  };

  const addKey = () => {
    const id = nextId.current++;
    setEntries((list) => [...list, { id, key: "", value: "", removed: false }]);
  };

  const save = () => {
    setConfirming(false);
    setSaving(true);
    setError(null);
    api.resources.patch(clusterId, objectRef, dataPatch(kind, entries, opened.resourceVersion), "merge").then(
      () => {
        setSaving(false);
        onClose();
      },
      (err: unknown) => {
        setSaving(false);
        setError(err);
      },
    );
  };

  const errorTitle = error && toApiError(error).code === "conflict" ? t("details:dataEdit.conflict") : undefined;
  const summary = [
    changes.added.length > 0 ? t("details:dataEdit.added", { keys: formatList(changes.added) }) : null,
    changes.changed.length > 0 ? t("details:dataEdit.changed", { keys: formatList(changes.changed) }) : null,
    changes.removed.length > 0 ? t("details:dataEdit.removed", { keys: formatList(changes.removed) }) : null,
  ].filter((line): line is string => line !== null);
  const objectName = `${objectRef.namespace ? `${objectRef.namespace}/` : ""}${objectRef.name}`;

  return (
    <div className="dt-data-edit" role="group" aria-label={t("details:dataEdit.label")}>
      {changedSince && <p className="dt-data-edit__note">{t("details:dataEdit.changedSince")}</p>}
      {entries.length === 0 && muted(t("details:dataEdit.empty"))}
      <ul className="dt-data-edit__list">
        {entries.map((entry) => (
          <EntryRow
            key={entry.id}
            entry={entry}
            read={reads.get(entry.id)}
            problem={problems.get(entry.id)}
            disabled={saving}
            onKey={(key) => update(entry.id, { key })}
            onValue={(value) => update(entry.id, { value })}
            onRead={() => readValue(entry)}
            onRemove={() =>
              entry.original === undefined
                ? setEntries((list) => list.filter((e) => e.id !== entry.id))
                : update(entry.id, { removed: true })
            }
            onRestore={() => update(entry.id, { removed: false })}
          />
        ))}
      </ul>
      {error !== null && <ErrorState className="dt-data-edit__error" error={error} title={errorTitle} />}
      <div className="dt-data-edit__actions">
        <Button icon="add" onClick={addKey} disabled={saving}>
          {t("details:dataEdit.addKey")}
        </Button>
        <span className="dt-data-edit__spacer" />
        <Button onClick={onClose} disabled={saving}>
          {t("common:actions.cancel")}
        </Button>
        <Button variant="primary" onClick={() => setConfirming(true)} disabled={!canSave}>
          {saving ? t("details:dataEdit.saving") : t("details:dataEdit.save")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        title={t(kind === "secret" ? "details:dataEdit.confirmSecret" : "details:dataEdit.confirmConfigMap", { name: objectName })}
        confirmLabel={t("details:dataEdit.save")}
        danger={changes.removed.length > 0}
        onConfirm={save}
        onCancel={() => setConfirming(false)}
      >
        <ul className="dt-data-edit__summary">
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </ConfirmDialog>
    </div>
  );
}

function EntryRow({
  entry,
  read,
  problem,
  disabled,
  onKey,
  onValue,
  onRead,
  onRemove,
  onRestore,
}: {
  entry: DataEntry;
  read: ReadState | undefined;
  problem: string | undefined;
  disabled: boolean;
  onKey: (key: string) => void;
  onValue: (value: string) => void;
  onRead: () => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const isNew = entry.original === undefined;
  const name = entry.original ?? entry.key;
  const problemId = `dt-data-edit-problem-${entry.id}`;

  if (entry.removed) {
    return (
      <li className="dt-data-edit__row dt-data-edit__row--removed">
        <div className="dt-data__head">
          <span className="dt-data-edit__key">{name}</span>
          <span className="dt-data__tools">
            <Button iconOnly icon="reset" size="compact" label={t("details:dataEdit.restore", { key: name })} onClick={onRestore} disabled={disabled} />
          </span>
        </div>
        <span className="dt-data-edit__value">{muted(t("details:dataEdit.willRemove"))}</span>
      </li>
    );
  }

  let value;
  if (entry.value !== undefined) {
    const lines = entry.value.split("\n").length;
    value = (
      <textarea
        className="dt-data-edit__text"
        aria-label={t("details:dataEdit.valueOf", { key: name || t("details:dataEdit.newKey") })}
        rows={Math.min(16, Math.max(2, lines + 1))}
        spellCheck={false}
        value={entry.value}
        disabled={disabled}
        onChange={(e) => onValue(e.target.value)}
      />
    );
  } else if (read === "loading") value = muted(t("details:secret.loading"));
  else if (read) value = muted(t("details:dataEdit.unreadable", { message: read.message }));
  else
    value = (
      <span className="dt-data-edit__hidden">
        {muted(t("details:secret.hidden"))}
        <Button size="compact" icon="edit" onClick={onRead} disabled={disabled}>
          {t("details:dataEdit.changeValue")}
        </Button>
      </span>
    );

  const text = entry.value;
  return (
    <li className="dt-data-edit__row">
      <div className="dt-data__head">
        {isNew ? (
          <span className="dt-data-edit__key">
            <input
              type="text"
              className="dt-data-edit__key-input"
              aria-label={t("details:dataEdit.keyName")}
              aria-invalid={problem !== undefined}
              aria-describedby={problem ? problemId : undefined}
              placeholder={t("details:dataEdit.keyPlaceholder")}
              spellCheck={false}
              value={entry.key}
              disabled={disabled}
              onChange={(e) => onKey(e.target.value)}
            />
            {problem && (
              <span id={problemId} className="dt-data-edit__problem">
                {t(`details:dataEdit.keyProblem.${problem}`)}
              </span>
            )}
          </span>
        ) : (
          <span className="dt-data-edit__key">{name}</span>
        )}
        <span className="dt-data__tools">
          {text !== undefined && <CopyValueButton name={name || t("details:dataEdit.newKey")} value={text} />}
          <Button
            iconOnly
            icon="delete"
            size="compact"
            label={t("details:dataEdit.remove", { key: name || t("details:dataEdit.newKey") })}
            onClick={onRemove}
            disabled={disabled}
          />
        </span>
      </div>
      <span className="dt-data-edit__value">{value}</span>
    </li>
  );
}
