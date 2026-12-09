// Decode and encode the actual pixels: Photos often supplies PNG/WebP files,
// whose bytes must not simply be relabeled as JPEG for the OCR service.
import type { PositionedLine } from "./scheduleOcr";

/** Keep all columns, including empty ones; remove only the surrounding phone/page chrome. */
export function calendarCropBounds(lines: PositionedLine[], imageHeight: number): { top: number; bottom: number } | null {
  const ticks = lines.filter(line => /^\d{1,2}:\d{2}\s*[AP]M$/i.test(line.text.trim()));
  if (ticks.length < 4) return null;
  const first = Math.min(...ticks.map(line => line.top));
  const headers = lines.filter(line => /^(Monday|Tuesday|Wednesday|Thursday|Friday)$/i.test(line.text.trim()) && line.top < first && first - line.top < 100);
  const top = Math.max(0, Math.min(first - 30, ...headers.map(line => line.top - 15)));
  const bottom = Math.min(imageHeight, Math.max(...ticks.map(line => line.top + line.height)) + 30);
  return bottom - top < imageHeight * 0.85 ? { top, bottom } : null;
}

/** Second pass only for uncertain calendars: enlarge the grid instead of the entire phone screenshot. */
export async function prepareCalendarRetry(base64: string, lines: PositionedLine[], signal: AbortSignal): Promise<string | null> {
  const image = new Image();
  image.src = `data:image/jpeg;base64,${base64}`;
  await image.decode();
  signal.throwIfAborted();
  const crop = calendarCropBounds(lines, image.naturalHeight);
  if (!crop) return null;
  const height = crop.bottom - crop.top;
  const scale = Math.min(3, 2200 / Math.max(image.naturalWidth, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(image, 0, crop.top, image.naturalWidth, height, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL("image/jpeg", 0.92);
  signal.throwIfAborted();
  return data.length * 0.75 < 900_000 ? data.slice(data.indexOf(",") + 1) : null;
}

export async function prepareScheduleImage(file: File, signal: AbortSignal): Promise<string> {
  if (file.size > 25_000_000) throw new Error("That image is too large. Crop it to the schedule and try again.");
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => signal.removeEventListener("abort", aborted);
      const aborted = () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
      image.onload = () => { cleanup(); resolve(); };
      image.onerror = () => { cleanup(); reject(new Error("Couldn't open that image. Use a PNG or JPEG screenshot from Photos or Files.")); };
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) return aborted();
      image.src = url;
    });
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    // Keep dense grid text readable while bounding memory and upload size.
    let scale = Math.min(1, 2600 / Math.max(image.naturalWidth, image.naturalHeight));
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("The screenshot has no readable image data.");
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Couldn't prepare the screenshot. Try reopening the app.");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", attempt === 0 ? 0.94 : 0.85);
      signal.throwIfAborted();
      // Leave headroom below the provider's free 1 MB limit.
      if (data.length * 0.75 <= 900_000) return data.slice(data.indexOf(",") + 1);
      scale *= 0.8;
    }
    throw new Error("Crop the screenshot to just the schedule grid and try again.");
  } finally { image.src = ""; URL.revokeObjectURL(url); }
}
