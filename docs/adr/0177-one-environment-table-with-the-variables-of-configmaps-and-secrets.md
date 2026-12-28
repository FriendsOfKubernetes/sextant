# ADR-0177: One Environment table with the variables of ConfigMaps and Secrets

## Status

Accepted

## Context

A container's variables were split between "Environment" and "Environment from", which only named a ConfigMap or Secret,
and a variable from a ConfigMap key showed the reference, not the value (#432). In the same request the values of
ConfigMaps and Secrets were to be easy to read and copy (#431).

## Decision

- **One table** (`src/features/details/kinds/env.tsx`, model `envModel.ts`): name, value, type (—, ConfigMap, Secret) and
  the source, a link, with the key when the variable is named otherwise. Every key of an `envFrom` source is a row, its
  prefix included; `binaryData` never is, as in the kubelet.
- **The sources are read when the container is shown** (`envSources.ts`): one `resource_get` per ConfigMap referenced and
  per Secret of `envFrom`, again only when the references change. The backend strips a Secret's values, so only its keys
  arrive; a value is still read on "Show" alone (`secret_value`).
- **Precedence as the kubelet's**: a later `envFrom` over an earlier one, `env` over both. The losing variable stays in
  the table, struck through and marked.
- **What cannot be read is a row**: a missing or refused object, a missing key, an object without keys.
- A note says the values are the current ones: a running container keeps those it started with.
- **ConfigMap and Secret data are fields** (`dataFields.tsx`): the key with its buttons, the value below across the whole
  width, a long one scrolling in its field; the form of ADR-0173 has the same layout. "Copy" takes the whole value as
  stored, and the confirmation names the key, never the value. A Secret's is put on the clipboard by the backend
  (`secret_copy`, marked as a secret, not cleared later), so it never reaches the window; WebKit also refuses a clipboard
  write made after awaiting an answer.

## Consequences

- Opening a pod reads the ConfigMaps and Secrets its container refers to (names and keys of a Secret, values of a
  ConfigMap); a user without that right sees the refusal in the row.
