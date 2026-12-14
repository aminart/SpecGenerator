import type { FeatureImage, ImageMarker, SpecComponent } from "./types";

/**
 * Badge colours: the same in both themes and in the exports, since they sit on the screenshot and not on the
 * page (as the Mermaid diagrams on white). Navy of Night Navy, white ring to stay readable on any screenshot.
 */
export const BADGE_FILL = "#0F1D96";
export const BADGE_RING = "#FFFFFF";

/** Badge diameter for an image of this width, so that it reads the same in the app and in the exports. */
export function badgeSize(imageWidth: number): number {
  return Math.round(Math.min(64, Math.max(22, imageWidth * 0.026)));
}

function loadImage(image: FeatureImage): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("Image illisible"));
    element.src = `data:${image.mime};base64,${image.base64}`;
  });
}

/** Centre of a badge in fractions of the image: the badge must stay inside the image. */
export function badgeCentre(marker: ImageMarker, width: number, height: number, size: number): { x: number; y: number } {
  const half = size / 2;
  return {
    x: Math.min(width - half, Math.max(half, marker.x * width)),
    y: Math.min(height - half, Math.max(half, marker.y * height)),
  };
}

/** The screenshot with the numbered badges drawn on it, as a PNG: the image of the Word and HTML exports. */
export async function renderAnnotatedImage(image: FeatureImage, markers: ImageMarker[], components: SpecComponent[]): Promise<FeatureImage> {
  const labels = new Map(components.map((component) => [component.id, component.label]));
  const placed = markers.filter((marker) => labels.has(marker.id));
  if (!placed.length) return image;
  const element = await loadImage(image);
  const width = element.naturalWidth;
  const height = element.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return image;
  context.drawImage(element, 0, 0);
  const size = badgeSize(width);
  for (const marker of placed) {
    const label = labels.get(marker.id) ?? marker.id;
    const { x, y } = badgeCentre(marker, width, height, size);
    context.font = `700 ${Math.round(size * (label.length > 2 ? 0.4 : 0.5))}px Roboto, Arial, sans-serif`;
    const textWidth = context.measureText(label).width;
    const badgeWidth = Math.max(size, textWidth + size * 0.5);
    context.shadowColor = "rgba(0, 0, 0, 0.35)";
    context.shadowBlur = size * 0.2;
    context.fillStyle = BADGE_RING;
    roundedRect(context, x - badgeWidth / 2 - size * 0.08, y - size / 2 - size * 0.08, badgeWidth + size * 0.16, size * 1.16, size * 0.58);
    context.fill();
    context.shadowColor = "transparent";
    context.fillStyle = BADGE_FILL;
    roundedRect(context, x - badgeWidth / 2, y - size / 2, badgeWidth, size, size / 2);
    context.fill();
    context.fillStyle = "#FFFFFF";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(label, x, y + size * 0.03);
  }
  const base64 = canvas.toDataURL("image/png").split(",")[1] ?? "";
  return { name: image.name.replace(/\.\w+$/, "") + "-numerote.png", mime: "image/png", base64 };
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

/** The screenshot sent to a vision model: at most 1600 px on its longest side, to keep the request light. */
export async function imageForModel(image: FeatureImage, maxSide = 1600): Promise<{ base64: string; mime: string; width: number; height: number }> {
  const element = await loadImage(image);
  const scale = Math.min(1, maxSide / Math.max(element.naturalWidth, element.naturalHeight));
  const width = Math.round(element.naturalWidth * scale);
  const height = Math.round(element.naturalHeight * scale);
  if (scale === 1) return { base64: image.base64, mime: image.mime, width, height };
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return { base64: image.base64, mime: image.mime, width: element.naturalWidth, height: element.naturalHeight };
  context.drawImage(element, 0, 0, width, height);
  return { base64: canvas.toDataURL("image/png").split(",")[1] ?? "", mime: "image/png", width, height };
}
