// Contributions of extensions, registered in Sextant's registries from their manifests — no extension code runs for
// this. Every registry id is `ext:<extensionId>:<id>`; each one shows the extension's frame (`ExtensionFrame`) with its
// view: pages and sidebar sections (`page`), details sections and tabs (`details`), actions opening a window
// (`action`; an action that is a fixed patch is sent by Sextant itself, `patchAction.tsx`), dock buttons opening a dock tab (`dock`); table columns are JSONPath, shown without any frame. The
// settings section is drawn by Settings → Extensions (`ExtensionSettingsFrame`).
//
// Only active extensions contribute (enabled, consented, manifest read). `syncExtensions(list)` follows the installed
// list: what is new is registered, what changed is registered again, what is gone (disabled, removed, waiting for
// consent) is removed with everything it showed — an open page of it falls back to the cluster overview, its dock tabs
// and action windows close.
import { useState, type ComponentType } from "react";
import type { ActionContribution, ClusterId, ExtensionInfo, KindContribution, KindPattern, KindRef, KubeObject, ProblemContribution } from "../api";
import { useAppStore } from "../app/store";
import { Dialog, isIconName, type IconName } from "../components";
import { openActionDialog, registerAction, reportActionFailure, type ActionContext } from "../features/actions/registry";
import { registerClusterMenuItem } from "../features/clusters/menuItems";
import { categoryOfExtension, detectExtension, registerExtensionProblems } from "../features/problems/extensionCategories";
import { registerSectionProblems } from "../features/problems/SectionProblems";
import { NamespaceFilter } from "../features/namespaces";
import { useExtensionSectionCount } from "../features/problems/hooks";
import { sourcesOf } from "../features/problems/store";
import { judgedAcross } from "./problemsAcross";
import { DetailsBlock, useDetailsDisclosureBank } from "../layout/details/disclosure";
import { certificateView } from "./certificateView";
import { registerDetailsSection, unregisterDetailsSection, type DetailsSectionProps } from "../layout/details/registry";
import {
  getDockTabComponent,
  registerDockAction,
  registerDockTab,
  unregisterDockAction,
  unregisterDockTab,
  type DockTabProps,
} from "../layout/dock/registry";
import { getPage, registerPage, unregisterPage, type PageProps } from "../layout/pages";
import { getSectionBadge, registerSectionBadge } from "../layout/sectionBadges";
import { evalJsonPath, formatJsonPathValues } from "../resources/jsonpath";
import { DEFAULT_ENTRY_ICON, extendActions, extendColumns, placeKind, placeSection, SIDEBAR_SECTIONS } from "../resources/registry";
import { findKind } from "../resources";
import { knownClusterKinds } from "../resources/useKinds";
import { computedColumn, judgedPairs, placement } from "./columns";
import {
  registerClusterSettingsSection,
  registerClusterSettingsTab,
  unregisterClusterSettingsSection,
  unregisterClusterSettingsTab,
} from "../features/clusters/settingsRegistry";
import { ExtensionClusterSettingsFrame, ExtensionFrame } from "./ExtensionFrame";
import { evaluate, kindKeyOf, valueAt } from "./problemRules";
import { endHeadlessActionsOf, startHeadlessAction } from "./headless";
import { declineOpenCluster } from "./openCluster";
import { declineOpenUrl } from "./openUrl";
import { declineSignIns } from "./signIn";
import { runPatchAction } from "./patchAction";
import { pluralLabel } from "./pluralLabel";
import { matchesSelector } from "./selector";
import { contributionKey, VIEW } from "./protocol";

/** Default position of an extension's details section: after Sextant's conditions (30), before YAML (90). */
const DETAILS_ORDER = 50;
/** Extension tabs in a cluster's settings come after Sextant's own, before "More". */
const CLUSTER_SETTINGS_ORDER = 500;
/** Extension dock buttons come after Sextant's own. */
const DOCK_ORDER = 100;

interface Registration {
  /** What the registration was made from; a different one is registered again. */
  signature: string;
  removers: (() => void)[];
}

