import { InvertedIndex } from '../inverted-index/public-api.js';
import { Segment } from './segment.js';
import {
  toLocalDocId,
  type IIndexDocument,
  type ISegmentDocument,
  type ISegmentPosting,
} from './types.js';

export function buildSegment(documents: readonly IIndexDocument[]): Segment {
  const index = new InvertedIndex();
  const segmentDocuments: ISegmentDocument[] = documents.map(({ source, tokens }) => ({
    localDocId: toLocalDocId(index.addDocument(source, tokens)),
    source,
    length: tokens.length,
  }));

  const postings = new Map<string, ISegmentPosting[]>();
  for (const term of index.terms()) {
    postings.set(
      term,
      Array.from(index.getPostings(term), (posting) => ({
        localDocId: toLocalDocId(posting.docId),
        positions: posting.positions,
      })),
    );
  }

  return new Segment(segmentDocuments, postings);
}
