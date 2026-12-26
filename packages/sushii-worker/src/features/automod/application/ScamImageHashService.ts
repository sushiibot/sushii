import sharp from "sharp";
import type { Logger } from "pino";
import opentelemetry, { SpanKind, type Span } from "@opentelemetry/api";

import { isLightScreenshot, normalizeScreenshot } from "./normalizeScreenshot";

const tracer = opentelemetry.trace.getTracer("automod");

import type {
  ScamImageHash,
  ScamImageHashRepository,
} from "../domain/repositories/ScamImageHashRepository";
import type { ScamImageStore } from "../infrastructure/ScamImageStore";

export interface AttachmentCheckResult {
  matched: ScamImageHash | null;
}
import type { ScamImageMetrics } from "../infrastructure/metrics/ScamImageMetrics";

export const SCAM_HASH_MATCH_THRESHOLD = 6;
export const SCAM_HASH_DEDUP_THRESHOLD = 5;

export const SCAM_IMAGE_MAX_SIZE_BYTES = 8 * 1024 * 1024; // 8MB — Discord base upload limit
export const SCAM_IMAGE_MAX_DIMENSION = 4000;
const DOWNLOAD_TIMEOUT_MS = 3000;

function dct1d(signal: Float64Array): Float64Array {
  const N = signal.length;
  const out = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let sum = 0;
    for (let n = 0; n < N; n++) {
      sum += signal[n] * Math.cos((Math.PI / N) * (n + 0.5) * k);
    }
    out[k] = sum;
  }
  return out;
}

function dct2d(pixels: Float64Array[]): Float64Array[] {
  const size = pixels.length;
  const rowDct = pixels.map((row) => dct1d(row));
  const result: Float64Array[] = Array.from({ length: size }, () => new Float64Array(size));
  for (let col = 0; col < size; col++) {
    const column = new Float64Array(size);
    for (let row = 0; row < size; row++) {
      column[row] = rowDct[row][col];
    }
    const colDct = dct1d(column);
    for (let row = 0; row < size; row++) {
      result[row][col] = colDct[row];
    }
  }
  return result;
}

export class ScamImageHashService {
  constructor(
    private readonly repository: ScamImageHashRepository,
    private readonly logger: Logger,
    private readonly metrics: ScamImageMetrics,
    private readonly imageStore?: ScamImageStore,
  ) {}

  async fingerprint(buffer: Buffer) {
    const data = await this.toGreyscaleRaw(buffer, 32, 32);

    return { phash: this.hashPixels(data), lightScreenshot: isLightScreenshot(data) };
  }

  async normalizedHash(buffer: Buffer): Promise<bigint | undefined> {
    try {
      const pixels = await normalizeScreenshot(buffer);
      return pixels ? this.hashPixels(pixels) : undefined;
    } catch (err) {
      // Optional processing must never prevent registration of a valid original.
      this.logger.warn({ err }, "Failed to normalize scam screenshot");
      return undefined;
    }
  }