const registrations = new Map<string, Registration>();
/** Windows opened by an extension's actions, closed when the extension goes. */
const openWindows = new Map<string, Set<() => void>>();

/** Registers everything an active extension contributes, replacing an earlier registration of it. */
export function registerExtension(info: ExtensionInfo): void {
  removeRegistration(info.id);
  if (!isActive(info)) return;
  registrations.set(info.id, { signature: signatureOf(info), removers: contribute(info) });
}

/** Removes everything the extension contributed and whatever of it is open. */
export function unregisterExtension(extensionId: string): void {
  removeRegistration(extensionId);
  declineQuestionsOf(extensionId);
  closeOrphans();
}

/** The questions an extension that went away still asks (open a link, sign in, open a cluster) are declined. */
function declineQuestionsOf(extensionId: string): void {
  declineOpenUrl(extensionId);
  declineSignIns(extensionId);
  declineOpenCluster(extensionId);
}

/** Makes the registries match the installed extensions (only the active ones contribute). */
export function syncExtensions(list: readonly ExtensionInfo[]): void {
  const active = new Map(list.filter(isActive).map((info) => [info.id, info]));
  for (const [id, registration] of [...registrations]) {
    const next = active.get(id);
    if (!next || signatureOf(next) !== registration.signature) removeRegistration(id);
    if (!next) declineQuestionsOf(id);
  }
  for (const info of active.values()) {
    if (!registrations.has(info.id)) registrations.set(info.id, { signature: signatureOf(info), removers: contribute(info) });
  }
  closeOrphans();
}

function isActive(info: ExtensionInfo): info is ExtensionInfo & { entryUrl: string } {
  return info.state === "active" && info.manifest !== null && !!info.entryUrl;
}

function signatureOf(info: ExtensionInfo): string {
  // A new consent (permissions, the kinds its problem rules judge) comes with a new install time: where its rules run
  // is asked again.
  return JSON.stringify([info.name, info.entryUrl, info.manifest?.icon, info.manifest?.contributes, info.granted, info.installedAt]);
}

function removeRegistration(extensionId: string): void {
  const registration = registrations.get(extensionId);
  registrations.delete(extensionId);
  for (const remove of registration?.removers ?? []) remove();
  const windows = openWindows.get(extensionId);
  openWindows.delete(extensionId);
  for (const close of windows ?? []) close();
  endHeadlessActionsOf(extensionId);
}

/** An open page, dock tab of a contribution that is gone. */
function closeOrphans(): void {
  const state = useAppStore.getState();
  for (const [clusterId, view] of Object.entries(state.clusterViews)) {
    if (view.view?.startsWith("ext:") && !getPage(view.view)) state.setView(clusterId, null);
  }
  for (const tab of state.dock.tabs) {
    if (tab.type.startsWith("ext:") && !getDockTabComponent(tab.type)) useAppStore.getState().closeDockTab(tab.id);
  }
}

/** An icon of Sextant's set; an unknown name gets the default one. */
function iconOf(name: string | undefined, fallback: IconName = DEFAULT_ENTRY_ICON): IconName {
  return name !== undefined && isIconName(name) ? name : fallback;
}

/** Whether the active cluster serves every kind of an action's `requiresKinds` (#414); without it, yes. */
function servedInActiveCluster(kinds: readonly KindPattern[] | undefined): boolean {
  if (!kinds || kinds.length === 0) return true;
  const known = knownClusterKinds(useAppStore.getState().activeClusterId);
  return kinds.every((k) => findKind(known, k) !== undefined);
}

function matches(kinds: readonly KindPattern[], kind: Pick<KindRef, "group" | "kind">): boolean {
  return kinds.some(
    (k) => k.group.toLowerCase() === kind.group.toLowerCase() && k.kind.toLowerCase() === kind.kind.toLowerCase(),
  );
}

