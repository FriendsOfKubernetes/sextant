// A small table of the details whose columns sort on a click of their header (a container's environment, a pod's
// volumes): the object's own order → ascending → descending → the object's own order; another column starts
// ascending. The sort is kept per table id in `appearance.detailsSorts`, so every object of the kind opens sorted
// alike; at most `MAX_DETAILS_SORTS` tables (Rust's) are kept.
import type { ReactNode } from "react";
import { updateSettings, type AppSettings } from "../../api";
import { useSettingsSelector } from "../../api/settings";
import { Icon } from "../../components";
import { ResizableTable } from "../../components/Table";

/** Tables whose sort is kept, at most (Rust `MAX_DETAILS_SORTS`). */
export const MAX_DETAILS_SORTS = 64;

export type DetailsSort = AppSettings["appearance"]["detailsSorts"][string];

export interface SortColumn {
  /** Not translated: the saved sort and the saved width name the column by it. */
  id: string;
  /** Already translated. */
  header: string;
}

export interface SortRow {
  key: string | number;
  cells: ReactNode[];
  /** The text each column sorts by. */
  values: string[];
}

/** `rows` sorted by `sort` (stable; numbers inside the text compare as numbers); as given without one. */
export function sortRows(rows: readonly SortRow[], columns: readonly SortColumn[], sort: DetailsSort | undefined): SortRow[] {
  const index = sort ? columns.findIndex((c) => c.id === sort.column) : -1;
  if (!sort || index < 0) return [...rows];
  const sign = sort.descending ? -1 : 1;
  return rows
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        sign * (a.row.values[index] ?? "").localeCompare(b.row.values[index] ?? "", undefined, { numeric: true }) ||
        a.i - b.i,
    )
    .map(({ row }) => row);
}

/** The sort after a click on `column`. */
export function nextSort(current: DetailsSort | undefined, column: string): DetailsSort | undefined {
  if (current?.column !== column) return { column, descending: false };
  return current.descending ? undefined : { column, descending: true };
}

function saveSort(tableId: string, sort: DetailsSort | undefined): void {
  void updateSettings((s) => {
    const sorts = { ...s.appearance.detailsSorts };
    delete sorts[tableId];
    if (sort) {
      const kept = Object.keys(sorts);
      for (const old of kept.slice(0, Math.max(0, kept.length - (MAX_DETAILS_SORTS - 1)))) delete sorts[old];
      sorts[tableId] = sort;
    }
    return { ...s, appearance: { ...s.appearance, detailsSorts: sorts } };
  }).catch(() => undefined);
}

const ARIA_SORT = (sort: DetailsSort | undefined, column: string) =>
  sort?.column !== column ? "none" : sort.descending ? "descending" : "ascending";

/** The table `tableId` names (saved widths `details:<id>`, saved sort `<id>`); `null` without rows. */
export function SortableTable({
  tableId,
  columns,
  rows,
}: {
  tableId: string;
  columns: readonly SortColumn[];
  rows: readonly SortRow[];
}) {
  const sort = useSettingsSelector((s) => s.settings?.appearance.detailsSorts?.[tableId]);
  if (rows.length === 0) return null;
  const shown = sortRows(rows, columns, sort);
  return (
    <ResizableTable tableId={`details:${tableId}`} className="dt-table">
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.id} data-col={c.id} aria-sort={ARIA_SORT(sort, c.id)}>
              <button type="button" className="dt-sort" onClick={() => saveSort(tableId, nextSort(sort, c.id))}>
                <span>{c.header}</span>
                {sort?.column === c.id && (
                  <span className="dt-sort__icon" aria-hidden>
                    <Icon name={sort.descending ? "sortDesc" : "sortAsc"} size={12} />
                  </span>
                )}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {shown.map((row) => (
          <tr key={row.key}>
            {row.cells.map((cell, i) => (
              <td key={columns[i]?.id ?? i}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </ResizableTable>
  );
}
