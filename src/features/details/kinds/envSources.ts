// Reads the ConfigMaps and Secrets a container's environment comes from (`resource_get`, once while its details are
// open). The backend sends a Secret without its values: only its keys are here, a value is read on "Show".
import { useEffect, useMemo, useState } from "react";
import { api, toApiError, type ClusterId, type ObjectRef } from "../../../api";
import { dataOf, refKey, sourcesOf, type SourceRef, type SourceState } from "./envModel";

const LOADING: SourceState = { phase: "loading" };

function objectRef({ kind, name }: SourceRef, namespace: string): ObjectRef {
  return { kind: { group: "", version: "v1", kind: kind === "secret" ? "Secret" : "ConfigMap" }, namespace, name };
}

async function read(clusterId: ClusterId, namespace: string, ref: SourceRef): Promise<SourceState> {
  try {
    return { phase: "ready", data: dataOf(await api.resources.get(clusterId, objectRef(ref, namespace))) };
  } catch (err) {
    const { code, message } = toApiError(err);
    return { phase: "failed", missing: code === "notFound", message };
  }
}

/** The state of every source of the container, by `refKey`; `null` where nothing can be read (no cluster). */
export function useEnvSources(
  container: unknown,
  clusterId: ClusterId | undefined,
  namespace: string | null,
): ReadonlyMap<string, SourceState> | null {
  // A pod's status changes often; its sources are read again only when they change.
  const wanted = JSON.stringify([clusterId, namespace, sourcesOf(container)]);
  const [answers, setAnswers] = useState<{ wanted: string; states: ReadonlyMap<string, SourceState> }>({ wanted: "", states: new Map() });
  useEffect(() => {
    const [cluster, ns, refs] = JSON.parse(wanted) as [ClusterId | null, string | null, SourceRef[]];
    if (!cluster || !ns) return;
    let current = true;
    for (const ref of refs) {
      void read(cluster, ns, ref).then((state) => {
        if (!current) return;
        setAnswers((a) => ({ wanted, states: new Map(a.wanted === wanted ? a.states : []).set(refKey(ref), state) }));
      });
    }
    return () => {
      current = false;
    };
  }, [wanted]);
  return useMemo(() => {
    const [cluster, ns, refs] = JSON.parse(wanted) as [ClusterId | null, string | null, SourceRef[]];
    if (!cluster || !ns) return null;
    const known = answers.wanted === wanted ? answers.states : new Map<string, SourceState>();
    return new Map(refs.map((ref) => [refKey(ref), known.get(refKey(ref)) ?? LOADING]));
  }, [wanted, answers]);
}
