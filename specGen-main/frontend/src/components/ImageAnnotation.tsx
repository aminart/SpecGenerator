import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Check, Hash, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { BADGE_FILL, BADGE_RING, imageForModel } from "../lib/annotatedImage";
import type { FeatureImage, ImageMarker, SpecComponent } from "../lib/types";
import { useToast } from "./Toasts";

const BADGE_STYLE = { backgroundColor: BADGE_FILL, boxShadow: `0 0 0 2px ${BADGE_RING}, 0 1px 4px rgba(0,0,0,0.35)` };
const BADGE_CLASS = "inline-flex h-[26px] min-w-[26px] select-none items-center justify-center rounded-full px-1.5 text-[12px] font-bold leading-none text-white";

function Badge({ label, className = "" }: { label: string; className?: string }) {
  return (
    <span className={`${BADGE_CLASS} ${className}`} style={BADGE_STYLE}>
      {label}
    </span>
  );
}

function imageSource(image: FeatureImage) {
  return `data:${image.mime};base64,${image.base64}`;
}

/** Badge centre kept inside the image, in percent: a badge put on the edge stays whole. */
function position(marker: ImageMarker) {
  const clamp = (value: number) => Math.min(100, Math.max(0, value * 100));
  return { left: `${clamp(marker.x)}%`, top: `${clamp(marker.y)}%` };
}

/** The screenshot with its numbered badges, read only (document view). */
export function AnnotatedImage({
  image,
  alt,
  markers,
  components,
}: {
  image: FeatureImage;
  alt: string;
  markers: ImageMarker[];
  components: SpecComponent[];
}) {
  const byId = new Map(components.map((component) => [component.id, component]));
  return (
    <div className="relative mx-auto w-fit max-w-full">
      <img src={imageSource(image)} alt={alt} className="block max-h-[420px] max-w-full rounded-lg border border-line bg-surface-2 object-contain" />
      {markers.map((marker) => {
        const component = byId.get(marker.id);
        if (!component) return null;
        return (
          <span
            key={marker.id}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={position(marker)}
            title={`${component.id} · ${component.name}`}
          >
            <Badge label={component.label} />
          </span>
        );
      })}
    </div>
  );
}

/** Whether the model in use (the one picked at launch included) reads images. */
function useVision(): boolean | null {
  const [vision, setVision] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .health()
      .then((health) => alive && setVision(Boolean(health.configured && health.vision)))
      .catch(() => alive && setVision(false));
    return () => {
      alive = false;
    };
  }, []);
  return vision;
}

/** Asks the model to place the numbers; returns the markers merged with those it did not find. */
export async function locateWithModel(image: FeatureImage, components: SpecComponent[], current: ImageMarker[]) {
  const sent = await imageForModel(image);
  const answer = await api.locateComponents({
    image_base64: sent.base64,
    image_mime: sent.mime,
    width: sent.width,
    height: sent.height,
    components: components.map(({ id, name, type }) => ({ id, name, type })),
  });
  const found = new Set(answer.positions.map((marker) => marker.id));
  return { markers: [...current.filter((marker) => !found.has(marker.id)), ...answer.positions], found: found.size, seconds: answer.timings.total };
}

interface Drag {
  id: string;
  fromImage: boolean;
  x: number;
  y: number;
  /** Where the drag started, to tell a click from a drag. */
  startX: number;
  startY: number;
  moved: boolean;
}

/**
 * The image in the document, with its numbered badges, and the screen to place them: drag a number from the
 * list onto the image, move a badge, drag it out of the image to remove it. With a model that reads images,
 * « Placer automatiquement » asks the model for a first placement.
 */