  private hashPixels(data: Buffer): bigint {
    const pixels: Float64Array[] = Array.from({ length: 32 }, (_, row) =>
      Float64Array.from({ length: 32 }, (_, col) => data[row * 32 + col]),
    );

    const dct = dct2d(pixels);

    const low: number[] = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        low.push(dct[row][col]);
      }
    }

    const ac = low.slice(1);
    const mean = ac.reduce((a, b) => a + b, 0) / ac.length;

    let hash = 0n;
    for (let i = 0; i < ac.length; i++) {
      if (ac[i] > mean) {
        hash |= 1n << BigInt(i);
      }
    }
    return hash;
  }

  /**
   * Uploads the image to S3 and inserts a new hash entry into the DB.
   * Returns the new entry ID.
   */
  async addHashEntry(
    phash: bigint,
    buffer: Buffer,
    filename: string,
    userId: string,
    label?: string,
    normalizedPhash?: bigint,
  ): Promise<number> {
    const s3Key = await this.imageStore?.store({
      buffer,
      phash,
      closestDistance: undefined,
      trigger: "hash_add",
      userId,
      guildId: undefined,
      filename,
    }) ?? null;

    return this.repository.add(phash, label, s3Key ?? undefined, normalizedPhash);
  }

  async checkAttachments(
    attachmentUrls: string[],
    guildId: string,
    userId: string,
  ): Promise<AttachmentCheckResult> {
    return tracer.startActiveSpan(
      "automod.hash.check_attachments",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "hash.attachment_count": attachmentUrls.length,
          "user.id": userId,
          "guild.id": guildId,
        },
      },
      (span) => this._checkAttachments(attachmentUrls, guildId, userId, span),
    );
  }

  private async _checkAttachments(
    attachmentUrls: string[],
    guildId: string,
    userId: string,
    span: Span,
  ): Promise<AttachmentCheckResult> {

    for (const url of attachmentUrls) {
      try {
        const downloadStart = Date.now();
        const buffer = await this.downloadImage(url);
        if (!buffer) {
          this.metrics.checkCounter.add(1, { outcome: "skip_size" });
          span.addEvent("attachment_skipped", { url, reason: "size" });
          continue;
        }
        this.metrics.downloadDurationHistogram.record(Date.now() - downloadStart);

        const hashStart = Date.now();
        const { phash, lightScreenshot } = await this.fingerprint(buffer);
        this.metrics.hashDurationHistogram.record(Date.now() - hashStart);

        let closest = await this.repository.findClosest(phash);
        let kind = "original";
        if (lightScreenshot && (!closest || closest.phashDistance > SCAM_HASH_MATCH_THRESHOLD)) {
          const start = performance.now();
          const normalized = await this.normalizedHash(buffer);
          this.metrics.hashDurationHistogram.record(performance.now() - start, { kind: "normalized" });
          if (normalized !== undefined) {
            const alternative = await this.repository.findClosest(normalized, "normalized");
            if (alternative && (!closest || alternative.phashDistance < closest.phashDistance)) {
              closest = alternative;
              kind = "normalized";
            }
          }
        }

        if (closest) {
          this.metrics.nearestDistanceHistogram.record(closest.phashDistance);
        }

        if (closest && closest.phashDistance <= SCAM_HASH_MATCH_THRESHOLD) {
          this.metrics.checkCounter.add(1, { outcome: "match" });
          this.metrics.matchCounter.add(1, { kind });
          this.logger.info(
            {
              url,
              guildId,
              userId,
              kind,
              closestId: closest.entry.id,
              closestLabel: closest.entry.label,
              phashDistance: closest.phashDistance,
              matchThreshold: SCAM_HASH_MATCH_THRESHOLD,
            },
            "Scam image match",
          );
          span.setAttributes({
            "hash.outcome": "match",
            "hash.kind": kind,
            "hash.closest_distance": closest.phashDistance,
            "hash.closest_id": closest.entry.id,
          });
          span.end();
          return { matched: closest.entry };
        }

        this.metrics.checkCounter.add(1, { outcome: "no_match" });
        this.logger.debug(
          {
            url,
            guildId,
            closestId: closest?.entry.id,
            phashDistance: closest?.phashDistance,
            matchThreshold: SCAM_HASH_MATCH_THRESHOLD,
          },
          "Scam image no_match",
        );
      } catch (err) {
        this.metrics.checkCounter.add(1, { outcome: "error" });
        this.logger.debug({ err, url }, "Failed to check attachment for scam image");
        span.addEvent("attachment_error", { url });
      }
    }

    span.setAttribute("hash.outcome", "no_match");
    span.end();
    return { matched: null };
  }

  private async downloadImage(url: string): Promise<Buffer | null> {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });

    if (!response.ok) {
      this.logger.debug({ url, status: response.status }, "Failed to download image");
      return null;
    }

    const contentLength = response.headers.get("content-length");
    const cl = Number(contentLength);
    if (Number.isFinite(cl) && cl > SCAM_IMAGE_MAX_SIZE_BYTES) {
      this.logger.debug({ url, contentLength }, "Skipping oversized image");
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    if (buffer.byteLength > SCAM_IMAGE_MAX_SIZE_BYTES) {
      this.logger.debug({ url, size: buffer.byteLength }, "Skipping oversized image");
      return null;
    }

    const meta = await sharp(buffer).metadata();
    if (
      (meta.width && meta.width > SCAM_IMAGE_MAX_DIMENSION) ||
      (meta.height && meta.height > SCAM_IMAGE_MAX_DIMENSION)
    ) {
      this.logger.debug(
        { url, width: meta.width, height: meta.height },
        "Skipping image with excessive dimensions",
      );
      return null;
    }

    return buffer;
  }

  private async toGreyscaleRaw(buffer: Buffer, width: number, height: number): Promise<Buffer> {
    const { data, info } = await sharp(buffer)
      .flatten({ background: { r: 0, g: 0, b: 0 } })
      .greyscale()
      .resize(width, height, { fit: "fill", kernel: "lanczos3" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 1 || data.length !== width * height) {
      throw new Error(
        `Unexpected raw buffer shape: channels=${info.channels}, length=${data.length}`,
      );
    }
    return data;
  }
}
