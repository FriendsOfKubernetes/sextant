import { useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toApiError, type ApiError, type ClusterId, type ForwardInfo, type SavedForward } from "../../api";
import { Badge, Button, Checkbox, EmptyState, ErrorState } from "../../components";
import { ResizableTable } from "../../components/Table";
import { formatNumber } from "../../i18n/format";
import type { PageProps } from "../../layout/pages";
import { ForwardButtons, useForwardControls } from "./ForwardButtons";
import { useBulkStop } from "./useBulkStop";
import { isInternal } from "./model";
import { forgetForward, pauseForward, saveForward, savedEntryOf, useCanSave, useSavedForwards, type ForwardPorts } from "./saved";
import { useForwardRetry } from "./useForwardRetry";
import "./portforward.css";

const STATES = [
  { value: "all", label: "portforward:allStates" },
  { value: "active", label: "portforward:status.active" },
  { value: "error", label: "portforward:status.error" },
  { value: "stopped", label: "portforward:status.stopped" },
];

export function PortForwardPage({ clusterId }: PageProps) {
  // Cluster changes discard search and selection without affecting any running connection.
  return <ClusterForwards key={clusterId} clusterId={clusterId} />;
}

/** A line of the list: a forward the backend holds, or a saved one that is not running. */
interface Row extends ForwardPorts {
  id: string;
  /** `null`: saved and not running. */
  live: ForwardInfo | null;
  saved: SavedForward | undefined;
  state: "active" | "error" | "stopped";
  /** Why a forward failed. */
  message: string;
  source: ForwardInfo["source"];
}

function rowsOf(forwards: ForwardInfo[], saved: readonly SavedForward[]): Row[] {
  const running = forwards.map((f): Row => ({
    id: f.id, live: f, saved: savedEntryOf(saved, f), target: f.target, remotePort: f.remotePort, localPort: f.localPort,
    state: f.status.state, message: f.status.state === "error" ? f.status.message : "", source: f.source,
  }));
  const used = new Set(running.map((r) => r.saved));
  const stopped = saved.filter((s) => !used.has(s)).map((s): Row => ({
    id: `saved:${s.target.type}:${s.target.namespace}/${s.target.name}:${s.localPort}:${s.remotePort}`, live: null, saved: s,
    target: s.target, remotePort: s.remotePort, localPort: s.localPort, state: "stopped", message: "", source: "user",
  }));
  return [...running, ...stopped];
}

/** What is done to saved forwards from the list, with the ones in progress and the last failure. */
function useSavedActions(clusterId: ClusterId, startSaved: (cluster: ClusterId, forward: SavedForward) => Promise<void>) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (row: Row, action: () => Promise<void>) => {
    if (busy.has(row.id)) return;
    setError(null);
    setBusy((ids) => new Set(ids).add(row.id));
    try { await action(); }
    catch (err) { setError(toApiError(err)); }
    finally { setBusy((ids) => new Set([...ids].filter((id) => id !== row.id))); }
  };
  return {
    busy, error,
    start: (row: Row) => { const { saved } = row; if (saved) void run(row, () => startSaved(clusterId, saved)); },
    remove: (row: Row) => void run(row, () => forgetForward(clusterId, row)),
    // A running forward that is not to be restored is not kept; a stopped one stays in the list until it is removed.
    restore: (row: Row, on: boolean) => void run(row, () => (on ? saveForward : row.live ? forgetForward : pauseForward)(clusterId, row)),
  };
}

