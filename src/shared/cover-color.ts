// Choose one accent per cover. Shade pairs keep dark text on light buttons and
// white text on saturated buttons legible independently of image brightness.
const swatches = [
  ["#ff9b9b", "#b83946"], ["#ffad88", "#b4441d"], ["#ffcf7d", "#955700"],
  ["#d9da80", "#6c6600"], ["#9fd98a", "#367326"], ["#80dfad", "#0a7148"],
  ["#70dad3", "#00726e"], ["#84ceff", "#006ba4"], ["#a6b5ff", "#4959c4"],
  ["#bb9cff", "#7042c3"], ["#e1a2fc", "#9536ae"], ["#ffa7d8", "#af306f"],
] as const;

export function coverSwatch(pixels: Uint8ClampedArray): readonly [string, string] | undefined {
  const weights = swatches.map(() => 0);
  let samples = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const high = Math.max(r, g, b), low = Math.min(r, g, b), chroma = high - low;
    if (pixels[i + 3] < 160 || chroma < 32 || high < 70 || low > 210) continue;
    const hue = high === r ? (g - b) / chroma : high === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
    weights[(Math.round(hue * 2) + 12) % 12] += chroma;
    samples++;
  }
  if (!samples || samples < pixels.length / 4 * .04) return;
  return swatches[weights.indexOf(Math.max(...weights))];
}

export function coverColors(image: HTMLImageElement): Record<string, string> {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const context = canvas.getContext("2d");
    if (!context) return {};
    context.drawImage(image, 0, 0, 24, 24);
    const swatch = coverSwatch(context.getImageData(0, 0, 24, 24).data);
    if (swatch) return { "--cover-light": swatch[0], "--cover-dark": swatch[1] };
  } catch { /* A display-only image still provides the full backdrop. */ }
  return {};
}
