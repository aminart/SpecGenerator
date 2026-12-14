import { useMemo, useState } from "react";
import { FileText, Info, Layers, Monitor, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { documentTitle, formatSize, readImageFile, readJsonFile, readTextFile, textHash } from "../lib/files";
import type { FeatureImage, ImageMarker, Language, LoadedFile, SpecResult } from "../lib/types";
import { addSpecComponent, markersFor, readSpecComponents, removeSpecComponent } from "../lib/specComponents";
import { renderAnnotatedImage } from "../lib/annotatedImage";
import { FeatureImageBlock, locateWithModel } from "./ImageAnnotation";
import { ModelField } from "./ModelField";
import { AddFileButton, Field, FileChip, FileLink, LanguageField, LargeDropzone } from "./fields";
import { GenerateFooter, PageLayout } from "./Layout";
import { DocumentView, EditToggle } from "./DocumentEditor";
import {
  documentMeta,
  editedResult,
  EmptyPanel,
  ExportButtons,
  isReworked,
  ProgressPanel,
  RegenerateConfirm,
  RestorePreviousButton,
  ResultCard,
  WarningsPanel,
} from "./ResultCard";
import { ComponentLibraryField, JsonIcon } from "./shared";
import { LanguageVersions, switchLanguage, TranslateButton } from "./TranslateButton";
import { useToast } from "./Toasts";

export interface SpecState {
  /** A Markdown context imported on this page; when null, the generated context is used. */
  importedContext: LoadedFile | null;
  specJson: LoadedFile | null;
  image: FeatureImage | null;
  /** Numbers of the components table placed on the image; they go with the image, whatever the language shown. */
  imageMarkers?: ImageMarker[];
  language: Language;
  result: SpecResult | null;
  /** The document replaced by the last generation, to go back to it. */
  previousResult?: SpecResult | null;
}

export function SpecPage({
  state,
  update,
  generatedContext,
  componentLibrary,
  onComponentLibraryChange,
  llmReady,
  isGenerating,
  onGeneratingChange: setIsGenerating,
  onGoToContext,
}: {
  state: SpecState;
  update: (patch: Partial<SpecState>) => void;
  generatedContext: string;
  componentLibrary: LoadedFile | null;
  onComponentLibraryChange: (file: LoadedFile | null) => void;
  llmReady: boolean;
  isGenerating: boolean;
  onGeneratingChange: (busy: boolean) => void;
  onGoToContext: () => void;
}) {
  const toast = useToast();
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [editing, setEditing] = useState(false);
  const [translating, setTranslating] = useState(false);
  const result = state.result;
  // The document keeps its own language once translated; the form field is for the next generation.
  const docLanguage = result?.language ?? state.language;
  const usesGeneratedContext = !state.importedContext && Boolean(generatedContext);
  const businessContext = state.importedContext ? String(state.importedContext.content) : generatedContext;

  // Specs generated before this check have no fingerprint: nothing to compare with.
  const contextChanged = Boolean(result?.contextHash) && result?.contextHash !== textHash(businessContext);
  const requestGenerate = () => (isReworked(result) ? setConfirmRegenerate(true) : handleGenerate());

  const components = useMemo(() => readSpecComponents(result?.markdown ?? ""), [result?.markdown]);
  const markers = markersFor(state.imageMarkers, components);
  const setImage = (image: FeatureImage | null) => update({ image, imageMarkers: [] });

  /** With a model that reads images, the numbers are placed as soon as the spec is generated. */
  const autoPlaceNumbers = async (markdown: string, image: FeatureImage) => {
    const found = readSpecComponents(markdown);
    if (!found.length) return;
    try {
      const health = await api.health();
      if (!health.vision) return;
      const located = await locateWithModel(image, found, []);
      if (!located.found) return;
      update({ imageMarkers: located.markers });
      toast("info", `${located.found} numéro${located.found > 1 ? "s" : ""} de composant placé${located.found > 1 ? "s" : ""} sur l’image par l’IA : vérifiez-les avec « Modifier les numéros ».`);
    } catch (error) {
      toast("error", `Numéros non placés sur l’image : ${(error as Error).message}`);
    }
  };

  const importContext = async ([file]: File[]) => update({ importedContext: await readTextFile(file) });

  const handleGenerate = async () => {
    setConfirmRegenerate(false);
    setIsGenerating(true);
    const replaced = state.result;
    try {
      const generated = await api.generateSpec({
        business_context: businessContext,
        spec_json: state.specJson?.content,
        component_library: componentLibrary?.content ?? null,
        language: state.language,
      });
      update({
        result: { ...generated, generatedAt: new Date().toISOString(), language: state.language, contextHash: textHash(businessContext) },
        previousResult: replaced,
      });
      setEditing(false);
      if (state.image) void autoPlaceNumbers(generated.markdown, state.image);
      const warningCount = generated.warnings?.length ?? 0;
      toast(
        warningCount ? "info" : "success",
        warningCount
          ? `Spécification générée en ${generated.timings.total} s, avec ${warningCount} point${warningCount > 1 ? "s" : ""} à vérifier.`
          : `Spécification générée en ${generated.timings.total} s.`,
      );
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setIsGenerating(false);
    }
  };

  const restorePrevious = () => {
    if (!state.previousResult) return;
    setEditing(false);
    // Swapped, so that the user can go back and forth between the two versions.
    update({ result: state.previousResult, previousResult: state.result });
  };

  return (
    <PageLayout
      title="Générer une spécification"
      description="Sélectionnez les sources. Le JSON écran / composant est requis."
      fields={
        <>
          <Field label="Contexte projet">
            {usesGeneratedContext ? (
              <>
                <FileChip
                  highlighted
                  icon={<Layers className="h-[22px] w-[22px]" strokeWidth={1.8} />}
                  name={documentTitle(generatedContext, "Document de contexte")}
                  detail="Contexte généré à l’étape « Créer un contexte » · utilisé automatiquement"
                  action={
                    <button type="button" className="text-[13px] font-medium text-accent hover:text-accent-ink" onClick={onGoToContext}>
                      Voir
                    </button>
                  }
                />
                <span className="text-[13px] text-ink-muted">
                  Ou{" "}
                  <FileLink accept=".md,.markdown" onFiles={importContext}>
                    importer un autre contexte (.md)
                  </FileLink>
                </span>
              </>
            ) : state.importedContext ? (
              <>
                <FileChip
                  icon={<FileText className="h-[22px] w-[22px]" strokeWidth={1.8} />}
                  name={state.importedContext.name}
                  detail={`Contexte importé · ${formatSize(state.importedContext.size)}`}
                  onRemove={() => update({ importedContext: null })}
                />
                {generatedContext && (
                  <button type="button" className="self-start text-[13px] font-medium text-accent underline" onClick={() => update({ importedContext: null })}>
                    Revenir au contexte généré
                  </button>
                )}
              </>
            ) : (
              <>
                <AddFileButton label="Importer un contexte (.md)" accept=".md,.markdown" onFiles={importContext} />
                <p className="hint">
                  Ou{" "}
                  <button type="button" className="font-medium text-accent underline" onClick={onGoToContext}>
                    générez-le
                  </button>{" "}
                  à l’étape « Créer un contexte ».
                </p>
              </>
            )}
          </Field>

          <Field label="JSON écran / composant">
            {state.specJson ? (
              <FileChip icon={<JsonIcon />} name={state.specJson.name} detail={formatSize(state.specJson.size)} onRemove={() => update({ specJson: null })} />
            ) : (
              <LargeDropzone
                accept=".json"
                formats="JSON · 200 Mo max"
                onFiles={async ([file]) => {
                  try {
                    update({ specJson: await readJsonFile(file) });
                  } catch (error) {
                    toast("error", (error as Error).message);
                  }
                }}
              />
            )}
          </Field>

          <Field
            label="Image d’illustration"
            optional
            hint="Insérée dans le document et les exports, avec les numéros des composants que vous y placez. L’IA ne la lit que pour placer ces numéros, et seulement si le modèle lit les images."
          >
            {state.image ? (
              <div className="relative flex h-[150px] items-center justify-center overflow-hidden rounded-lg border border-line-strong bg-surface-2">
                <img src={`data:${state.image.mime};base64,${state.image.base64}`} alt={state.image.name} className="h-full w-full object-contain" />
                <span className="absolute bottom-2 left-2.5 max-w-[70%] truncate rounded bg-surface px-1.5 text-xs text-ink-muted">{state.image.name}</span>
                <button
                  type="button"
                  onClick={() => setImage(null)}
                  className="absolute right-2 top-2 min-h-[32px] rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-3"
                >
                  Retirer
                </button>
              </div>
            ) : (
              <AddFileButton
                label="Ajouter une image (PNG, JPEG, WEBP)"
                accept=".png,.jpg,.jpeg,.webp"
                onFiles={async ([file]) => {
                  try {
                    setImage(await readImageFile(file));
                  } catch (error) {
                    toast("error", (error as Error).message);
                  }
                }}
              />
            )}
          </Field>

          <ComponentLibraryField file={componentLibrary} onChange={onComponentLibraryChange} sharedWith="Créer un contexte" />

          <LanguageField value={state.language} onChange={(language) => update({ language })} />

          <ModelField />
        </>
      }
      footer={
        <GenerateFooter
          label={result ? "Régénérer la spécification" : "Générer la spécification"}
          busyLabel="Génération en cours…"
          isBusy={isGenerating}
          disabledReason={!llmReady ? "Configuration LLM incomplète : génération désactivée." : !state.specJson ? "Ajoutez le JSON écran / composant pour continuer." : null}
          note={businessContext.trim() ? null : "Sans contexte projet, la spécification sera moins précise."}
          onClick={requestGenerate}
        />
      }
    >
      <RegenerateConfirm open={confirmRegenerate} what="la spécification" onConfirm={handleGenerate} onCancel={() => setConfirmRegenerate(false)} />
      {isGenerating ? (
        <ProgressPanel keepsRunning title="Génération de la spécification" steps={["Lecture des sources", "Analyse de la structure JSON", "Rédaction par l’IA", "Mise en forme du document"]} />
      ) : result ? (
        <ResultCard
          eyebrow={docLanguage === "en" ? "Detailed UX / HMI specification" : "Spécification UX / HMI détaillée"}
          title={documentTitle(result.markdown, docLanguage === "en" ? "UX / HMI Specification" : "Spécification UX / HMI")}
          meta={documentMeta(result, docLanguage)}
          metaAction={state.previousResult ? <RestorePreviousButton onRestore={restorePrevious} /> : undefined}
          actions={
            <>
              <LanguageVersions
                result={result}
                language={docLanguage}
                disabled={editing || translating}
                onSwitch={(target) => update({ result: switchLanguage(result, docLanguage, target) })}
              />
              <EditToggle editing={editing} disabled={translating} onToggle={() => setEditing(!editing)} />
              <TranslateButton
                kind="spec"
                result={result}
                language={docLanguage}
                disabled={editing}
                disabledReason={!llmReady ? "Configuration LLM incomplète : traduction désactivée." : null}
                onBusyChange={setTranslating}
                onTranslated={(translated) => update({ result: translated })}
              />
              <ExportButtons
                kind="spec"
                markdown={result.markdown}
                language={docLanguage}
                image={state.image}
                prepareImage={async () => (state.image ? renderAnnotatedImage(state.image, markers, components) : null)}
              />
            </>
          }
        >
          {contextChanged && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-line-strong bg-navy-softer p-3 text-sm text-ink-body" role="status">
              <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden />
              <p className="min-w-0 flex-[1_1_300px]">
                Le contexte projet a changé depuis cette génération (nouvelle génération, modification, traduction ou autre fichier importé). La
                spécification ne le reflète peut-être plus.
              </p>
              <button type="button" className="btn-soft min-h-[36px] px-3" disabled={!llmReady || isGenerating || !state.specJson} onClick={requestGenerate}>
                <RefreshCw className="h-4 w-4" aria-hidden /> Régénérer
              </button>
            </div>
          )}
          <WarningsPanel
            warnings={result.warnings}
            markdown={result.markdown}
            resolved={result.resolvedWarnings}
            onResolvedChange={(resolvedWarnings) => update({ result: { ...result, resolvedWarnings } })}
          />
          {translating && (
            <p className="mb-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink-muted" aria-live="polite">
              Traduction en cours, section par section : de 30 s à quelques minutes selon la longueur du document.
            </p>
          )}
          <DocumentView
            markdown={result.markdown}
            originalMarkdown={result.originalMarkdown}
            editing={editing}
            onChange={(markdown) => update({ result: editedResult(result, markdown) })}
            image={state.image}
            imageAlt={documentTitle(result.markdown, "Feature")}
            imageSlot={
              state.image && (
                <FeatureImageBlock
                  image={state.image}
                  alt={documentTitle(result.markdown, "Feature")}
                  components={components}
                  markers={markers}
                  onMarkersChange={(imageMarkers) => update({ imageMarkers })}
                  onAddComponent={(name, type) => {
                    const added = addSpecComponent(result.markdown, name, type, docLanguage);
                    if (!added) {
                      toast("error", "Tableau des composants introuvable dans la spécification.");
                      return null;
                    }
                    update({ result: editedResult(result, added.markdown) });
                    return added.id;
                  }}
                  onRemoveComponent={(id) =>
                    update({
                      result: editedResult(result, removeSpecComponent(result.markdown, id)),
                      imageMarkers: (state.imageMarkers ?? []).filter((marker) => marker.id !== id),
                    })
                  }
                />
              )
            }
          />
        </ResultCard>
      ) : (
        <EmptyPanel icon={<Monitor className="h-[30px] w-[30px]" strokeWidth={1.6} />} title="Aucune spécification pour le moment">
          <p className="max-w-[480px] text-[15px] leading-relaxed text-ink-muted">
            Importez le JSON de l’écran ou du composant à documenter.
            {usesGeneratedContext ? " Le contexte généré à l’étape précédente est déjà pris en compte." : ""}
          </p>
          <p className="mt-2 max-w-[480px] text-[13px] leading-normal text-ink-subtle">
            La spécification contiendra : vue d’ensemble, variantes, détail des composants, textes de l’interface, données affichées, erreurs possibles, hypothèses et questions ouvertes.
          </p>
        </EmptyPanel>
      )}
    </PageLayout>
  );
}