function ClusterForwards({ clusterId }: PageProps) {
  const { t } = useTranslation();
  const statusId = useId();
  const { forwards, loaded, error, pending, requestStop, actionError, confirmation } = useForwardControls();
  const { retry, start, retryDialog } = useForwardRetry();
  const saved = useSavedForwards(clusterId);
  const canSave = useCanSave(clusterId);
  const actions = useSavedActions(clusterId, start);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const bulk = useBulkStop();
  const mine = useMemo(() => rowsOf(forwards.filter(f => f.cluster === clusterId), saved), [forwards, clusterId, saved]);
  const query = search.trim().toLocaleLowerCase();
  const sourceLabel = (row: Row) => t(`portforward:source.${row.source}`);
  const shown = mine.filter(r => (status === "all" || r.state === status) && matchesSearch(r, query, sourceLabel(r)));
  const selection = useForwardSelection(shown.flatMap(r => r.live ?? []));
  const { chosen, clear } = selection;
  const stopDisabled = bulk.busy || chosen.some(f => pending.has(f.id));
  const filtered = !!search || status !== "all";
  const reset = () => { setSearch(""); setStatus("all"); };

  return <div className="pf-page">
    <header className="pf-page__header"><h2>{t("portforward:title")}</h2><Badge>{formatNumber(mine.length)}</Badge></header>
    <div className="pf-toolbar">
      <input className="main__search pf-search" type="search" aria-label={t("portforward:searchLabel")} placeholder={t("portforward:search")} value={search} onChange={e => setSearch(e.target.value)} />
      <label className="visually-hidden" htmlFor={statusId}>{t("portforward:statusFilter")}</label>
      <select id={statusId} value={status} onChange={e => setStatus(e.target.value)}>
        {STATES.map(({ value, label }) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      {filtered && <Button size="compact" onClick={reset}>{t("portforward:clearFilters")}</Button>}
      <span className="pf-counts" role="status">
        <span>{t("portforward:counts.active", { value: formatNumber(mine.filter(r => r.state === "active").length) })}</span>
        <span className="pf-error-text">{t("portforward:counts.error", { value: formatNumber(mine.filter(r => r.state === "error").length) })}</span>
      </span>
    </div>
    {chosen.length > 0 && <div className="pf-selection">
      <span>{t("portforward:selection", { value: formatNumber(chosen.length) })}</span>
      <Button size="compact" disabled={stopDisabled} onClick={() => bulk.ask(chosen)}>{t("portforward:actions.stopSelected")}</Button>
      <Button size="compact" onClick={clear}>{t("portforward:actions.clearSelection")}</Button>
    </div>}
    {error && <ErrorState error={error} />}{actionError && <ErrorState error={actionError} />}{confirmation}{bulk.error && <ErrorState error={bulk.error} />}
    {actions.error && <ErrorState error={actions.error} />}
    <ForwardResults loaded={loaded} failed={!!error} total={mine.length} count={shown.length}>
      <ForwardTable shown={shown} selection={selection} disabled={id => pending.has(id) || bulk.busy || actions.busy.has(id)} locked={bulk.busy}
        canSave={canSave} actions={actions} onStop={requestStop} onRetry={f => void retry(f)} />
    </ForwardResults>
    {bulk.confirmation}
    {retryDialog}
  </div>;
}

function ForwardRow({ row, selected, disabled, canSave, actions, onSelect, onStop, onRetry }: {
  row: Row; selected: boolean; disabled: boolean; canSave: boolean; actions: ReturnType<typeof useSavedActions>;
  onSelect: (checked: boolean) => void; onStop: (forward: ForwardInfo) => void; onRetry: (forward: ForwardInfo) => void;
}) {
  const { t } = useTranslation();
  const { live, state, message } = row;
  const internal = live !== null && isInternal(live);
  const target = t(`portforward:target.${row.target.type}`, { name: row.target.name });
  const route = t("portforward:ports", { local: row.localPort, remote: row.remotePort });
  const source = t(`portforward:source.${row.source}`);
  return <tr data-forward={row.id} className={selected ? "pf-table__row pf-table__selected" : "pf-table__row"} aria-selected={selected}>
          <td className="pf-check">{live && <Checkbox aria-label={t("portforward:selectForward", { target: row.target.name, port: row.localPort })} title={internal ? t("portforward:protected") : undefined}
            checked={selected} disabled={internal || disabled} onChange={e => onSelect(e.target.checked)} />}</td>
          <td title={target}>{target}</td>
          <td title={row.target.namespace}>{row.target.namespace}</td>
          <td className="pf-route" title={route}>{route}</td>
          <td><Badge tone={STATE_TONES[state]}>{t(`portforward:status.${state}`)}</Badge></td>
          <td className={state === "error" ? "pf-error-text" : "pf-muted"} title={message || undefined}>{message || "—"}</td>
          <td className="pf-restore">{row.source === "user" && canSave
            ? <Checkbox aria-label={t("portforward:restoreForward", { target: row.target.name, port: row.localPort })}
              checked={row.saved?.paused === false} disabled={disabled} onChange={e => actions.restore(row, e.target.checked)} />
            : "—"}</td>
          <td className={internal ? "pf-internal" : "pf-muted"} title={source}>{source}</td>
          <td>{live
            ? <ForwardButtons forward={live} pending={disabled} onStop={() => onStop(live)} onRetry={() => onRetry(live)} />
            : <span className="pf-actions">
              <Button size="compact" disabled={disabled} onClick={() => actions.start(row)}>{t("portforward:actions.start")}</Button>
              <Button size="compact" disabled={disabled} onClick={() => actions.remove(row)}>{t("portforward:actions.remove")}</Button>
            </span>}</td>
        </tr>;
}

const STATE_TONES = { active: "success", error: "danger", stopped: "neutral" } as const;

function matchesSearch(row: Row, query: string, source: string): boolean {
  if (!query) return true;
  return `${row.target.type} ${row.target.name} ${row.target.namespace} ${row.localPort} ${row.remotePort} ${source} ${row.message}`.toLocaleLowerCase().includes(query);
}

function useForwardSelection(shown: ForwardInfo[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const eligible = shown.filter(f => !isInternal(f));
  const chosen = eligible.filter(f => selected.has(f.id));
  // Hidden, removed or protected entries cannot reappear selected after an event or filter reset.
  if (selected.size > 0) {
    const ids = new Set(eligible.map(f => f.id));
    if ([...selected].some(id => !ids.has(id))) setSelected(new Set([...selected].filter(id => ids.has(id))));
  }
  return { selected, eligible, chosen,
    clear: () => setSelected(new Set()),
    toggleAll: (checked: boolean) => setSelected(checked ? new Set(eligible.map(f => f.id)) : new Set()),
    toggle: (id: string, checked: boolean) => setSelected(prev => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    }),
  };
}

function ForwardTable({ shown, selection, disabled, locked, canSave, actions, onStop, onRetry }: {
  shown: Row[]; selection: ReturnType<typeof useForwardSelection>; disabled: (id: string) => boolean; locked: boolean;
  canSave: boolean; actions: ReturnType<typeof useSavedActions>;
  onStop: (forward: ForwardInfo) => void; onRetry: (forward: ForwardInfo) => void;
}) {
  const { t } = useTranslation();
  const { selected, eligible, chosen, toggle, toggleAll } = selection;
  return <ResizableTable tableId="portforward.manager" wrapperClassName="pf-table-scroll" className="pf-table" aria-label={t("portforward:title")}>
        <thead><tr>
          <th data-col="selection" className="pf-check"><Checkbox aria-label={t("portforward:selectAll")} disabled={eligible.length === 0 || locked} checked={eligible.length > 0 && chosen.length === eligible.length}
            ref={node => { if (node) node.indeterminate = chosen.length > 0 && chosen.length < eligible.length; }}
            onChange={e => toggleAll(e.target.checked)} /></th>
          <th data-col="target">{t("portforward:columns.target")}</th><th data-col="namespace">{t("portforward:columns.namespace")}</th>
          <th data-col="ports">{t("portforward:columns.ports")}</th><th data-col="status">{t("portforward:columns.status")}</th>
          <th data-col="details">{t("portforward:columns.details")}</th>
          <th data-col="restore" title={t("portforward:restoreHint")}>{t("portforward:columns.restore")}</th>
          <th data-col="source">{t("portforward:columns.source")}</th>
          <th data-col="actions" className="pf-actions-heading">{t("resources:table.actions")}</th>
        </tr></thead>
        <tbody>{shown.map(row => <ForwardRow key={row.id} row={row} selected={selected.has(row.id)} disabled={disabled(row.id)}
          canSave={canSave} actions={actions} onSelect={checked => toggle(row.id, checked)} onStop={onStop} onRetry={onRetry} />)}</tbody>
      </ResizableTable>;
}

function ForwardResults({ loaded, failed, total, count, children }: {
  loaded: boolean; failed: boolean; total: number; count: number; children: ReactNode;
}) {
  const { t } = useTranslation();
  if (!loaded && !failed) return <div className="pf-muted" role="status">{t("portforward:loading")}</div>;
  if (total === 0 && !failed) return <EmptyState title={t("portforward:empty")} text={t("portforward:emptyText")} />;
  if (count === 0 && !failed) return <EmptyState title={t("portforward:noMatches")} />;
  return children;
}
