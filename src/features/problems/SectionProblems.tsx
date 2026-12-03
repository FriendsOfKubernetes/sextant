// "Problems" in a section of its own: the problems behind the counter on the section's header (the Gateway API section,
// an extension's section), listed as the problems screen lists them — by namespace, each a link to its details,
// following the namespace filter. The entry shows only while the section has another entry (`PageDef.companion`), so it
// never brings up the section of a tool the cluster does not run.
import { useMemo, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ErrorState, LoadingIndicator } from "../../components";
import { registerPage, unregisterPage, type PageProps } from "../../layout/pages";
import { NamespaceFilter, useSelectedNamespaces } from "../namespaces";
import { filterProblems, groupProblems } from "./group";
import { useCategoriesOn, useClusterProblems } from "./hooks";
import type { Problem, ProblemCategory } from "./model";
import { ProblemRow } from "./ProblemsPage";
import "./problems.css";

/** After every other entry of the section. */
const ORDER = 100_000;

export interface SectionProblemsDef {
  /** The page id (the store's `view`). */
  id: string;
  section: string;
  /** The categories behind the section's counter; opt-in ones count only while on. */
  categories: readonly ProblemCategory[];
  /** Only the problems of these rule groups (an extension's `sectionBadges[].rules`); empty: every problem. */
  rules?: readonly string[];
  /** The page heading's name of the section ("Gateway API", an extension's title). */
  title: (t: TFunction) => string;
}

/** Registers the "Problems" entry of a section; returns a function that removes it. */
export function registerSectionProblems(def: SectionProblemsDef): () => void {
  registerPage({
    id: def.id,
    section: def.section,
    order: ORDER,
    labelKey: "problems:sidebar",
    icon: "warning",
    companion: true,
    Component: sectionProblemsPage(def),
  });
  return () => unregisterPage(def.id);
}

function sectionProblemsPage(def: SectionProblemsDef): ComponentType<PageProps> {
  return function SectionProblemsPage({ clusterId }: PageProps) {
    const { t } = useTranslation();
    const namespaces = useSelectedNamespaces(clusterId);
    const categories = useCategoriesOn(def.categories);
    const { sources, active, loading } = useClusterProblems(clusterId, categories);
    const rules = def.rules ?? [];
    const named = useMemo(
      () => (rules.length === 0 ? active : active.filter((p) => rules.includes(p.group ?? ""))),
      [active, rules],
    );
    const shown = filterProblems(named, { namespaces: namespaces ?? null, newSince: null });
    // One list per namespace, whatever the category (an extension's main and own categories).
    const byNamespace = new Map<string | null, Problem[]>();
    for (const group of groupProblems(shown)) {
      for (const ns of group.namespaces) byNamespace.set(ns.namespace ?? null, [...(byNamespace.get(ns.namespace ?? null) ?? []), ...ns.problems]);
    }
    const namespacesShown = [...byNamespace.keys()].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));
    const failed = sources.filter((s) => s.status === "error");
    return (
      <div className="problems">
        <h2 className="problems__title">{t("problems:sectionTitle", { title: def.title(t) })}</h2>
        <div className="problems__toolbar">
          <NamespaceFilter clusterId={clusterId} />
          <span className="problems__total" role="status">
            {t("problems:total", { count: shown.length })}
          </span>
        </div>
        {failed.map((s) => (
          <ErrorState
            key={s.key}
            className="problems__error"
            title={t("problems:sourceFailed", { kind: s.def.kind.kind })}
            error={s.error!}
          />
        ))}
        {namespacesShown.length === 0 ? (
          loading ? (
            <LoadingIndicator className="problems__loading" text={t("problems:loading")} />
          ) : (
            <p className="problems__empty">{t("problems:none")}</p>
          )
        ) : (
          namespacesShown.map((namespace) => (
            <section key={namespace ?? ""} className="problems__ns" aria-label={namespace ?? t("problems:clusterWide")}>
              <h3 className="problems__ns-name">{namespace ?? t("problems:clusterWide")}</h3>
              <ul className="problems__list">
                {byNamespace.get(namespace)!.map((p) => (
                  <ProblemRow key={`${p.category}|${p.key}`} problem={p} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    );
  };
}
