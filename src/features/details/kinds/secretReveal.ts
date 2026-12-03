// One Secret key's value, hidden until asked for: "Show" reads this one value from the backend (`secret_value`), "Hide"
// forgets it. Used by the Secret's own details and by a container's environment (a variable from a Secret key). The
// state lives in the component, so reopening the object hides the value again.
import { useRef, useState } from "react";
import { api, toApiError, type ApiError, type ClusterId } from "../../../api";

export type RevealState =
  | { phase: "hidden" }
  | { phase: "loading" }
  | { phase: "shown"; value: string }
  | { phase: "failed"; error: ApiError };

export function useSecretReveal(
  clusterId: ClusterId,
  namespace: string,
  name: string,
  key: string,
): { state: RevealState; toggle: () => void } {
  const [state, setState] = useState<RevealState>({ phase: "hidden" });
  // A reply that arrives after "Hide" (or after a newer "Show") is dropped.
  const request = useRef(0);
  const toggle = () => {
    const id = ++request.current;
    if (state.phase !== "hidden") {
      setState({ phase: "hidden" });
      return;
    }
    setState({ phase: "loading" });
    api.resources.secretValue(clusterId, namespace, name, key).then(
      (value) => {
        if (request.current === id) setState({ phase: "shown", value });
      },
      (err: unknown) => {
        if (request.current === id) setState({ phase: "failed", error: toApiError(err) });
      },
    );
  };
  return { state, toggle };
}
