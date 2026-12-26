export interface ScamImageHash {
  id: number;
  phash: bigint | null; // unsigned 64-bit pHash (DCT-based); null for legacy entries
  label: string | null;
  s3Key: string | null;
  addedAt: Date;
}

export interface ScamImageHashRepository {
  findById(id: number): Promise<ScamImageHash | null>;
  findClosest(
    phash: bigint,
    kind?: "original" | "normalized",
  ): Promise<{ entry: ScamImageHash; phashDistance: number } | null>;
  add(phash: bigint, label?: string, s3Key?: string, normalizedPhash?: bigint): Promise<number>;
  delete(id: number): Promise<boolean>;
  removeByPhashes(phashes: bigint[]): Promise<void>;
  list(): Promise<ScamImageHash[]>;
}
