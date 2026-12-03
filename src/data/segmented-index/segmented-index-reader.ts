import {
  createArrayCursor,
  createEmptyCursor,
  toDocId,
  type DocId,
  type ICursor,
  type IDocumentInfo,
  type IPosting,
} from '../inverted-index/public-api.js';
import type { ISegmentEntry } from './types.js';

function findPosting(postings: readonly IPosting[], docId: DocId): IPosting | undefined {
  let low = 0;
  let high = postings.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const posting = postings[mid]!;
    if (posting.docId === docId) {
      return posting;
    }
    if (posting.docId < docId) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return undefined;
}

export class SegmentedIndexReader {
  private readonly entries: readonly ISegmentEntry[];
  private readonly liveBases: readonly number[];
  private readonly postingsCache = new Map<string, readonly IPosting[]>();
  private liveTermsCache: readonly string[] | null = null;
  readonly documentCount: number;
  readonly averageDocumentLength: number;

  constructor(entries: readonly ISegmentEntry[]) {
    this.entries = Object.freeze([...entries]);

    const liveBases: number[] = [];
    let documentCount = 0;
    let totalLength = 0;
    for (const { segment, liveDocs } of this.entries) {
      liveBases.push(documentCount);
      documentCount += liveDocs.liveCount;
      totalLength += segment.totalLength;
      for (const localDocId of liveDocs.deletedIds()) {
        totalLength -= segment.getDocument(localDocId)!.length;
      }
    }

    this.liveBases = Object.freeze(liveBases);
    this.documentCount = documentCount;
    this.averageDocumentLength = documentCount === 0 ? 0 : totalLength / documentCount;
  }

  get termCount(): number {
    return this.liveTerms().length;
  }

  terms(): IterableIterator<string> {
    return this.liveTerms().values();
  }

  getDocument(docId: DocId): IDocumentInfo | undefined {
    if (docId >= this.documentCount) {
      return undefined;
    }

    const segmentIndex = this.segmentIndexOf(docId);
    const { segment, liveDocs } = this.entries[segmentIndex]!;
    const document = segment.getDocument(liveDocs.localIdAt(docId - this.liveBases[segmentIndex]!))!;
    return Object.freeze({ docId, source: document.source, length: document.length });
  }

  getPostings(term: string): ICursor<IPosting> {
    return createArrayCursor(this.livePostings(term));
  }

  getPositions(term: string, docId: DocId): ICursor<number> {
    const posting = findPosting(this.livePostings(term), docId);
    return posting === undefined ? createEmptyCursor<number>() : createArrayCursor(posting.positions);
  }

  getTermFrequency(term: string, docId: DocId): number {
    return findPosting(this.livePostings(term), docId)?.positions.length ?? 0;
  }

  getDocumentFrequency(term: string): number {
    return this.livePostings(term).length;
  }

  private segmentIndexOf(docId: DocId): number {
    let low = 0;
    let high = this.liveBases.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (this.liveBases[mid]! <= docId) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return low;
  }

  private livePostings(term: string): readonly IPosting[] {
    const cached = this.postingsCache.get(term);
    if (cached !== undefined) {
      return cached;
    }

    const postings: IPosting[] = [];
    for (let i = 0; i < this.entries.length; i += 1) {
      const { segment, liveDocs } = this.entries[i]!;
      for (const posting of segment.getPostings(term)) {
        const ordinal = liveDocs.liveOrdinal(posting.localDocId);
        if (ordinal !== undefined) {
          postings.push(
            Object.freeze({ docId: toDocId(this.liveBases[i]! + ordinal), positions: posting.positions }),
          );
        }
      }
    }

    const frozen = Object.freeze(postings);
    this.postingsCache.set(term, frozen);
    return frozen;
  }

  private liveTerms(): readonly string[] {
    if (this.liveTermsCache === null) {
      const terms = new Set<string>();
      for (const { segment, liveDocs } of this.entries) {
        for (const term of segment.terms()) {
          if (segment.getPostings(term).some((posting) => liveDocs.isLive(posting.localDocId))) {
            terms.add(term);
          }
        }
      }
      this.liveTermsCache = Object.freeze([...terms]);
    }
    return this.liveTermsCache;
  }
}