/** A custom resource's group: a dot, not Kubernetes' own (Rust's `is_custom_group`). */
export function isCustomGroup(group: string): boolean {
  const g = group.toLowerCase();
  return g.includes(".") && !g.includes("*") && g.trim() !== "" && g !== "k8s.io" && !g.endsWith(".k8s.io") && !g.endsWith(".kubernetes.io");
}

/**
 * `{"group": "*.<domain>", "kind": "*"}`: a kind of a group ending in `.<domain>` (a details section's, Rust's
 * `group_suffix`); `{"group": "*.*", "kind": "*"}`: a kind of any custom resource group (`is_every_custom_group`).
 */
export function underDomain(pattern: KindPattern, kind: Pick<KindRef, "group" | "kind">): boolean {
  if (pattern.kind !== "*" || !pattern.group.startsWith("*.")) return false;
  if (pattern.group === "*.*") return isCustomGroup(kind.group);
  return kind.group.toLowerCase().endsWith(pattern.group.slice(1).toLowerCase());
}

function contribute(info: ExtensionInfo & { entryUrl: string }): (() => void)[] {
  const extensionId = info.id;
  const contributes = info.manifest!.contributes;
  const removers: (() => void)[] = [];
  const extensionIcon = iconOf(info.manifest!.icon);

  // Problem rules: evaluated by the problems store, never by extension code (ADR-0137); where they run is decided in
  // Rust for the kinds the user agreed to.
  // Rules of a category of the extension's own (#410) go to that category, the others to the main one.
  const mainRules = contributes.problems.filter((rule) => rule.category === undefined);
  // A rule's `judged` condition (ADR-0168) names one of the extension's problem judges, which its backend answers.
  const judges = contributes.problemJudges ?? [];
  const narrow = contributes.narrowLookups ?? [];
  const api = info.manifest!.sextantApi;
  // How kinds the rules only look up are listed (ADR-0169).
  const lookupSources = contributes.lookupSources ?? [];
  // The judges computed columns ask (ADR-0172) run with the main category.
  const columnJudges = [...new Set((contributes.columns ?? []).flatMap((column) => (column.cases ?? []).flatMap((c) => judgedPairs(c.when).map(([judge]) => judge))))];
  if (mainRules.length > 0) {
    removers.push(registerExtensionProblems(extensionId, contributes.problemsTitle ?? info.name, mainRules, undefined, judges, narrow, api, lookupSources, columnJudges));
  }
  for (const own of contributes.problemCategories ?? []) {
    const rules = contributes.problems.filter((rule) => rule.category === own.id);
    if (rules.length > 0) removers.push(registerExtensionProblems(extensionId, own.title, rules, { id: own.id, optIn: own.optIn }, judges, narrow, api, lookupSources));
  }
  const allCategories = [
    ...(mainRules.length > 0 ? [categoryOfExtension(extensionId)] : []),
    ...(contributes.problemCategories ?? [])
      .filter((own) => contributes.problems.some((rule) => rule.category === own.id))
      .map((own) => categoryOfExtension(extensionId, own.id)),
  ];

  // Counters on the extension's own sections (ADR-0143): the problems of its own rules, counted by the window. Never on
  // a section of Sextant's, nor on one another extension already counts.
  // Each such section also gets "Problems", listing what its counter counts; an extension with rules and no counter
  // gets it in its own first section.
  const problemsTitle = () => contributes.problemsTitle ?? info.name;
  const sectionProblems = (section: string, rules: readonly string[]) =>
    registerSectionProblems({
      id: contributionKey(extensionId, `problems-${section}`),
      section,
      categories: allCategories,
      rules,
      title: problemsTitle,
    });
  const isOwn = (section: string) => !(SIDEBAR_SECTIONS as readonly string[]).includes(section);
  let listsProblems = false;
  for (const badge of contributes.sectionBadges) {
    if (!isOwn(badge.section) || getSectionBadge(badge.section)) continue;
    const rules = badge.rules;
    const forms = badge.label;
    const count = badge.count ?? "objects";
    removers.push(
      registerSectionBadge(badge.section, (clusterId) => useExtensionSectionCount(clusterId, allCategories, rules, count), {
        tone: "danger",
        labelKey: "extensions:host.sectionBadge",
        ...(forms ? { label: (count: number) => pluralLabel(forms, count) } : {}),
      }),
    );
    if (allCategories.length > 0) {
      removers.push(sectionProblems(badge.section, rules));
      listsProblems = true;
    }
  }
  if (!listsProblems && allCategories.length > 0) {
    const own = [
      ...contributes.sections.map((s) => s.section),
      ...contributes.kinds.map((k) => k.section),
      ...contributes.pages.map((p) => p.section),
    ].find(isOwn);
    if (own) removers.push(sectionProblems(own, []));
  }

  for (const page of contributes.pages) {
    const id = contributionKey(extensionId, page.id);
    registerPage({
      id,
      section: page.section,
      sectionTitle: page.sectionTitle,
      order: page.order ?? 0,
      label: page.title,
      icon: iconOf(page.icon, extensionIcon),
      Component: pageComponent(extensionId, page.id, page.title),
    });
    removers.push(() => unregisterPage(id));
  }

  for (const section of contributes.detailsSections) {
    const id = contributionKey(extensionId, section.id);
    registerDetailsSection({
      id,
      order: section.order ?? DETAILS_ORDER,
      placement: section.placement,
      label: section.title,
      // `*`/`*`: every kind (#411); `*.<domain>`/`*`: every kind of the groups under that domain.
      appliesTo: (kind) =>
        section.kinds.some((k) => (k.group === "*" && k.kind === "*") || underDomain(k, kind)) || matches(section.kinds, kind),
      ...(section.when !== undefined ? { appliesToObject: ((when) => (obj: KubeObject) => holdsNow(when, obj))(section.when) } : {}),
      Component: section.certificate
        ? certificateComponent(section.certificate.secretNamePath, section.title)
        : detailsComponent(extensionId, section.id, section.title, section.placement === "tab", {
            heading: section.heading !== false,
            startHidden: section.startHidden === true,
          }),
    });
    removers.push(() => unregisterDetailsSection(id));
  }

  // Kinds listed in a section of the extension's own (ADR-0152): Sextant's table there, "Only problems" from its rules.
  const listed: readonly KindContribution[] = contributes.kinds;
  for (const entry of listed) {
    removers.push(
      placeKind(entry, {
        owner: extensionId,
        section: entry.section,
        sectionTitle: entry.sectionTitle,
        label: entry.title,
        icon: entry.icon === undefined ? undefined : iconOf(entry.icon, extensionIcon),
        order: entry.order ?? 0,
        // The kind's own "Only problems" (#396), else its rules'.
        problem:
          entry.problemWhen !== undefined
            ? ((when) => (obj: KubeObject) => holdsNow(when, obj))(entry.problemWhen)
            : // Only the rules it names (ADR-0169), else every rule of the kind.
              problemOf(extensionId, entry, entry.problemRules === undefined ? contributes.problems : contributes.problems.filter((rule) => entry.problemRules!.includes(rule.id))),
        aliases: entry.aliases ?? [],
        searchByDefault: entry.searchByDefault,
        printerColumns: entry.printerColumns,
      }),
    );
  }

  // The extension's own sections: header, icon, place (ADR-0160).
  for (const section of contributes.sections) {
    removers.push(
      placeSection(section.section, {
        owner: extensionId,
        title: section.title,
        icon: section.icon === undefined ? undefined : iconOf(section.icon, extensionIcon),
        after: section.after,
      }),
    );
  }

  for (const action of contributes.actions) {
    const id = contributionKey(extensionId, action.id);
    const when = action.when;
    removers.push(
      registerAction(id, {
        // Shown as written: never through i18next, so `{{…}}` or `$t(…)` in a title stay text.
        label: action.title,
        icon: iconOf(action.icon, extensionIcon),
        // In the details panel's "Actions" dropdown (#275), unless it asks for a button on a kind of its own section
        // (ADR-0154): `registerAction` and `placementOf` enforce it.
        placement: "more",
        primaryOn: action.placement === "primary" ? (kind) => matches(listed, kind) : undefined,
        danger: action.danger,
        multiple: action.multiple,
        appliesTo: (obj, kind) =>
          matches(action.kinds, kind) && (when === undefined || holdsNow(when, obj)) && servedInActiveCluster(action.requiresKinds),
        notApplicableReason:
          when === undefined
            ? undefined
            : (obj, kind) => (matches(action.kinds, kind) && !holdsNow(when, obj) ? action.whyNot : undefined),
        // A fixed patch is sent by Sextant without the extension's window (#367).
        // An action without a window runs its frame out of sight (#379).
        run: (ctx) =>
          action.patch !== undefined
            ? runPatchAction(extensionId, action, ctx)
            : action.headless === true
              ? startHeadlessAction({
                  extensionId,
                  extension: info.name,
                  contribution: action.id,
                  title: action.title,
                  clusterId: ctx.clusterId,
                  refs: ctx.refs,
                })
              : openActionWindow(extensionId, action.id, action.title, ctx),
      }),
    );
    for (const kind of action.kinds) removers.push(extendActions(kind, [id]));
  }

  // A column placed after one of the extension's own columns names it by its manifest id (ADR-0161).
  const ownColumn = (id: string) => (contributes.columns.some((c) => c.id === id) ? contributionKey(extensionId, id) : undefined);
  for (const column of contributes.columns) {
    // Computed from field paths (ADR-0153), or the JSONPath of CRD printer columns.
    if (column.paths !== undefined || column.jsonPath === undefined) {
      removers.push(extendColumns(column.kind, [computedColumn(contributionKey(extensionId, column.id), column, ownColumn, extensionId)]));
      continue;
    }
    const jsonPath = column.jsonPath;
    const values = (obj: KubeObject) => evalJsonPath(obj, jsonPath);
    removers.push(
      extendColumns(column.kind, [
        {
          id: contributionKey(extensionId, column.id),
          title: column.title,
          value: (obj) => {
            const found = values(obj);
            if (found.length === 0) return undefined;
            return found.length === 1 && typeof found[0] === "number" ? found[0] : formatJsonPathValues(found);
          },
          ...placement(column, ownColumn),
          fallback: "end",
        },
      ]),
    );
  }

  // Items of a cluster's context menu (ADR-0157): the extension's window with that cluster in its context.
  for (const item of contributes.menuItems) {
    removers.push(
      registerClusterMenuItem({
        id: contributionKey(extensionId, item.id),
        label: item.title,
        icon: item.icon === undefined ? undefined : iconOf(item.icon, extensionIcon),
        run: (clusterId) =>
          openActionWindow(extensionId, item.id, item.title, { clusterId, refs: [], openDialog: openActionDialog }),
      }),
    );
  }

  // A tab in a cluster's settings (ADR-0160): the frame with that cluster in its context.
  if (contributes.clusterSettings) {
    const id = contributionKey(extensionId, "cluster-settings");
    registerClusterSettingsTab({ id, order: CLUSTER_SETTINGS_ORDER, labelKey: "", label: contributes.clusterSettings.title });
    registerClusterSettingsSection({
      id,
      order: 0,
      tab: id,
      Component: ({ clusterId }) => <ExtensionClusterSettingsFrame extensionId={extensionId} clusterId={clusterId} />,
    });
    removers.push(() => {
      unregisterClusterSettingsSection(id);
      unregisterClusterSettingsTab(id);
    });
  }

  contributes.dockActions.forEach((dock, index) => {
    const type = contributionKey(extensionId, dock.id);
    registerDockTab(type, DockTabFrame);
    registerDockAction({
      id: type,
      order: DOCK_ORDER + index,
      label: dock.title,
      // Without an icon the button shows its title.
      icon: dock.icon === undefined ? undefined : iconOf(dock.icon, extensionIcon),
      run: () =>
        useAppStore.getState().openDockTab({
          id: type,
          type,
          title: dock.title,
          payload: { extensionId, contribution: dock.id, title: dock.title } satisfies DockPayload,
        }),
    });
    removers.push(() => {
      unregisterDockAction(type);
      unregisterDockTab(type);
    });
  });

  return removers;
}

