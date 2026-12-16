import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, History, Loader2, Settings } from "lucide-react";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ContextPage, type ContextState } from "./components/ContextPage";
import { HistoryPage } from "./components/HistoryPage";
import { HomePage } from "./components/HomePage";
import { MarkdownPage, type MarkdownState, type SourceFile } from "./components/MarkdownPage";
import { SettingsPage } from "./components/SettingsPage";
import { SpecPage, type SpecState } from "./components/SpecPage";
import { ThemeToggle } from "./components/ThemeToggle";
import logoApp from "./assets/specgen.svg";
import { ToastProvider, useToast } from "./components/Toasts";
import { api } from "./lib/api";
import type { ContextResult, Health, HistoryEntry, LoadedFile, MarkdownDoc, Page, SpecResult } from "./lib/types";
import { useHistorySync } from "./lib/history";
import { cleanGeneratedMarkdown } from "./lib/files";
import { usePersistentState } from "./lib/usePersistentState";

const INITIAL_MARKDOWN: MarkdownState = { docs: [], activeDocId: null };
const INITIAL_CONTEXT: ContextState = { markdownFiles: [], jsonFiles: [], language: "fr", result: null };
const INITIAL_SPEC: SpecState = { importedContext: null, specJson: null, image: null, language: "fr", result: null };

export default function App() {
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}

