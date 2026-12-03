// Section tree of a cluster, in Lens order: Cluster, Nodes, Workloads, Config, Network, Storage, Namespaces, Events,
// Helm, Access Control, Flux, Argo CD, Custom Resources. Entries come from the resource registry (tables) and from
// `registerPage` (overview, events, Helm, port forwarding, …); a section without entries is not shown. Flux and Argo CD
// list only kinds that discovery says the cluster serves (`DISCOVERED_SECTIONS`), and their pages only while the section
// has such a kind. A section header may carry a counter a feature registered (`registerSectionBadge`). Custom Resources lists
// "Definitions" and the cluster's custom kinds grouped by API group, from discovery (names, groups, versions — the
// CRDs themselves, with their schemas, are not downloaded for the sidebar). The sidebar watches the cluster's CRDs,
// so a kind created or deleted while connected appears or goes without reconnecting.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettings, type ClusterId, type KindRef } from "../../api";
import { KindAccessMark, useSelectedNamespaces } from "../../features/namespaces";
import { useAppStore, useClusterView } from "../../app/store";
import { Badge, Icon, type IconName } from "../../components";
import {
  customResourceKinds,
  listableKinds,
  findKind,
  findResourceDef,
  getResourceDefs,
  parseViewId,
  SIDEBAR_SECTIONS,
  useClusterKinds,
  type SidebarSection,
  useRegistryVersion,
  viewIdOf,
} from "../../resources";
// Not re-exported from src/resources/index.ts: only the sidebar uses them.
import {
  DEFAULT_ENTRY_ICON,
  DISCOVERED_SECTIONS,
  EXTENSION_SECTION_PLACES,
  kindPlacement,
  placedSections,
  SECTION_ICONS,
  sectionPlacement,
} from "../../resources/registry";
import { formatCount, SIDEBAR_COUNT_CAP, useObjectCount } from "../../resources/counts";
import { watchCrdChanges } from "../../resources/useKinds";
import { getPages, usePagesVersion } from "../pages";
import { getSectionBadge, useSectionBadgesVersion, type SectionBadgeDef } from "../sectionBadges";
import { getSlot, useSlotsVersion } from "../slots";
import "./sidebar.css";

/** Sections shown as one link (their only entry) instead of a collapsible group. */
const SINGLE_ENTRY = new Set(["cluster", "nodes", "namespaces", "events", "settings"]);

interface Entry {
  id: string;
  order: number;
  /** i18n key, or a literal label from cluster data (CRD kinds). */
  labelKey?: string;
  label?: string;
  icon?: IconName;
}

interface Section {
  id: string;
  /** Header as shown, for a section of its own (an extension's `sectionTitle`). */
  title?: string;
  entries: Entry[];
  /** Custom resources by API group. */
  groups?: { group: string; entries: Entry[] }[];
}

