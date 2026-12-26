import sharp from "sharp";

// Reuse the 32×32 luminance buffer before the DCT. Count horizontal and vertical
// neighbors independently, without wrapping across row boundaries.
export function isLightScreenshot(pixels: Buffer): boolean {
  let bright = 0;
  let flat = 0;
  let edges = 0;
  function compare(delta: number) {
    if (delta <= 8) flat++;
    if (delta >= 32) edges++;
  }
  for (let i = 0; i < pixels.length; i++) {
    const value = pixels[i];
    if (value >= 200) bright++;
    if (i % 32) compare(Math.abs(value - pixels[i - 1]));
    if (i >= 32) compare(Math.abs(value - pixels[i - 32]));
  }
  const pairs = 2 * 32 * 31;
  return (
    bright >= pixels.length * 0.4 &&
    flat >= pairs * 0.5 &&
    edges >= pairs * 0.05
  );
}

// Maximize the number of pairs of features that land on the same row.
// Sweep slopes from -0.15 to +0.15 (about ±8.5 degrees).
function estimateSlope(
  xs: Int32Array,
  ys: Int32Array,
  width: number,
  height: number,
) {
  const bins = new Int32Array(height + 2 * width);
  let bestScore = -1;
  let slope = 0;
  for (let step = -60; step <= 60; step++) {
    const candidate = step * 0.0025;
    bins.fill(0);
    let score = 0;
    for (let i = 0; i < xs.length; i++) {
      const row = Math.round(ys[i] - candidate * (xs[i] - width / 2));
      score += bins[row + width]++;
    }
    if (
      score > bestScore ||
      (score === bestScore && Math.abs(candidate) < Math.abs(slope))
    ) {
      bestScore = score;
      slope = candidate;
    }
  }
  return slope;
}

// Return the same 32×32 input format as the original hash. Bound the synchronous
// slope search even on high-frequency textures that pass the cheap screen.
export async function normalizeScreenshot(
  buffer: Buffer,
): Promise<Buffer | null> {
  const {
    data,
    info: { width, height },
  } = await sharp(buffer)
    .flatten({ background: "black" })
    .greyscale()
    .resize(384, 384, { fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const maxPoints = 12000;
  const xPoints = new Int32Array(maxPoints);
  const yPoints = new Int32Array(maxPoints);
  let count = 0;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      // Require contrast on both axes to ignore long straight borders.
      if (
        Math.abs(data[i - width] - data[i + width]) <= 40 ||
        Math.abs(data[i - 1] - data[i + 1]) <= 40
      )
        continue;
      if (count === maxPoints) return null;
      xPoints[count] = x;
      yPoints[count++] = y;
    }
  }
  if (count < 100) return null;

  const xs = xPoints.subarray(0, count);
  const slope = estimateSlope(xs, yPoints, width, height);
  const ys = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    ys[i] = yPoints[i] - slope * (xs[i] - width / 2);
  }
  // Trim more aggressively on the sides to ignore stray marks in the margins.
  xs.sort();
  ys.sort();
  const trimX = Math.floor(count * 0.01);
  const trimY = Math.floor(count * 0.005);
  const left = xs[trimX];
  const top = ys[trimY];
  const cropWidth = xs[count - 1 - trimX] - left;
  const cropHeight = Math.round(ys[count - 1 - trimY] - top);
  if (cropWidth < 32 || cropHeight < 32) return null;

  const crop = Buffer.alloc(cropWidth * cropHeight, data[0]);
  for (let x = 0; x < cropWidth; x++) {
    const sourceX = left + x;
    const startY = Math.round(top + slope * (sourceX - width / 2));
    for (
      let y = Math.max(0, -startY);
      y < Math.min(cropHeight, height - startY);
      y++
    ) {
      crop[y * cropWidth + x] = data[(startY + y) * width + sourceX];
    }
  }
  return sharp(crop, {
    raw: { width: cropWidth, height: cropHeight, channels: 1 },
  })
    .greyscale()
    .resize(32, 32, { fit: "fill" })
    .raw()
    .toBuffer();
}