/** Whether a condition of an action holds for `obj` now (one that holds from or until a time counts within it). */
function holdsNow(condition: NonNullable<ActionContribution["when"]>, obj: KubeObject): boolean {
  const verdict = evaluate(condition, obj);
  const now = Date.now();
  return (
    verdict.holds && (verdict.activeFrom === undefined || verdict.activeFrom <= now) && (verdict.until === undefined || verdict.until > now)
  );
}

/**
 * A listed kind's "Only problems": an object has a problem of the extension's rules for the kind now (grace not
 * counted), and is one its rules' source picks.
 */
function problemOf(
  extensionId: string,
  kind: Pick<KindRef, "group" | "kind">,
  rules: readonly ProblemContribution[],
): ((obj: KubeObject, clusterId?: ClusterId) => boolean) | undefined {
  const own = rules.filter((rule) => kindKeyOf(rule.kind) === kindKeyOf(kind));
  if (own.length === 0) return undefined;
  const selector = own[0]!.source?.labelSelector;
  // The rules may belong to the main category and to categories of the extension's own (#410).
  const categories = [...new Set(own.map((rule) => categoryOfExtension(extensionId, rule.category)))];
  // A rule judged across objects (`missing`, `related`, `selectsNone`, …) tells nothing of an object alone (#404): its
  // problems are the problems store's, judged with the other objects' rows; without the cluster, none.
  const across = new Set(own.filter(judgedAcross).map((rule) => rule.id));
  return (obj, clusterId) => {
    if (selector !== undefined && !matchesSelector(obj.metadata?.labels as Record<string, string> | undefined, selector)) {
      return false;
    }
    const now = Date.now();
    const alone = categories.some((category) =>
      detectExtension(category, kind, obj).some(
        (d) =>
          !across.has(d.rule ?? "") && (d.activeFrom === undefined || d.activeFrom <= now) && (d.until === undefined || d.until > now),
      ),
    );
    if (alone || across.size === 0 || clusterId === undefined) return alone;
    const uid = obj.metadata?.uid;
    return sourcesOf(clusterId).some(
      (source) =>
        categories.includes(source.category as (typeof categories)[number]) &&
        source.problems.some((p) => p.uid === uid && across.has(p.rule ?? "") && (p.activeFrom === undefined || p.activeFrom <= now) && (p.until === undefined || p.until > now)),
    );
  };
}