export function FeatureImageBlock({
  image,
  alt,
  components,
  markers,
  onMarkersChange,
}: {
  image: FeatureImage;
  alt: string;
  components: SpecComponent[];
  markers: ImageMarker[];
  onMarkersChange: (markers: ImageMarker[]) => void;
}) {
  const [annotating, setAnnotating] = useState(false);
  if (!components.length) return <AnnotatedImage image={image} alt={alt} markers={[]} components={[]} />;
  if (annotating) {
    return <ImageAnnotator image={image} alt={alt} components={components} markers={markers} onMarkersChange={onMarkersChange} onDone={() => setAnnotating(false)} />;
  }
  const placed = markers.length;
  return (
    <figure className="not-prose my-4 flex flex-col gap-2">
      <AnnotatedImage image={image} alt={alt} markers={markers} components={components} />
      <figcaption className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[13px] text-ink-muted">
        <span>
          {placed
            ? `${placed} numéro${placed > 1 ? "s" : ""} sur ${components.length} placé${placed > 1 ? "s" : ""} : ils renvoient à la colonne ID du tableau des composants.`
            : "Placez les numéros du tableau des composants sur l’image."}
        </span>
        <button type="button" className="btn-soft min-h-[32px] px-3 text-[13px]" onClick={() => setAnnotating(true)}>
          <Hash className="h-4 w-4" aria-hidden /> {placed ? "Modifier les numéros" : "Numéroter les composants"}
        </button>
      </figcaption>
    </figure>
  );
}