export function Sidebar({ clusterId }: { clusterId: ClusterId }) {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const { view } = useClusterView(clusterId);
  const setView = useAppStore((s) => s.setView);
  const setSearch = useAppStore((s) => s.setSearch);
  const registryVersion = useRegistryVersion();
  const pagesVersion = usePagesVersion();
  useSectionBadgesVersion();
  useSlotsVersion();
  const Top = getSlot("sidebarTop");
  const { kinds } = useClusterKinds(clusterId);
  const selectedNamespaces = useSelectedNamespaces(clusterId);
  useEffect(() => watchCrdChanges(clusterId), [clusterId]);

  // The versions re-read the registries when kinds or pages are registered, extended or removed.
  const sections = useMemo(
    () => buildSections(kinds, registryVersion + pagesVersion),
    [kinds, registryVersion, pagesVersion],
  );

  const activeSection = sections.find(
    (s) => s.entries.some((e) => e.id === view) || s.groups?.some((g) => g.entries.some((e) => e.id === view)),
  )?.id;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(activeSection ? [activeSection] : []));
  const isOpen = (id: string) => expanded.has(id) || id === activeSection;
  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (isOpen(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const open = (id: string) => {
    if (id !== view) setSearch(clusterId, "");
    setView(clusterId, id);
  };
  const label = (e: Entry) => (e.labelKey ? t(e.labelKey) : (e.label ?? e.id));
  // `counted`: the entry shows how many objects its kind has (built-in sections only; any open entry always).
  const item = (e: Entry, nested = true, icon: IconName | undefined = e.icon, counted = false) => (
    <li key={e.id}>
      <button
        type="button"
        className={`sidebar__item${nested ? " sidebar__item--nested" : " sidebar__item--single"}${e.id === view ? " sidebar__item--active" : ""}`}
        title={label(e)}
        aria-current={e.id === view ? "page" : undefined}
        onClick={() => open(e.id)}
      >
        <Icon name={icon ?? DEFAULT_ENTRY_ICON} className="sidebar__icon" />
        <span className="sidebar__label">{label(e)}</span>
        {selectedNamespaces !== undefined && (counted || e.id === view) && (
          <EntryCount clusterId={clusterId} entry={entryKind(e.id, kinds)} namespaces={selectedNamespaces} />
        )}
        {selectedNamespaces !== undefined && (
          <KindAccessMark clusterId={clusterId} entry={entryKind(e.id, kinds)} namespaces={selectedNamespaces} />
        )}
      </button>
    </li>
  );

  return (
    <ul
      className="sidebar__list"
      data-sidebar-indent={settings?.appearance?.sidebarIndent === true}
      data-sidebar-guides={settings?.appearance?.sidebarGuides === true}
    >
      {Top && (
        <li className="sidebar__top">
          <Top />
        </li>
      )}
      {sections.map((section) => {
        const only = section.entries[0];
        if (SINGLE_ENTRY.has(section.id) && section.entries.length === 1 && !section.groups?.length && only) {
          // The link stands for the whole section: it wears the section's icon.
          return item(only, false, sectionIcon(section.id), countedSection(section.id));
        }
        const sectionOpen = isOpen(section.id);
        const sectionLabel = section.title ?? t(`resources:sections.${section.id}`, { defaultValue: section.id });
        const badge = getSectionBadge(section.id);
        const badgeId = badge ? `sidebar-badge-${clusterId}-${section.id}`.replace(/[^A-Za-z0-9_-]/g, "_") : undefined;
        return (
          <li key={section.id} className="sidebar__section">
            <button
              type="button"
              className="sidebar__item sidebar__group"
              title={sectionLabel}
              aria-expanded={sectionOpen}
              aria-describedby={badgeId}
              onClick={() => toggle(section.id)}
            >
              <Icon name={sectionOpen ? "chevronDown" : "chevronRight"} size={12} className="sidebar__chevron" />
              <Icon name={sectionIcon(section.id) ?? DEFAULT_ENTRY_ICON} className="sidebar__icon" />
              <span className="sidebar__label">{sectionLabel}</span>
              {badge && badgeId && <SectionCount key={badge.id} id={badgeId} clusterId={clusterId} def={badge} />}
            </button>
            {sectionOpen && (
              <ul className="sidebar__list sidebar__list--nested">
                {section.entries.map((e) => item(e, true, e.icon, countedSection(section.id)))}
                {section.groups?.map((g) => {
                  const groupKey = `${section.id}:${g.group}`;
                  const groupOpen = isOpen(groupKey) || g.entries.some((e) => e.id === view);
                  return (
                    <li key={g.group}>
                      <button
                        type="button"
                        className="sidebar__item sidebar__item--nested sidebar__group"
                        title={g.group}
                        aria-expanded={groupOpen}
                        onClick={() => toggle(groupKey)}
                      >
                        <Icon name={groupOpen ? "chevronDown" : "chevronRight"} size={12} className="sidebar__chevron" />
                        <Icon name="customResources" className="sidebar__icon" />
                        <span className="sidebar__label">{g.group}</span>
                      </button>
                      {groupOpen && (
                        <ul className="sidebar__list sidebar__list--nested">{g.entries.map((e) => item(e))}</ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The counter of a section header; nothing while it is 0. The number is hidden from assistive technology so the
 * header keeps its name; its label (the tooltip) describes the header instead (`aria-describedby` → `id`).
 */
function SectionCount({ id, clusterId, def }: { id: string; clusterId: ClusterId; def: SectionBadgeDef }) {
  const { t } = useTranslation();
  const count = def.useCount(clusterId);
  if (count <= 0) return null;
  const label = def.label ? def.label(count) : def.labelKey ? t(def.labelKey, { count }) : String(count);
  return (
    <>
      <span className="sidebar__badge" title={label} aria-hidden="true">
        <Badge tone={def.tone ?? "neutral"}>{count}</Badge>
      </span>
      <span id={id} hidden>
        {label}
      </span>
    </>
  );
}

/** The kind a sidebar entry opens (with the version its table watches) and its scope; `null` for a page. */
function entryKind(
  id: string,
  kinds: ReturnType<typeof useClusterKinds>["kinds"],
): { kind: KindRef; namespaced: boolean } | null {
  const ref = parseViewId(id);
  if (!ref) return null;
  const def = findResourceDef(ref);
  const discovered = kinds ? findKind(kinds, ref) : undefined;
  const version = def?.kind.version ?? discovered?.kindRef.version;
  if (!version) return null;
  return { kind: { ...ref, version }, namespaced: discovered?.namespaced ?? def?.namespaced ?? true };
}

/**
 * How many objects an entry's kind has in the selected namespaces (#157): asked only while the entry is shown (its
 * section open), one metadata request of one object per namespace, refreshed every minute; "999+" above that. The
 * number is hidden from assistive technology so the entry keeps its name; the tooltip says it in words.
 */
function EntryCount({
  clusterId,
  entry,
  namespaces,
}: {
  clusterId: ClusterId;
  entry: { kind: KindRef; namespaced: boolean } | null;
  namespaces: string[] | null;
}) {
  const { t } = useTranslation();
  const { count } = useObjectCount(entry ? clusterId : null, entry?.kind ?? null, entry?.namespaced ? namespaces : null);
  if (!count) return null;
  const { text, capped } = formatCount(count);
  const tooltip = capped
    ? t("scale:sidebar.countCapped", { max: SIDEBAR_COUNT_CAP })
    : t("scale:sidebar.count", { count: count.count });
  return (
    <span className="sidebar__count" title={tooltip} aria-hidden="true">
      {text}
    </span>
  );
}

/**
 * Whether the kinds of a section show counts while it is open (#157): Sextant's own sections, not the sections of
 * installed tools or the custom resources (hundreds of kinds; only the open one is counted there).
 */
function countedSection(id: string): boolean {
  return (SIDEBAR_SECTIONS as readonly string[]).includes(id) && !DISCOVERED_SECTIONS.has(id as SidebarSection) && id !== "customResources";
}

function sectionIcon(id: string): IconName | undefined {
  return (SECTION_ICONS as Record<string, IconName | undefined>)[id] ?? sectionPlacement(id)?.icon;
}

/** Sextant's sections, then the others: each right after the section of Sextant's it names (`after`), else at the end. */
export function sectionOrder(ids: readonly string[]): string[] {
  const known = SIDEBAR_SECTIONS as readonly string[];
  const order: string[] = [...known];
  // The places of Sextant's own extensions' sections, in their order (sections without entries are left out later):
  // each after the section it names and the places already put after that one, so a place may name an earlier place.
  const reserved = EXTENSION_SECTION_PLACES.map(([section]) => section);
  for (const [section, after] of EXTENSION_SECTION_PLACES) {
    let index = order.indexOf(after) + 1;
    while (index < order.length && reserved.includes(order[index]!) && placedAfter(order[index]!, after)) index++;
    order.splice(index, 0, section);
  }
  ids = ids.filter((s) => !reserved.includes(s));
  const rest = ids.filter((s) => !known.includes(s));
  const tail: string[] = [];
  for (const id of rest) {
    const after = sectionPlacement(id)?.after;
    const at = after === undefined ? -1 : order.indexOf(after);
    if (at < 0) {
      tail.push(id);
      continue;
    }
    // After the named section and the extension sections already placed after it.
    let index = at + 1;
    while (index < order.length && !known.includes(order[index]!)) index++;
    order.splice(index, 0, id);
  }
  return [...order, ...tail];
}

/** Whether the extension place `section` hangs off `after`, directly or through other places. */
function placedAfter(section: string, after: string): boolean {
  for (let at: string | undefined = section; at !== undefined; ) {
    at = EXTENSION_SECTION_PLACES.find(([s]) => s === at)?.[1];
    if (at === after) return true;
  }
  return false;
}

function buildSections(kinds: ReturnType<typeof useClusterKinds>["kinds"], _registryVersion: number): Section[] {
  const bySection = new Map<string, Entry[]>();
  const add = (section: string, entry: Entry) => {
    const list = bySection.get(section) ?? [];
    list.push(entry);
    bySection.set(section, list);
  };
  for (const def of getResourceDefs()) {
    if (!def.sidebar) continue;
    // Once discovery is known, kinds the cluster does not serve are hidden; kinds of installed tools wait for it.
    if (kinds ? !findKind(kinds, def.kind) : DISCOVERED_SECTIONS.has(def.sidebar.section)) continue;
    add(def.sidebar.section, { id: viewIdOf(def.kind), order: def.sidebar.order, labelKey: def.sidebar.labelKey, icon: def.sidebar.icon });
  }
  // Header of a section of its own: the first `sectionTitle` its kinds or pages give.
  const titles = new Map<string, string>();
  // Kinds an extension lists in a section of its own (ADR-0152), served ones only: custom kinds and kinds of Kubernetes'
  // own groups Sextant does not describe (Dynamic Resource Allocation's `resource.k8s.io`).
  const placedKinds = new Set<string>();
  for (const k of listableKinds(kinds)) {
    const { group, kind } = k.kindRef;
    const placed = findResourceDef({ group, kind }) ? undefined : kindPlacement({ group, kind });
    if (!placed) continue;
    placedKinds.add(viewIdOf({ group, kind }));
    add(placed.section, { id: viewIdOf({ group, kind }), order: placed.order, label: placed.label ?? kind, icon: placed.icon ?? "customResource" });
    if (placed.sectionTitle && !titles.has(placed.section)) titles.set(placed.section, placed.sectionTitle);
  }
  // A page of an installed tool's section, or of a section an extension lists kinds in, shows only while the cluster
  // serves one of the section's kinds.
  const served = new Set(bySection.keys());
  const placedSectionIds = placedSections();
  const pages = getPages();
  for (const page of pages) {
    if (page.companion) continue;
    const discovered = DISCOVERED_SECTIONS.has(page.section as SidebarSection) || placedSectionIds.has(page.section);
    if (discovered && !served.has(page.section)) continue;
    add(page.section, { id: page.id, order: page.order, labelKey: page.labelKey, label: page.label, icon: page.icon });
    if (page.sectionTitle && !titles.has(page.section)) titles.set(page.section, page.sectionTitle);
  }
  // A section's "Problems" only beside another entry of its section.
  for (const page of pages) {
    if (page.companion && bySection.has(page.section)) {
      add(page.section, { id: page.id, order: page.order, labelKey: page.labelKey, label: page.label, icon: page.icon });
    }
  }

  const groups = new Map<string, Entry[]>();
  const addCustom = (group: string, kind: string) => {
    const list = groups.get(group) ?? [];
    const id = viewIdOf({ group, kind });
    if (!list.some((e) => e.id === id)) list.push({ id, order: 0, label: kind, icon: "customResource" });
    groups.set(group, list);
  };
  for (const k of customResourceKinds(kinds)) {
    const { group, kind } = k.kindRef;
    if (!findResourceDef({ group, kind }) && !placedKinds.has(viewIdOf({ group, kind }))) addCustom(group, kind);
  }
  const crGroups = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, entries]) => ({ group, entries: entries.sort((a, b) => (a.label ?? "").localeCompare(b.label ?? "")) }));

  const order = sectionOrder([...bySection.keys()]);
  const sections: Section[] = [];
  for (const id of order) {
    const entries = (bySection.get(id) ?? []).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const sectionGroups = id === "customResources" ? crGroups : undefined;
    if (entries.length === 0 && !sectionGroups?.length) continue;
    const known = (SIDEBAR_SECTIONS as readonly string[]).includes(id) || id === "settings";
    sections.push({ id, title: known ? undefined : (sectionPlacement(id)?.title ?? titles.get(id)), entries, groups: sectionGroups });
  }
  return sections;
}
