import type { ISegmentDocument, ISegmentPosting, LocalDocId } from './types.js';

const NO_POSTINGS: readonly ISegmentPosting[] = Object.freeze([]);

export class Segment {
  private readonly docs: readonly ISegmentDocument[];
  private readonly postingsByTerm = new Map<string, readonly ISegmentPosting[]>();
  private readonly sortedTerms: readonly string[];
  readonly totalLength: number;

  constructor(
    documents: readonly ISegmentDocument[],
    postings: ReadonlyMap<string, readonly ISegmentPosting[]>,
  ) {
    this.docs = Object.freeze(documents.map((document) => Object.freeze(document)));
    for (const [term, list] of postings) {
      for (const posting of list) {
        Object.freeze(posting.positions);
        Object.freeze(posting);
      }
      this.postingsByTerm.set(term, Object.freeze([...list]));
    }
    this.sortedTerms = Object.freeze([...this.postingsByTerm.keys()].sort());
    this.totalLength = this.docs.reduce((sum, document) => sum + document.length, 0);
  }

  get size(): number {
    return this.docs.length;
  }

  documents(): readonly ISegmentDocument[] {
    return this.docs;
  }

  getDocument(localDocId: LocalDocId): ISegmentDocument | undefined {
    return this.docs[localDocId];
  }

  terms(): readonly string[] {
    return this.sortedTerms;
  }

  getPostings(term: string): readonly ISegmentPosting[] {
    return this.postingsByTerm.get(term) ?? NO_POSTINGS;
  }
}
