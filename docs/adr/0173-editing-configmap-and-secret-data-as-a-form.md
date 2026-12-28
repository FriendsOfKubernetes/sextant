# ADR-0173: Editing a ConfigMap's or Secret's data as a form

## Status

Accepted

## Context

The user asked to edit ConfigMaps and Secrets without YAML, as Lens does: each key with its value, changed in place.
Until now the only way was the YAML editor, which for a Secret needs the whole object with every value
(`resource_get_full`) in the window, and which replaces the object as a whole.

## Decision

The details' "Data" block of a ConfigMap and of a Secret gets "Edit data" (apart from the action bar's "Edit", the YAML
editor), which turns the block into a form (`src/features/details/kinds/dataEditor.tsx`, model `dataEdit.ts`). Window
only: no command, MCP tool or extension method is added; the save goes through the existing `resource_patch`.

- **Keys.** Each key keeps its name; to rename one the user removes it and adds a new key. A new key is checked by the
  API server's own rule for ConfigMap and Secret keys (`IsConfigMapKey`: at most 253 of `[-._a-zA-Z0-9]`, not `.` or
  `..`, not starting with `..`) and must not be taken by a kept key, another added key or a ConfigMap's `binaryData`
  key. A removed key can be kept again until the save.
- **A Secret's values are read one at a time, only when asked.** The form opens with every value hidden; "Change value"
  on a key reads that one value (`secret_value`, as "Show" does), and a value never read is never sent. A value that is
  not UTF-8 text (`secret_value` refuses it as binary) cannot be changed in the form and stays as stored.
- **Only the changes are sent, as one merge patch** with `metadata.resourceVersion` of the object as the form was
  opened: an added or changed key with its value (a Secret's as UTF-8 base64 in `data`), a removed key as `null`. The
  API server refuses the patch with a conflict when the object changed since, so a change someone else made is never
  overwritten; the form says so (and warns before the save when the watched object already changed). `binaryData` is
  shown but not edited.
- **A confirmation before the save** lists the keys added, changed and removed — names only, never values.
- **Immutable objects** (`immutable: true`) get no "Edit", and the block says why.

The safe-apply preview (ADR-0074) is not used: the form's confirmation already names every key that changes, and a
dry run of a Secret could only say the same by key names.

*Amended in 0.31.0 (#431, ADR-0177)*: a row of the form is the key with its buttons and the value below across the whole
width, and "Copy" takes the value as it is in the form.

## Consequences

- A ConfigMap or Secret is changed without its other keys passing through the window; for a Secret, only the values
  the user opened.
- A Secret's value is held in the window while it is being edited, as "Show" holds it; the form forgets it on close.
- Renaming a key is a remove and an add, and a Secret's key must be read to be renamed that way.
