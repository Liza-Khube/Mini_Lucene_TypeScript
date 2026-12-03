import type { DocId, ICursor, IPosting } from '../../data/inverted-index/public-api.js';
import type { ISegmentEntry } from '../../data/segmented-index/public-api.js';

export interface ISerializableDocument {
  readonly source: string;
  readonly length: number;
}

export interface ISerializableIndex {
  readonly documentCount: number;
  getDocument(docId: DocId): ISerializableDocument | undefined;
  terms(): Iterable<string>;
  getPostings(term: string): ICursor<IPosting>;
}

export interface ISerializableSegmentedIndex {
  readonly segments: readonly ISegmentEntry[];
}
