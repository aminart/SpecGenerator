import { useEffect, useMemo, useRef } from "react";
import { api } from "./api";
import { documentTitle } from "./files";
import type { DocKind, FeatureImage, HistoryDocument, ImageMarker, Language } from "./types";

interface HistoryResult {
  markdown: string;
  language?: Language;
  historyId?: string;
}

export const HISTORY_FALLBACK_TITLES: Record<DocKind, string> = { context: "Document de contexte", spec: "Spécification UX / HMI" };

/**
 * Keeps the document on screen in the history: a new generation adds an entry,
 * then its edits, translations and screenshot numbers update that entry.
 */
export function useHistorySync<T extends HistoryResult>(
  kind: DocKind,
  result: T | null,
  fallbackLanguage: Language,
  onSaved: (historyId: string, saved: T) => void,
  extras?: { image?: FeatureImage | null; imageMarkers?: ImageMarker[] },
) {
  const image = extras?.image;
  const imageMarkers = extras?.imageMarkers;
  const payload = useMemo(() => {
    if (!result) return null;
    const { historyId: _id, ...document } = result;
    const body: { title: string; language: Language; document: HistoryDocument } = {
      title: documentTitle(result.markdown, HISTORY_FALLBACK_TITLES[kind]),
      language: result.language ?? fallbackLanguage,
      document: { result: document as unknown as HistoryDocument["result"], ...(kind === "spec" ? { image: image ?? null, imageMarkers: imageMarkers ?? [] } : {}) },
    };
    return { body, key: JSON.stringify(body) };
  }, [kind, result, fallbackLanguage, image, imageMarkers]);

  const creating = useRef(false);
  const lastSaved = useRef<string | null>(null);
  const historyId = result?.historyId;

  useEffect(() => {
    if (!payload || !result) return;
    if (!historyId) {
      if (creating.current) return;
      creating.current = true;
      api
        .createHistory({ kind, ...payload.body })
        .then((saved) => {
          lastSaved.current = `${saved.id}:${payload.key}`;
          onSaved(saved.id, result);
        })
        .catch(() => undefined)
        .finally(() => {
          creating.current = false;
        });
      return;
    }
    const key = `${historyId}:${payload.key}`;
    if (lastSaved.current === key) return;
    // Edits come keystroke by keystroke: saved once they pause.
    const timer = window.setTimeout(() => {
      api
        .updateHistory(historyId, payload.body)
        .then(() => {
          lastSaved.current = key;
        })
        // Deleted from the history meanwhile: it is not added back.
        .catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(timer);
    // onSaved changes at each render; the payload says when to save.
  }, [payload, historyId]);
}
