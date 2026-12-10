import { DuplicateSourceError } from '../inverted-index/public-api.js';
import { invariantChecksEnabled } from '../../shared/invariants.js';
import { assertSegmentedIndexConsistent } from './consistency.js';
import { LiveDocs } from './live-docs.js';
import {
  findMerge,
  resolveMergePolicy,
  type IMergePolicy,
  type IMergePolicyOptions,
} from './merge-policy.js';
import type { Segment } from './segment.js';
import { buildSegment } from './segment-builder.js';
import { mergeSegments, mergeUntilStable } from './segment-merger.js';
import { SegmentedIndexReader } from './segmented-index-reader.js';
import type { IIndexDocument, IMergeRange, ISegmentEntry, LocalDocId } from './types.js';

interface IDocumentLocation {
  readonly segment: Segment;
  readonly localDocId: LocalDocId;
}

function entryWithoutDeletions(segment: Segment): ISegmentEntry {
  return { segment, liveDocs: LiveDocs.allLive(segment.size) };
}

export class SegmentedIndex {
  private readonly policy: IMergePolicy;
  private readonly locations = new Map<string, IDocumentLocation>();
  private entries: readonly ISegmentEntry[];
  private currentReader: SegmentedIndexReader | null = null;

  constructor(options: IMergePolicyOptions = {}, segments: readonly ISegmentEntry[] = []) {
    this.policy = resolveMergePolicy(options);
    this.entries = Object.freeze([...segments]);

    for (const { segment, liveDocs } of this.entries) {
      for (const { source, localDocId } of segment.documents()) {
        if (!liveDocs.isLive(localDocId)) {
          continue;
        }
        if (this.locations.has(source)) {
          throw new DuplicateSourceError(source);
        }
        this.locations.set(source, { segment, localDocId });
      }
    }

    this.checkInvariants();
  }

  get segments(): readonly ISegmentEntry[] {
    return this.entries;
  }

  get segmentCount(): number {
    return this.entries.length;
  }

  get deletedCount(): number {
    return this.entries.reduce((sum, { liveDocs }) => sum + liveDocs.deletedCount, 0);
  }

  get reader(): SegmentedIndexReader {
    this.currentReader ??= new SegmentedIndexReader(this.entries);
    return this.currentReader;
  }

  addBatch(documents: readonly IIndexDocument[]): void {
    if (documents.length === 0) {
      return;
    }

    const segment = buildSegment(documents);
    for (const { source } of documents) {
      if (this.locations.has(source)) {
        throw new DuplicateSourceError(source);
      }
    }

    this.register(segment);
    this.commit([...this.entries, entryWithoutDeletions(segment)]);
  }

  delete(source: string): boolean {
    const location = this.locations.get(source);
    if (location === undefined) {
      return false;
    }

    this.locations.delete(source);
    this.commit(
      this.entries.map((entry) =>
        entry.segment === location.segment
          ? { segment: entry.segment, liveDocs: entry.liveDocs.withDeleted(location.localDocId) }
          : entry,
      ),
    );
    return true;
  }

  forceMerge(): void {
    if (this.entries.length === 0 || (this.entries.length === 1 && this.deletedCount === 0)) {
      return;
    }
    this.commit(this.mergeRange(this.entries, { start: 0, end: this.entries.length }));
  }

  private commit(entries: readonly ISegmentEntry[]): void {
    this.entries = Object.freeze(
      mergeUntilStable(
        entries,
        (current) => this.nextMerge(current),
        (current, range) => this.mergeRange(current, range),
      ),
    );
    this.currentReader = null;
    this.checkInvariants();
  }

  private nextMerge(entries: readonly ISegmentEntry[]): IMergeRange | null {
    return findMerge(
      entries.map(({ liveDocs }) => ({
        liveCount: liveDocs.liveCount,
        deletedCount: liveDocs.deletedCount,
      })),
      this.policy,
    );
  }

  private mergeRange(entries: readonly ISegmentEntry[], range: IMergeRange): ISegmentEntry[] {
    const segment = mergeSegments(entries.slice(range.start, range.end));
    this.register(segment);
    const merged = segment.size === 0 ? [] : [entryWithoutDeletions(segment)];
    return [...entries.slice(0, range.start), ...merged, ...entries.slice(range.end)];
  }

  private register(segment: Segment): void {
    for (const { source, localDocId } of segment.documents()) {
      this.locations.set(source, { segment, localDocId });
    }
  }

  private checkInvariants(): void {
    if (invariantChecksEnabled()) {
      assertSegmentedIndexConsistent(this);
    }
  }
}