function pageComponent(extensionId: string, contribution: string, title: string): ComponentType<PageProps> {
  // A page is told the namespace filter (`HostContext.namespaces`), so the filter is shown above it: otherwise a choice
  // made in a table would narrow the page with no way to change it there.
  return function ExtensionPage({ clusterId }: PageProps) {
    return (
      <div className="ext-page">
        <div className="ext-page__toolbar">
          <NamespaceFilter clusterId={clusterId} />
        </div>
        <ExtensionFrame
          extensionId={extensionId}
          view={VIEW.page}
          contribution={contribution}
          title={title}
          clusterId={clusterId}
          className="ext-frame--page"
        />
      </div>
    );
  };
}

function detailsComponent(
  extensionId: string,
  contribution: string,
  title: string,
  tab: boolean,
  look: { heading: boolean; startHidden: boolean } = { heading: true, startHidden: false },
): ComponentType<DetailsSectionProps> {
  return function ExtensionDetails({ clusterId, objectRef, obj }: DetailsSectionProps) {
    // `ui.setHidden` (ADR-0161): a section with nothing to show hides, title included; the frame keeps running. With
    // `startHidden` (#406) it waits hidden until the frame shows it.
    const [hidden, setHidden] = useState(look.startHidden);
    // The frame's blocks in Sextant's memory of details sections (#416): Expand all and Collapse all reach them too.
    const bank = useDetailsDisclosureBank(contribution);
    const frame = (
      <ExtensionFrame
        extensionId={extensionId}
        view={VIEW.details}
        contribution={contribution}
        title={title}
        clusterId={clusterId}
        selection={[objectRef]}
        resourceVersion={typeof obj?.metadata?.resourceVersion === "string" ? obj.metadata.resourceVersion : null}
        uid={typeof obj?.metadata?.uid === "string" ? obj.metadata.uid : null}
        blocks={!tab && bank?.ready ? { choices: bank.blocks, setOpen: bank.setOpen } : null}
        autoHeight={!tab}
        className={tab ? "ext-frame--tab" : "ext-frame--section"}
        onHidden={tab ? undefined : setHidden}
      />
    );
    if (tab) return frame;
    // A hidden section stays laid out, out of sight and out of reach (`data-waiting`, `inert`, `aria-hidden`), never
    // `display: none`: WebKitGTK fails the script of a frame loaded in a `display: none` iframe ("Script error."), so a
    // `startHidden` section could never show itself (#406).
    return (
      <div
        className="ext-section"
        data-waiting={hidden ? "" : undefined}
        aria-hidden={hidden ? true : undefined}
        inert={hidden}
        role={look.heading ? undefined : "group"}
        aria-label={look.heading ? undefined : title}
      >
        {look.heading && <h3 className="ext-section__title">{title}</h3>}
        {frame}
      </div>
    );
  };
}

