# ADR-0176: Saved port forwards start again when the cluster connects

## Status

Accepted

## Context

A port forward ended with its connection: after a restart or a disconnect each one had to be started by hand, and
disconnecting a cluster closed its forwards without a word (#430).

## Decision

- **Saved with the cluster.** `clusters[id].savedForwards` holds `{ target, remotePort, localPort, paused }`, at most 100
  (`crates/sextant-core/src/settings/saved_forwards.rs`, read leniently). It is owned by the window; as part of the
  cluster's settings it moves with a renamed context and goes with a deleted one. The local port saved is the one the
  forward got, so a "random free port" is the same next time.
- **The dialog saves by default** ("Restore when this cluster connects"). Only the user's own forwards (`source: user`)
  can be saved: an agent's were limited by `PodFilter::NoNodeAccess`, an extension's belong to its session, and internal
  ones to their feature. A virtual cluster's entry ends with its forward (ADR-0122), so its forwards are not offered.
- **Restored on the transition to `connected`** by the window (`followConnections` in
  `src/features/portforward/saved.ts`), one after another, through a new command `portforward_restore`.
- **A restored forward waits instead of failing.** `PortForwarder::restore` lists a forward that cannot start (no such
  pod, no ready pods, a taken local port) with its error, and tries every 10 s until it starts, is stopped or the cluster
  disconnects. A cluster that has just booted, or a StatefulSet's pod still starting, then needs no click. It does not
  hold the local port while the target is missing. It answers a forward already listed as it is, so a Reconnect or a
  reload of the page starts nothing twice.
- **Stop keeps, Remove forgets.** A saved forward the user stops stays in the list as "Stopped" (`paused`) with Start and
  Remove, and is not restored; Remove on a failed one forgets it. A disconnect or quitting pauses nothing. The list's
  "Restore" column changes it for any of the user's forwards.
- **Disconnect asks** (`requestDisconnect`) when the cluster has open forwards, internal ones included: the ones lost and
  the ones restored on the next connection are listed apart. Without forwards nothing is asked. Quitting does not ask.

## Consequences

- A saved forward to a pod of a Deployment finds no pod once it was replaced: it waits with "not found". The dialog says
  so for a pod and recommends its Service.
- Forwards are not started for a cluster that is not connected, and nothing connects a cluster for them.
