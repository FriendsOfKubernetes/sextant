// Editing a ConfigMap's `data` or a Secret's `data` as keys and values, not as YAML: the model of the form in
// `dataEditor.tsx`. Existing keys keep their names (to rename one, remove it and add a new key); a Secret's value is
// read only when the user asks to change it (`secret_value`), and a value never read is left as stored. Saving sends
// one merge patch with the changed keys only (`null` removes a key) and the resourceVersion the form was opened on, so
// a change someone made since is a conflict, never overwritten.
import type { KubeObject } from "../../../api";
import { status } from "../../../resources";

const { get, record } = status;

export type DataKind = "configMap" | "secret";

export interface DataEntry {
  /** Stable while the form is open (React key, focus). */
  id: number;
  /** The key as stored; none for a key added in the form. */
  original?: string;
  key: string;
  /** The stored value as text: a ConfigMap's, a Secret's once read. */
  stored?: string;
  /** The value in the form; none while a Secret's value was not read (it stays as stored). */
  value?: string;
  removed: boolean;
}

/** The form as opened: every key of `data` (a Secret's values unread). */
export function initialEntries(kind: DataKind, obj: KubeObject): DataEntry[] {
  return Object.entries(record(get(obj, "data"))).map(([key, value], id) =>
    kind === "configMap"
      ? { id, original: key, key, stored: String(value), value: String(value), removed: false }
      : { id, original: key, key, removed: false },
  );
}

/** Keys of a ConfigMap's `binaryData`: a `data` key may not take one of these names. */
export function binaryKeys(obj: KubeObject): string[] {
  return Object.keys(record(get(obj, "binaryData")));
}

const KEY_PATTERN = /^[-._a-zA-Z0-9]+$/;
export const MAX_KEY_LENGTH = 253;

export type KeyProblem = "empty" | "tooLong" | "characters" | "dots" | "duplicate";

/**
 * What is wrong with a key added in the form, by the API server's rule for ConfigMap and Secret keys
 * (`IsConfigMapKey`: at most 253 of `[-._a-zA-Z0-9]`, not `.` or `..`, not starting with `..`) and its uniqueness
 * among the keys that stay (`taken`).
 */
export function keyProblem(key: string, taken: readonly string[]): KeyProblem | null {
  if (key === "") return "empty";
  if (key.length > MAX_KEY_LENGTH) return "tooLong";
  if (!KEY_PATTERN.test(key)) return "characters";
  if (key === "." || key === ".." || key.startsWith("..")) return "dots";
  if (taken.includes(key)) return "duplicate";
  return null;
}

/** Every added key's problem, by entry id; a key is a duplicate of a kept key, of an earlier added one or of binary data. */
export function keyProblems(entries: readonly DataEntry[], binary: readonly string[] = []): Map<number, KeyProblem> {
  const problems = new Map<number, KeyProblem>();
  const taken = [...binary, ...entries.filter((e) => e.original !== undefined && !e.removed).map((e) => e.key)];
  for (const entry of entries) {
    if (entry.original !== undefined || entry.removed) continue;
    const problem = keyProblem(entry.key, taken);
    if (problem) problems.set(entry.id, problem);
    taken.push(entry.key);
  }
  return problems;
}

export interface DataChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

export function changesOf(entries: readonly DataEntry[]): DataChanges {
  const changes: DataChanges = { added: [], changed: [], removed: [] };
  for (const entry of entries) {
    if (entry.original === undefined) {
      if (!entry.removed) changes.added.push(entry.key);
    } else if (entry.removed) changes.removed.push(entry.original);
    else if (entry.value !== undefined && entry.value !== entry.stored) changes.changed.push(entry.original);
  }
  return changes;
}

export function hasChanges(changes: DataChanges): boolean {
  return changes.added.length + changes.changed.length + changes.removed.length > 0;
}

/** Text as UTF-8 in base64, as a Secret's `data` holds it. */
export function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  // In parts: `String.fromCharCode(...bytes)` of a large value overflows the call stack.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The merge patch of the form's changes: only the keys that change, `null` for a removed one, and the resourceVersion
 * the form was opened on (the API server refuses the patch with a conflict when the object changed since).
 */
export function dataPatch(kind: DataKind, entries: readonly DataEntry[], resourceVersion: string | undefined): object {
  const data: Record<string, string | null> = {};
  const encode = (value: string) => (kind === "secret" ? base64Utf8(value) : value);
  for (const entry of entries) {
    if (entry.original === undefined) {
      if (!entry.removed) data[entry.key] = encode(entry.value ?? "");
    } else if (entry.removed) data[entry.original] = null;
    else if (entry.value !== undefined && entry.value !== entry.stored) data[entry.original] = encode(entry.value);
  }
  return { metadata: resourceVersion ? { resourceVersion } : {}, data };
}