function ImageAnnotator({
  image,
  alt,
  components,
  markers,
  onMarkersChange,
  onDone,
}: {
  image: FeatureImage;
  alt: string;
  components: SpecComponent[];
  markers: ImageMarker[];
  onMarkersChange: (markers: ImageMarker[]) => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const vision = useVision();
  const frame = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [locating, setLocating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const latest = useRef({ markers, onMarkersChange });
  latest.current = { markers, onMarkersChange };
  const byId = new Map(markers.map((marker) => [marker.id, marker]));

  const place = (id: string, x: number, y: number) => {
    const { markers: current, onMarkersChange: change } = latest.current;
    const marker = { id, x: Math.round(Math.min(1, Math.max(0, x)) * 10000) / 10000, y: Math.round(Math.min(1, Math.max(0, y)) * 10000) / 10000 };
    change([...current.filter((item) => item.id !== id), marker]);
  };
  const remove = (id: string) => latest.current.onMarkersChange(latest.current.markers.filter((item) => item.id !== id));

  const dragRef = useRef<Drag | null>(null);
  const dragId = drag?.id;
  useEffect(() => {
    if (!dragId) return;
    const onMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const next = { ...current, x: event.clientX, y: event.clientY, moved: current.moved || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > 3 };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = (event: PointerEvent) => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!current) return;
      setSelected(current.id);
      // A click without moving only selects the badge.
      if (!current.moved) return;
      const rect = frame.current?.getBoundingClientRect();
      const inside = rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (rect && inside) place(current.id, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
      else if (current.fromImage) remove(current.id);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // place and remove read the latest markers through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragId]);

  const startDrag = (id: string, fromImage: boolean) => (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).focus();
    dragRef.current = { id, fromImage, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false };
    setDrag(dragRef.current);
  };

  const onBadgeKey = (id: string) => (event: KeyboardEvent) => {
    const marker = byId.get(id);
    if (!marker) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[event.key]) {
      event.preventDefault();
      place(id, marker.x + moves[event.key][0], marker.y + moves[event.key][1]);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove(id);
    }
  };

  const autoPlace = async () => {
    setLocating(true);
    try {
      const result = await locateWithModel(image, components, markers);
      onMarkersChange(result.markers);
      toast(
        result.found ? "success" : "info",
        result.found
          ? `${result.found} numéro${result.found > 1 ? "s" : ""} sur ${components.length} placé${result.found > 1 ? "s" : ""} par l’IA en ${result.seconds} s. Vérifiez-les et déplacez ceux qui sont mal placés.`
          : "L’IA n’a reconnu aucun composant sur l’image : placez les numéros à la main.",
      );
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setLocating(false);
    }
  };

  const unplaced = components.filter((component) => !byId.has(component.id));
  const dragged = drag && components.find((component) => component.id === drag.id);

  return (
    <section className="not-prose my-4 rounded-xl border border-line-strong bg-surface-2 p-4" aria-label="Numéroter les composants sur l’image">
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <p className="min-w-0 flex-[1_1_320px] text-[13px] leading-snug text-ink-muted">
          <span className="font-medium text-accent">Numéros des composants.</span> Glissez chaque numéro sur l’image, à côté du composant qu’il désigne ;
          glissez une pastille hors de l’image pour la retirer. Au clavier : Entrée pose un numéro au centre, les flèches le déplacent (Maj pour aller plus
          vite), Suppr le retire.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {vision && (
            <button type="button" className="btn-soft min-h-[36px] px-3" disabled={locating} onClick={autoPlace}>
              <Sparkles className="h-4 w-4" aria-hidden /> {locating ? "Placement en cours…" : markers.length ? "Replacer automatiquement" : "Placer automatiquement"}
            </button>
          )}
          <button type="button" className="btn-secondary min-h-[36px] px-3" disabled={!markers.length || locating} onClick={() => onMarkersChange([])}>
            <Trash2 className="h-4 w-4" aria-hidden /> Tout retirer
          </button>
          <button type="button" className="btn-secondary min-h-[36px] px-3" onClick={onDone}>
            <Check className="h-4 w-4" aria-hidden /> Terminer
          </button>
        </div>
      </div>
      {vision === false && (
        <p className="mb-3 text-[12px] text-ink-subtle">
          Le modèle configuré ne lit pas les images : le placement se fait à la main. Avec un modèle multimodal, cochez « Le modèle lit les images » dans
          Paramètres pour un placement automatique.
        </p>
      )}

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-[1_1_420px] justify-center">
          <div ref={frame} className={`relative w-fit max-w-full ${locating ? "opacity-60" : ""}`}>
            <img src={imageSource(image)} alt={alt} draggable={false} className="block max-h-[70vh] max-w-full select-none rounded-lg border border-line bg-surface object-contain" />
            {markers.map((marker) => {
              const component = components.find((item) => item.id === marker.id);
              if (!component) return null;
              const hidden = drag?.id === marker.id && drag.moved;
              return (
                <button
                  key={marker.id}
                  type="button"
                  className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nn-focus)] ${hidden ? "opacity-0" : ""} ${selected === marker.id ? "z-10 scale-110" : ""}`}
                  style={position(marker)}
                  aria-label={`Numéro ${component.label}, ${component.name || component.type}. Flèches pour déplacer, Suppr pour retirer.`}
                  title={`${component.id} · ${component.name}`}
                  onPointerDown={startDrag(marker.id, true)}
                  onKeyDown={onBadgeKey(marker.id)}
                  onFocus={() => setSelected(marker.id)}
                >
                  <Badge label={component.label} />
                </button>
              );
            })}
          </div>
        </div>

        <div className="w-full flex-[0_1_280px] rounded-lg border border-line bg-surface p-3">
          <p className="mb-2 text-[13px] font-medium text-ink">
            {unplaced.length ? `À placer (${unplaced.length})` : "Tous les numéros sont placés"}
          </p>
          <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
            {components.map((component) => {
              const isPlaced = byId.has(component.id);
              return (
                <li key={component.id} className={`flex items-center gap-2 rounded-md px-1.5 py-1 ${selected === component.id ? "bg-accent-soft" : ""}`}>
                  <button
                    type="button"
                    className={`shrink-0 cursor-grab touch-none rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nn-focus)] ${isPlaced ? "opacity-40" : ""}`}
                    aria-label={isPlaced ? `Numéro ${component.label} placé : glisser pour le déplacer` : `Placer le numéro ${component.label} : glisser sur l’image, ou Entrée pour le poser au centre`}
                    onPointerDown={startDrag(component.id, isPlaced)}
                    onKeyDown={(event) => {
                      if ((event.key === "Enter" || event.key === " ") && !isPlaced) {
                        event.preventDefault();
                        place(component.id, 0.5, 0.5);
                        setSelected(component.id);
                      } else onBadgeKey(component.id)(event);
                    }}
                  >
                    <Badge label={component.label} />
                  </button>
                  <span className="min-w-0 flex-1 text-[13px] leading-tight text-ink-body">
                    <span className="block truncate" title={component.name}>
                      {component.name && component.name !== "-" ? component.name : component.type || component.id}
                    </span>
                    {component.type && component.name && component.name !== "-" && <span className="block truncate text-[12px] text-ink-subtle">{component.type}</span>}
                  </span>
                  {isPlaced && (
                    <button
                      type="button"
                      className="shrink-0 rounded p-1 text-ink-subtle hover:bg-surface-3 hover:text-ink"
                      aria-label={`Retirer le numéro ${component.label} de l’image`}
                      title="Retirer de l’image"
                      onClick={() => remove(component.id)}
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {drag && drag.moved && dragged && (
        <span className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-1/2" style={{ left: drag.x, top: drag.y }} aria-hidden>
          <Badge label={dragged.label} className="scale-110" />
        </span>
      )}
    </section>
  );
}
