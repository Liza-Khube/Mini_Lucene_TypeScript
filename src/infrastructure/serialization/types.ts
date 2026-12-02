import type { DocId, ICursor, IDocumentInfo, IPosting } from '../../data/inverted-index/public-api.js';

export interface ISerializableIndex {
  readonly documentCount: number;
  getDocument(docId: DocId): IDocumentInfo | undefined;
  terms(): Iterable<string>;
  getPostings(term: string): ICursor<IPosting>;
}