function Workspace() {
  const toast = useToast();
  const [page, setPage] = usePersistentState<Page>("page", "home");
  const [markdown, setMarkdown] = usePersistentState<MarkdownState>("markdown", INITIAL_MARKDOWN);
  const [context, setContext] = usePersistentState<ContextState>("context", INITIAL_CONTEXT);
  const [spec, setSpec] = usePersistentState<SpecState>("spec", INITIAL_SPEC);
  const [componentLibrary, setComponentLibrary] = usePersistentState<LoadedFile | null>("componentLibrary", null);
  const [settingsDismissed, setSettingsDismissed] = usePersistentState("settingsDismissed", false);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  // Changing the key remounts the pages, which drops their in-memory state (e.g. files waiting for conversion).
  const [resetKey, setResetKey] = useState(0);
  // Kept here rather than in the pages, so that a generation still shows as running after a change of tab.
  const [generating, setGenerating] = useState<{ context: boolean; spec: boolean }>({ context: false, spec: false });
  // Files added on the conversion page: in memory only (a File cannot be saved), but kept across tabs.
  const [markdownSources, setMarkdownSources] = useState<SourceFile[]>([]);
  const [converting, setConverting] = useState(false);
  const setContextGenerating = useCallback((busy: boolean) => setGenerating((current) => ({ ...current, context: busy })), []);
  const setSpecGenerating = useCallback((busy: boolean) => setGenerating((current) => ({ ...current, spec: busy })), []);
  // Height of the app bar and of the warning banner, for the sticky source panel of the pages.
  const chromeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = chromeRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => document.documentElement.style.setProperty("--chrome-h", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const refreshHealth = useCallback(async () => {
    const loaded = await api.health();
    setHealth(loaded);
    return loaded;
  }, []);

  useEffect(() => {
    refreshHealth()
      .then((loaded) => {
        // First launch: open the settings screen until it is configured or postponed.
        if (!loaded.configured && !settingsDismissed) setPage("settings");
      })
      .catch(() => setHealthError(true));
    // Only on startup.
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [page]);

  // Documents saved before the backend cleanup may still be wrapped in ```markdown or contain <br> tags.
  useEffect(() => {
    setContext((current) =>
      current.result && cleanGeneratedMarkdown(current.result.markdown, current.language) !== current.result.markdown
        ? { ...current, result: { ...current.result, markdown: cleanGeneratedMarkdown(current.result.markdown, current.language) } }
        : current,
    );
    setSpec((current) =>
      current.result && cleanGeneratedMarkdown(current.result.markdown, current.language) !== current.result.markdown
        ? { ...current, result: { ...current.result, markdown: cleanGeneratedMarkdown(current.result.markdown, current.language) } }
        : current,
    );
  }, [setContext, setSpec]);

  const updateMarkdown = useCallback((patch: Partial<MarkdownState>) => setMarkdown((current) => ({ ...current, ...patch })), [setMarkdown]);
  const updateContext = useCallback((patch: Partial<ContextState>) => setContext((current) => ({ ...current, ...patch })), [setContext]);
  const updateSpec = useCallback((patch: Partial<SpecState>) => setSpec((current) => ({ ...current, ...patch })), [setSpec]);

  // Each generated document goes into the history, which then follows its edits and translations.
  useHistorySync("context", context.result, context.language, (historyId) =>
    setContext((current) => (current.result && !current.result.historyId ? { ...current, result: { ...current.result, historyId } } : current)),
  );
  useHistorySync(
    "spec",
    spec.result,
    spec.language,
    (historyId) => setSpec((current) => (current.result && !current.result.historyId ? { ...current, result: { ...current.result, historyId } } : current)),
    { image: spec.image, imageMarkers: spec.imageMarkers },
  );

  /** A document of the history replaces the one on screen, which stays one click away (« Restaurer la version précédente »). */
  const openFromHistory = (entry: HistoryEntry) => {
    const { result, image, imageMarkers } = entry.document;
    if (entry.kind === "context") {
      setContext((current) => ({
        ...current,
        result: { ...(result as ContextResult), historyId: entry.id },
        previousResult: current.result?.historyId === entry.id ? current.previousResult : current.result,
      }));
      setPage("context");
    } else {
      setSpec((current) => ({
        ...current,
        result: { ...(result as SpecResult), historyId: entry.id },
        previousResult: current.result?.historyId === entry.id ? current.previousResult : current.result,
        image: image ?? null,
        imageMarkers: imageMarkers ?? [],
      }));
      setPage("spec");
    }
  };

  const llmReady = Boolean(health?.configured);
  const generatedContext = context.result?.markdown ?? "";

  const tabs: { id: Page; label: string; done?: boolean; busy?: boolean }[] = [
    { id: "home", label: "Accueil" },
    { id: "markdown", label: "Convertir en Markdown", done: markdown.docs.length > 0, busy: converting },
    { id: "context", label: "Créer un contexte", done: Boolean(generatedContext), busy: generating.context },
    { id: "spec", label: "Générer une spécification", done: Boolean(spec.result), busy: generating.spec },
  ];

  const hasWork =
    markdown.docs.length > 0 ||
    markdownSources.length > 0 ||
    context.markdownFiles.length > 0 ||
    context.jsonFiles.length > 0 ||
    Boolean(context.result) ||
    Boolean(spec.importedContext || spec.specJson || spec.image || spec.result) ||
    Boolean(componentLibrary);

  const resetWorkspace = () => {
    setMarkdown(INITIAL_MARKDOWN);
    setContext(INITIAL_CONTEXT);
    setSpec(INITIAL_SPEC);
    setComponentLibrary(null);
    setMarkdownSources([]);
    setResetKey((current) => current + 1);
    setConfirmReset(false);
    if (page !== "settings") setPage("home");
    toast("success", "Tout a été effacé.");
  };

  const useDocsInContext = (docs: MarkdownDoc[]) => {
    const existing = new Set(context.markdownFiles.map((file) => file.name));
    const added: LoadedFile[] = docs
      .filter((doc) => !existing.has(doc.name))
      .map((doc) => ({ name: doc.name, size: new Blob([doc.markdown]).size, content: doc.markdown, origin: "conversion" }));
    updateContext({ markdownFiles: [...context.markdownFiles, ...added] });
    setPage("context");
    toast("success", added.length ? `${added.length} document(s) ajouté(s) aux sources du contexte.` : "Ces documents sont déjà dans les sources du contexte.");
  };

  return (
    <div className="min-h-screen">
      <div ref={chromeRef} className="z-40 lg:sticky lg:top-0">
      <header className="nn-appbar">
        <a
          href="#"
          className="nn-appbar-brand"
          onClick={(event) => {
            event.preventDefault();
            setPage("home");
          }}
        >
          <img className="nn-appbar-icon" src={logoApp} alt="" />
          SpecGen
        </a>
        <nav aria-label="Navigation principale" className="nn-appbar-nav">
          {tabs.map((tab) => {
            const active = page === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPage(tab.id)}
                aria-current={active ? "page" : undefined}
                className={`nn-appbar-tab gap-2 ${active ? "is-active" : ""}`}
              >
                {tab.busy ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin text-accent" aria-label={tab.id === "markdown" ? "Conversion en cours" : "Génération en cours"} />
                ) : tab.done && (
                  <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-success" aria-label="Terminé">
                    <Check className="h-[11px] w-[11px] text-surface" strokeWidth={3.5} aria-hidden />
                  </span>
                )}
                {tab.label}
              </button>
            );
          })}
        </nav>
        <div className="nn-appbar-tools">
          {health && (
            <button
              type="button"
              onClick={() => setPage("settings")}
              aria-label={`${llmReady ? "LLM connecté" : "Mode aperçu"} : paramètres de connexion`}
              title={llmReady ? `Modèle : ${health.model}` : "Configurer la connexion"}
              className={`flex min-h-[32px] items-center gap-2 rounded-full px-3 text-[13px] font-medium transition hover:opacity-90 ${
                llmReady ? "bg-success-soft text-success-text" : "bg-warning-soft text-warning-text"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${llmReady ? "bg-success" : "bg-warning"}`} />
              <span className="hidden sm:inline">{llmReady ? "LLM connecté" : "Mode aperçu"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPage("history")}
            aria-label="Historique"
            aria-current={page === "history" ? "page" : undefined}
            title="Historique"
            className={`nn-icon-btn ${page === "history" ? "bg-accent-soft text-accent-ink" : ""}`}
          >
            <History className="h-[19px] w-[19px]" aria-hidden />
          </button>
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setPage("settings")}
            aria-label="Paramètres"
            aria-current={page === "settings" ? "page" : undefined}
            title="Paramètres"
            className={`nn-icon-btn ${page === "settings" ? "bg-accent-soft text-accent-ink" : ""}`}
          >
            <Settings className="h-[19px] w-[19px]" aria-hidden />
          </button>
        </div>
      </header>

      {(healthError || (health && !llmReady)) && page !== "settings" && (
        <div className="border-b border-warning-line bg-warning-soft">
          <p className="flex items-center gap-2 px-4 py-2 text-sm text-warning-text sm:px-7">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            {healthError
              ? "Le serveur Python est injoignable. Vérifiez qu’il est bien démarré."
              : "Génération désactivée : la connexion au service IA n’est pas configurée. La conversion Markdown reste disponible."}
            {!healthError && (
              <button type="button" className="ml-1 font-medium underline" onClick={() => setPage("settings")}>
                Configurer
              </button>
            )}
          </p>
        </div>
      )}
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="Tout effacer ?"
        confirmLabel="Tout effacer"
        onConfirm={resetWorkspace}
        onCancel={() => setConfirmReset(false)}
      >
        <p>
          Les fichiers importés, les Markdown convertis, le contexte, la spécification et leurs modifications seront supprimés de ce poste. Cette action est
          irréversible : téléchargez d’abord ce que vous voulez garder.
        </p>
        <p className="mt-2">L’historique et les paramètres de connexion au service IA sont conservés.</p>
      </ConfirmDialog>

      <div key={resetKey}>
      {page === "home" && <HomePage onNavigate={setPage} onReset={() => setConfirmReset(true)} canReset={hasWork} />}
      {page === "history" && (
        <HistoryPage openIds={[context.result?.historyId, spec.result?.historyId].filter((id): id is string => Boolean(id))} onOpen={openFromHistory} />
      )}
      {page === "settings" && (
        <SettingsPage
          onSaved={(_settings, firstSetup) => {
            refreshHealth().catch(() => setHealthError(true));
            if (firstSetup) {
              toast("success", "Connexion configurée : la génération est activée.");
              setPage("home");
            }
          }}
          onLater={() => {
            setSettingsDismissed(true);
            setPage("home");
          }}
        />
      )}
      {page === "markdown" && (
        <MarkdownPage
          state={markdown}
          update={updateMarkdown}
          sources={markdownSources}
          setSources={setMarkdownSources}
          isConverting={converting}
          setIsConverting={setConverting}
          onUseInContext={useDocsInContext}
        />
      )}
      {page === "context" && (
        <ContextPage
          state={context}
          update={updateContext}
          componentLibrary={componentLibrary}
          onComponentLibraryChange={setComponentLibrary}
          llmReady={llmReady}
          isGenerating={generating.context}
          onGeneratingChange={setContextGenerating}
          onUseInSpec={() => {
            updateSpec({ importedContext: null });
            setPage("spec");
          }}
        />
      )}
      {page === "spec" && (
        <SpecPage
          state={spec}
          update={updateSpec}
          generatedContext={generatedContext}
          componentLibrary={componentLibrary}
          onComponentLibraryChange={setComponentLibrary}
          llmReady={llmReady}
          isGenerating={generating.spec}
          onGeneratingChange={setSpecGenerating}
          onGoToContext={() => setPage("context")}
        />
      )}
      </div>
    </div>
  );
}
