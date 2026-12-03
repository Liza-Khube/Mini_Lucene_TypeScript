import {
  InvertedIndex,
  toDocId,
  type DocId,
  type ICursor,
  type IDocumentInfo,
  type IPosting,
} from '../../../../src/data/inverted-index/public-api.js';
import {
  LiveDocs,
  buildSegment,
  type IIndexDocument,
  type ISegmentEntry,
  type Segment,
} from '../../../../src/data/segmented-index/public-api.js';
import { toTokens } from '../inverted-index/fixtures.js';

export type DocSpec = readonly [source: string, text: string];

export interface ISnapshotView {
  readonly documentCount: number;
  readonly termCount: number;
  readonly averageDocumentLength: number;
  terms(): Iterable<string>;
  getDocument(docId: DocId): IDocumentInfo | undefined;
  getPostings(term: string): ICursor<IPosting>;
  getPositions(term: string, docId: DocId): ICursor<number>;
  getDocumentFrequency(term: string): number;
  getTermFrequency(term: string, docId: DocId): number;
}

export const batch = (...docs: readonly DocSpec[]): IIndexDocument[] =>
  docs.map(([source, text]) => ({ source, tokens: toTokens(text) }));

export const segmentOf = (...docs: readonly DocSpec[]): Segment => buildSegment(batch(...docs));

export const entryOf = (segment: Segment, deleted: readonly number[] = []): ISegmentEntry => ({
  segment,
  liveDocs: LiveDocs.fromDeleted(segment.size, deleted),
});

export const rebuiltIndex = (docs: readonly DocSpec[]): InvertedIndex => {
  const index = new InvertedIndex();
  for (const [source, text] of docs) {
    index.addDocument(source, toTokens(text));
  }
  return index;
};

export const viewSnapshot = (view: ISnapshotView) => {
  const terms = [...view.terms()].sort();
  return {
    documentCount: view.documentCount,
    termCount: view.termCount,
    averageDocumentLength: view.averageDocumentLength,
    documents: Array.from({ length: view.documentCount }, (_, d) => view.getDocument(toDocId(d))),
    terms,
    postings: terms.map((term) => ({
      term,
      df: view.getDocumentFrequency(term),
      postings: view
        .getPostings(term)
        .toArray()
        .map((posting) => ({
          docId: posting.docId,
          positions: [...posting.positions],
          tf: view.getTermFrequency(term, posting.docId),
          cursorPositions: view.getPositions(term, posting.docId).toArray(),
        })),
    })),
  };
};

export const segmentContent = (segment: Segment) => ({
  size: segment.size,
  totalLength: segment.totalLength,
  documents: segment.documents().map((doc) => ({ ...doc })),
  terms: [...segment.terms()],
  postings: segment.terms().map((term) => ({
    term,
    postings: segment.getPostings(term).map((posting) => ({
      localDocId: posting.localDocId,
      positions: [...posting.positions],
    })),
  })),
});