/**
 * A details section that is Sextant's own certificate view of the Secret the object names at `path`, in its namespace
 * (ADR-0167 amendment): no frame; nothing of the Secret reaches the extension. Nothing where the object names none.
 */
function certificateComponent(path: string, title: string): ComponentType<DetailsSectionProps> {
  return function ExtensionCertificate({ clusterId, obj }: DetailsSectionProps) {
    const name = obj ? valueAt(obj, path) : undefined;
    const namespace = obj?.metadata?.namespace;
    const View = certificateView();
    if (!View || typeof name !== "string" || name.trim() === "" || typeof namespace !== "string" || namespace === "") return null;
    return (
      <DetailsBlock id="certificate" title={title}>
        <View clusterId={clusterId} namespace={namespace} name={name} />
      </DetailsBlock>
    );
  };
}

function openActionWindow(
  extensionId: string,
  contribution: string,
  title: string,
  ctx: Pick<ActionContext, "clusterId" | "refs" | "openDialog">,
): void {
  const windows = openWindows.get(extensionId) ?? new Set<() => void>();
  openWindows.set(extensionId, windows);
  let tracked = () => {};
  const close = ctx.openDialog((done) => {
    const finish = () => {
      windows.delete(tracked);
      done();
    };
    return (
      <Dialog open title={title} onClose={finish}>
        <ExtensionFrame
          extensionId={extensionId}
          view={VIEW.action}
          contribution={contribution}
          title={title}
          clusterId={ctx.clusterId}
          selection={ctx.refs}
          onClose={(failed) => {
            finish();
            if (failed !== undefined) reportActionFailure(title, failed);
          }}
          className="ext-frame--action"
        />
      </Dialog>
    );
  });
  tracked = () => {
    windows.delete(tracked);
    close();
  };
  windows.add(tracked);
}

interface DockPayload {
  extensionId: string;
  contribution: string;
  title: string;
}

function DockTabFrame({ tab }: DockTabProps) {
  const clusterId = useAppStore((s) => s.activeClusterId);
  const payload = tab.payload as DockPayload;
  return (
    <ExtensionFrame
      extensionId={payload.extensionId}
      view={VIEW.dock}
      contribution={payload.contribution}
      title={payload.title}
      clusterId={clusterId}
      onClose={() => useAppStore.getState().closeDockTab(tab.id)}
      className="ext-frame--dock"
    />
  );
}
