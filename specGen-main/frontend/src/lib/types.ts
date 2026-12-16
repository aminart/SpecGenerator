export type Language = "fr" | "en";
export type DocKind = "context" | "spec";
export type Page = "home" | "markdown" | "context" | "spec" | "history" | "settings";

export interface LoadedFile {
  name: string;
  size: number;
  content: unknown;
  /** Set when the file was produced by another step (e.g. the Markdown conversion). */
  origin?: "conversion";
}

export interface FeatureImage {
  name: string;
  mime: string;
  base64: string;
}

export interface MarkdownDoc {
  id: string;
  name: string;
  sourceName: string;
  markdown: string;
  convertedAt: string;
}

export interface Health {
  configured: boolean;
  missing: string[];
  model: string;
  /** The model reads images: the component numbers can be placed on the screenshot automatically. */
  vision?: boolean;
}

export type SettingsField = "api_base" | "api_key" | "ca_bundle" | "model" | "timeout";

export interface ConnectionTest {
  ok: boolean;
  field: "api_base" | "api_key" | "certificate" | null;
  title: string;
  message: string;
  at: string;
  model?: string;
  /** What the generation relies on: output length, JSON mode, prompt size. */
  checks?: { name: string; ok: boolean; message: string }[];
}

export interface ConnectionSettings {
  /** studiodock : connexion et modèle fournis par Studio Dock (Réglages › Modèles d'IA), communs à la suite. */
  source: "app" | "studiodock";
  studiodock: { name: string; local: boolean } | null;
  /** Studio Dock laisse à SpecGen sa configuration propre. */
  studiodock_own: boolean;
  configured: boolean;
  missing: string[];
  env_fields: SettingsField[];
  env_file: string | null;
  storage_dir: string;
  api_base: string;
  has_api_key: boolean;
  api_key_hint: string;
  certificate: { name: string; imported_at?: string; expires_at?: string } | null;
  model: string;
  timeout: number;
  last_test: ConnectionTest | null;
  generation_log: boolean;
  generation_log_from_env: boolean;
  generation_log_dir: string;
  /** The model of this screen reads images (setting saved per model, or CUSTOM_VISION in the .env). */
  vision: boolean;
  vision_from_env: boolean;
}

export interface SettingsForm {
  api_base: string;
  api_key: string | null;
  model: string;
  timeout: number;
  generation_log: boolean;
  vision: boolean;
}

export interface ComponentScope {
  scope: string;
  label: string;
  rationale: string;
}

/** One language version of a generated document, kept aside while the other one is shown. */
export interface DocumentVersion {
  markdown: string;
  warnings?: string[];
  resolvedWarnings?: string[];
  generatedAt?: string;
  originalMarkdown?: string;
  editedAt?: string;
  translatedAt?: string;
}

/** Fields shared by the generated context and spec. */
export interface DocumentExtras {
  /** Warnings the user marked as handled. */
  resolvedWarnings?: string[];
  /** The other language versions of the document, once it has been translated. */
  alternates?: Partial<Record<Language, DocumentVersion>>;
  /** Entry of the history that keeps this document; it follows its edits and translations. */
  historyId?: string;
}

export interface ContextResult extends DocumentExtras {
  markdown: string;
  journey_markdown: string;
  journey_mermaid: string;
  retried_light: boolean;
  /** Problems still found after the correction pass (missing headings, tables…). */
  warnings?: string[];
  corrected?: boolean;
  timings: { analysis: number; llm: number; total: number };
  generatedAt?: string;
  /** The document as generated, kept once the user edits it so they can go back. */
  originalMarkdown?: string;
  editedAt?: string;
  /** Language of the document shown: it changes when the document is translated. */
  language?: Language;
  translatedAt?: string;
}

export interface SpecResult extends DocumentExtras {
  markdown: string;
  /** Problems still found after the correction pass (missing headings, components absent from the JSON…). */
  warnings?: string[];
  corrected?: boolean;
  inventory?: boolean;
  scope: ComponentScope;
  timings: { total: number };
  generatedAt?: string;
  /** The document as generated, kept once the user edits it so they can go back. */
  originalMarkdown?: string;
  editedAt?: string;
  /** Language of the document shown: it changes when the document is translated. */
  language?: Language;
  translatedAt?: string;
  /** Fingerprint of the project context the spec was generated from, to tell when it changed. */
  contextHash?: string;
}

/** Models set in Studio Dock, offered when launching a generation. */
export interface ModelOptions {
  available: boolean;
  /** Model used when none is picked: the one of the settings, else the one Studio Dock gives SpecGen. */
  default: string | null;
  /** Default chosen in SpecGen's settings (null: the one of Studio Dock). */
  saved_default: string | null;
  studiodock_default: string | null;
  options: { id: string; model: string; connection: string; local: boolean }[];
}

/** A row of the spec's components table (« Détail de la feature »), as numbered on the screenshot. */
export interface SpecComponent {
  /** The ID cell as written in the table (« #1 », « C2 »…). */
  id: string;
  /** What the badge shows: the ID without its « # ». */
  label: string;
  name: string;
  type: string;
}

/** A component number placed on the screenshot, in fractions of the image (0 = left / top, 1 = right / bottom). */
export interface ImageMarker {
  id: string;
  x: number;
  y: number;
}

/** What the history keeps of a document: the result as shown and, for a spec, its screenshot and numbers. */
export interface HistoryDocument {
  result: ContextResult | SpecResult;
  image?: FeatureImage | null;
  imageMarkers?: ImageMarker[];
}

/** A document of the history, as listed (without its content). */
export interface HistorySummary {
  id: string;
  kind: DocKind;
  title: string;
  language: Language;
  /** Languages the document exists in, once translated. */
  languages: Language[];
  /** Date of the generation (older documents enter the history after it). */
  generated_at: string;
  created_at: string;
  updated_at: string;
  has_image: boolean;
}

export interface HistoryEntry extends HistorySummary {
  document: HistoryDocument;
}
