// What a container's environment is made of (#432): its `env` entries and every key of the ConfigMaps and Secrets of its
// `envFrom`, as one list of variables. Pure; the ConfigMaps' and Secrets' keys come from `envSources.ts`.
import { status } from "../../../resources";

const { arr, get, record, str } = status;

export type SourceKind = "configMap" | "secret";

export interface SourceRef {
  kind: SourceKind;
  name: string;
}

export const refKey = (ref: SourceRef): string => `${ref.kind}/${ref.name}`;

/** A ConfigMap or Secret as read: its keys (a Secret's with empty values), or why it could not be read. */
export type SourceState =
  | { phase: "loading" }
  | { phase: "ready"; data: Readonly<Record<string, string>> }
  | { phase: "failed"; missing: boolean; message: string };

export type EnvValue =
  /** Text known now: a literal, or a ConfigMap key's. */
  | { type: "text"; text: string }
  /** A Secret key, read only on "Show". */
  | { type: "secret"; key: string }
  | { type: "field"; path: string }
  | { type: "resource"; resource: string }
  | { type: "loading" }
  /** The ConfigMap has no such key. */
  | { type: "missingKey"; key: string }
  /** The ConfigMap or Secret does not exist, or could not be read. */
  | { type: "missing" }
  | { type: "unreadable"; message: string }
  /** A ConfigMap or Secret without keys. */
  | { type: "noKeys" }
  /** Every key of a ConfigMap or Secret that cannot be read from here (no cluster). */
  | { type: "allKeys" }
  | { type: "none" };

export interface EnvVariable {
  /** Stable inside the container: where the variable is declared. */
  id: string;
  /** `null` for a whole ConfigMap or Secret whose keys are not known (loading, missing, empty). */
  name: string | null;
  value: EnvValue;
  source: SourceRef | null;
  /** The key in the source, when the variable is named otherwise. */
  key: string | null;
  /** The prefix of an `envFrom` whose keys are not known. */
  prefix: string | null;
  /** Another variable of the same name wins: the container never sees this value. */
  overridden: boolean;
}

/** The ConfigMaps to read (values and keys) and the Secrets whose keys are needed (`envFrom`), each once. */
export function sourcesOf(container: unknown): SourceRef[] {
  const refs = new Map<string, SourceRef>();
  const add = (kind: SourceKind, name: string | undefined) => {
    if (name) refs.set(refKey({ kind, name }), { kind, name });
  };
  for (const e of arr(get(container, "env"))) add("configMap", str(get(e, "valueFrom", "configMapKeyRef", "name")));
  for (const e of arr(get(container, "envFrom"))) {
    add("configMap", str(get(e, "configMapRef", "name")));
    add("secret", str(get(e, "secretRef", "name")));
  }
  return [...refs.values()];
}

type Variable = Omit<EnvVariable, "overridden">;

function declared(entry: unknown, index: number, states: ReadonlyMap<string, SourceState> | null): Variable {
  const name = str(get(entry, "name")) ?? "";
  const from = get(entry, "valueFrom");
  const base = { id: `env-${index}`, name, source: null, key: null, prefix: null };
  const refOf = (field: string, kind: SourceKind) => {
    const key = str(get(from, field, "key")) ?? "";
    const source = { kind, name: str(get(from, field, "name")) ?? "" };
    return { ...base, source, key: key === name ? null : key, ref: key };
  };
  if (get(from, "secretKeyRef")) {
    const { ref, ...row } = refOf("secretKeyRef", "secret");
    return { ...row, value: { type: "secret", key: ref } };
  }
  if (get(from, "configMapKeyRef")) {
    const { ref, ...row } = refOf("configMapKeyRef", "configMap");
    return { ...row, value: configMapValue(ref, states?.get(refKey(row.source))) };
  }
  if (get(from, "fieldRef")) return { ...base, value: { type: "field", path: str(get(from, "fieldRef", "fieldPath")) ?? "" } };
  if (get(from, "resourceFieldRef"))
    return { ...base, value: { type: "resource", resource: str(get(from, "resourceFieldRef", "resource")) ?? "" } };
  const value = get(entry, "value");
  return { ...base, value: typeof value === "string" ? { type: "text", text: value } : { type: "none" } };
}

function configMapValue(key: string, state: SourceState | undefined): EnvValue {
  if (!state) return { type: "none" };
  if (state.phase !== "ready") return unknown(state);
  const text = own(state.data, key);
  return text === undefined ? { type: "missingKey", key } : { type: "text", text };
}

function own(data: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

function unknown(state: Exclude<SourceState, { phase: "ready" }>): EnvValue {
  if (state.phase === "loading") return { type: "loading" };
  return state.missing ? { type: "missing" } : { type: "unreadable", message: state.message };
}

function fromSource(entry: unknown, index: number, states: ReadonlyMap<string, SourceState> | null): Variable[] {
  const prefix = str(get(entry, "prefix")) ?? "";
  const configMap = str(get(entry, "configMapRef", "name"));
  const secret = str(get(entry, "secretRef", "name"));
  const source: SourceRef | null = configMap
    ? { kind: "configMap", name: configMap }
    : secret
      ? { kind: "secret", name: secret }
      : null;
  if (!source) return [];
  const whole = (value: EnvValue): Variable[] => [
    { id: `from-${index}`, name: null, value, source, key: null, prefix: prefix || null },
  ];
  const state = states?.get(refKey(source));
  if (!state) return whole({ type: "allKeys" });
  if (state.phase !== "ready") return whole(unknown(state));
  const entries = Object.entries(state.data);
  if (entries.length === 0) return whole({ type: "noKeys" });
  return entries.map(([key, text]) => ({
    id: `from-${index}-${key}`,
    name: prefix + key,
    value: source.kind === "secret" ? { type: "secret", key } : { type: "text", text },
    source,
    key: prefix ? key : null,
    prefix: null,
  }));
}

/**
 * Every variable of a container: its own `env` first, then the ones of `envFrom`, in the object's order. `states` is
 * `null` where ConfigMaps and Secrets cannot be read. As the kubelet builds it, a later `envFrom` wins over an earlier
 * one and `env` over both.
 */
export function variablesOf(container: unknown, states: ReadonlyMap<string, SourceState> | null): EnvVariable[] {
  const env = arr(get(container, "env")).map((e, i) => declared(e, i, states));
  const from = arr(get(container, "envFrom")).flatMap((e, i) => fromSource(e, i, states));
  const winner = new Map<string, string>();
  for (const v of [...from, ...env]) if (v.name !== null) winner.set(v.name, v.id);
  return [...env, ...from].map((v) => ({ ...v, overridden: v.name !== null && winner.get(v.name) !== v.id }));
}

/** The `data` of a ConfigMap or Secret as strings; `binaryData` never becomes variables. */
export function dataOf(obj: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(get(obj, "data"))).map(([k, v]) => [k, String(v ?? "")]));
}
