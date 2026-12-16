import { useEffect, useState } from "react";
import { History, Layers, Loader2, Monitor, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { renderAnnotatedImage } from "../lib/annotatedImage";
import { formatDateTime, LANGUAGE_LABELS } from "../lib/files";
import { markersFor, readSpecComponents } from "../lib/specComponents";
import type { DocKind, HistoryEntry, HistorySummary } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptyPanel, ExportButtons } from "./ResultCard";
import { useToast } from "./Toasts";

type Filter = "all" | DocKind;

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Tous" },
  { id: "context", label: "Contextes" },
  { id: "spec", label: "Spécifications" },
];

const KIND_LABELS: Record<DocKind, string> = { context: "Contexte", spec: "Spécification" };

/** The document of an entry as exported: the spec's screenshot gets its numbered badges. */
async function exportedDocument(id: string) {
  const entry = await api.historyEntry(id);
  const { result, image, imageMarkers } = entry.document;
  const language = result.language ?? entry.language;
  if (!image) return { markdown: result.markdown, language, image: null, exportImage: null };
  const components = readSpecComponents(result.markdown);
  const exportImage = await renderAnnotatedImage(image, markersFor(imageMarkers, components), components);
  return { markdown: result.markdown, language, image, exportImage };
}

function entryMeta(entry: HistorySummary): string {
  return [
    KIND_LABELS[entry.kind],
    `Généré le ${formatDateTime(entry.generated_at)}`,
    entry.updated_at !== entry.created_at && `modifié le ${formatDateTime(entry.updated_at)}`,
    entry.languages.map((language) => LANGUAGE_LABELS[language]).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function HistoryPage({ openIds, onOpen }: { openIds: string[]; onOpen: (entry: HistoryEntry) => void }) {
  const toast = useToast();
  const [entries, setEntries] = useState<HistorySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [opening, setOpening] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<HistorySummary | null>(null);

  useEffect(() => {
    api
      .history()
      .then(setEntries)
      .catch((loadError: Error) => setError(loadError.message));
  }, []);

  const open = async (id: string) => {
    setOpening(id);
    try {
      onOpen(await api.historyEntry(id));
    } catch (openError) {
      toast("error", (openError as Error).message);
      setOpening(null);
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    const removed = toDelete;
    setToDelete(null);
    try {
      await api.deleteHistory(removed.id);
    } catch (deleteError) {
      // Already gone: it leaves the list all the same.
      if (!(deleteError as Error).message.includes("plus dans l’historique")) {
        toast("error", (deleteError as Error).message);
        return;
      }
    }
    setEntries((current) => current?.filter((entry) => entry.id !== removed.id) ?? null);
    toast("success", "Document supprimé de l’historique.");
  };

  const shown = entries?.filter((entry) => filter === "all" || entry.kind === filter) ?? [];
  const count = (id: Filter) => entries?.filter((entry) => id === "all" || entry.kind === id).length ?? 0;

  return (
    <main className="mx-auto w-full max-w-[1240px] px-4 pb-16 pt-10 sm:px-8">
      <div className="nn-page-head mb-8">
        <div>
          <h1 className="nn-page-title">Historique</h1>
          <p className="nn-page-subtitle">Contextes et spécifications générés sur ce poste, avec leurs modifications.</p>
        </div>
      </div>

      <ConfirmDialog open={toDelete !== null} title="Supprimer ce document ?" confirmLabel="Supprimer" onConfirm={remove} onCancel={() => setToDelete(null)}>
        <p>« {toDelete?.title} » sera retiré de l’historique. Cette action est irréversible.</p>
      </ConfirmDialog>

      {error ? (
        <p className="rounded-lg bg-danger-soft p-4 text-sm text-danger-text">Historique illisible : {error}</p>
      ) : entries === null ? (
        <p className="flex items-center gap-2 text-sm text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Chargement…
        </p>
      ) : !entries.length ? (
        <EmptyPanel icon={<History className="h-[30px] w-[30px]" strokeWidth={1.6} />} title="Aucun document pour le moment">
          <p className="max-w-[440px] text-[15px] leading-relaxed text-ink-muted">Chaque contexte ou spécification généré s’ajoute ici.</p>
        </EmptyPanel>
      ) : (
        <>
          <div role="tablist" aria-label="Type de document" className="mb-5 inline-flex flex-wrap rounded-lg bg-surface-3 p-1">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === filter}
                onClick={() => setFilter(item.id)}
                className={`min-h-[36px] rounded-md px-4 text-sm font-medium transition ${
                  item.id === filter ? "bg-navy text-white" : "text-ink-body hover:text-ink"
                }`}
              >
                {item.label} <span className={item.id === filter ? "opacity-80" : "text-ink-subtle"}>{count(item.id)}</span>
              </button>
            ))}
          </div>

          {shown.length ? (
            <ul className="rounded-xl border border-line bg-surface">
              {shown.map((entry) => {
                const isOpen = openIds.includes(entry.id);
                return (
                  <li key={entry.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line px-5 py-4 last:border-b-0">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-ink" aria-hidden>
                      {entry.kind === "context" ? <Layers className="h-5 w-5" strokeWidth={1.8} /> : <Monitor className="h-5 w-5" strokeWidth={1.8} />}
                    </span>
                    <div className="min-w-0 flex-[1_1_320px]">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="break-words text-[16px] font-semibold text-ink">{entry.title || KIND_LABELS[entry.kind]}</span>
                        {isOpen && <span className="rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-text">Ouvert</span>}
                      </p>
                      <p className="mt-0.5 text-[13px] text-ink-muted">{entryMeta(entry)}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button type="button" className="nn-btn nn-btn-secondary" disabled={opening !== null} onClick={() => open(entry.id)}>
                        {opening === entry.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                        Ouvrir
                      </button>
                      <ExportButtons secondary kind={entry.kind} load={() => exportedDocument(entry.id)} />
                      <button
                        type="button"
                        className="nn-icon-btn"
                        aria-label={`Supprimer « ${entry.title} »`}
                        title="Supprimer"
                        onClick={() => setToDelete(entry)}
                      >
                        <Trash2 className="h-[18px] w-[18px]" aria-hidden />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-ink-muted">Aucun document de ce type.</p>
          )}
        </>
      )}
    </main>
  );
}
