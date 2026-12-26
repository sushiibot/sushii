import { expect, mock, test } from "bun:test";
import pino from "pino";
import sharp from "sharp";

import type { ScamImageHashRepository } from "../domain/repositories/ScamImageHashRepository";
import type { ScamImageMetrics } from "../infrastructure/metrics/ScamImageMetrics";
import { ScamImageHashService } from "./ScamImageHashService";
import { isLightScreenshot, normalizeScreenshot } from "./normalizeScreenshot";

// Synthetic text rows and a banner on a bright page, without a browser bar.
async function page(offset: number, slope: number) {
  const pixels = Buffer.alloc(320 * 384, 215);
  for (let x = 0; x < 232; x++) {
    for (let y = 0; y < 320; y++) {
      const text =
        y > 85 &&
        y % 22 < 6 &&
        x > 12 &&
        x < 210 - (Math.floor(y / 22) % 4) * 20 &&
        x % 10 < 8;
      const banner = y > 15 && y < 72 && x > 8 && x < 220;
      pixels[(y + 22 + Math.round(slope * x)) * 320 + x + offset] = text
        ? 15
        : banner
          ? x % 24 < 12
            ? 62
            : 132
          : 250;
    }
  }
  return sharp(pixels, { raw: { width: 320, height: 384, channels: 1 } })
    .png()
    .toBuffer();
}

function setup() {
  const findClosest = mock<ScamImageHashRepository["findClosest"]>(
    async () => null,
  );
  const histogram = { record: mock() };
  const counter = { add: mock() };
  const service = new ScamImageHashService(
    { findClosest } as unknown as ScamImageHashRepository,
    pino({ level: "silent" }),
    {
      downloadDurationHistogram: histogram,
      hashDurationHistogram: histogram,
      nearestDistanceHistogram: histogram,
      checkCounter: counter,
      matchCounter: counter,
    } as unknown as ScamImageMetrics,
  );
  return { service, findClosest };
}

const entry = {
  id: 1,
  label: null,
  addedAt: new Date(),
  s3Key: null,
  phash: 1n,
};
const url = (b: Buffer) => "data:image/png;base64," + b.toString("base64");

test("flat pages and dark backgrounds do not trigger extra work", async () => {
  expect(isLightScreenshot(Buffer.alloc(1024, 255))).toBe(false);
  const dark = Buffer.alloc(1024, 10);
  for (let y = 0; y < 32; y += 5) dark.fill(255, y * 32, (y + 1) * 32);
  expect(isLightScreenshot(dark)).toBe(false);
  const blank = await sharp({
    create: { width: 128, height: 128, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  expect(await normalizeScreenshot(blank)).toBeNull();
  const { service, findClosest } = setup();
  await service.checkAttachments([url(blank)], "guild", "user");
  expect(findClosest).toHaveBeenCalledTimes(1);
});

test("original matches stop before normalization and subsequent attachments", async () => {
  const { service, findClosest } = setup();
  const image = await page(10, 0);
  expect((await service.fingerprint(image)).lightScreenshot).toBe(true);
  findClosest.mockResolvedValue({ entry, phashDistance: 6 });
  expect(
    (await service.checkAttachments([url(image), url(image)], "guild", "user"))
      .matched,
  ).toEqual(entry);
  expect(findClosest).toHaveBeenCalledTimes(1);
});

test("shifted and tilted pages match through the normalized fallback", async () => {
  const { service, findClosest } = setup();
  const original = await page(10, 0);
  const shifted = await page(70, 0.05);
  const raw = (await service.fingerprint(original)).phash;
  const normalized = await service.normalizedHash(original);
  if (normalized === undefined) throw new Error("Missing normalized reference hash");
  findClosest.mockImplementation(async (hash, kind) => {
    const reference = kind === "normalized" ? normalized : raw;
    const phashDistance = (hash ^ reference)
      .toString(2)
      .replaceAll("0", "").length;
    return { entry, phashDistance };
  });
  const result = await service.checkAttachments(
    [url(shifted), url(original)],
    "guild",
    "user",
  );
  expect(findClosest.mock.calls[1]?.[1]).toBe("normalized");
  expect(findClosest).toHaveBeenCalledTimes(2);
  expect(result.matched).toEqual(entry);
});
