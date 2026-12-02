import type { DocId, ICursor, IDocumentInfo, IPosting } from './types.js';
import { toDocId } from './types.js';

export interface IConsistencyView {
  readonly documentCount: number;
  terms(): Iterable<string>;
  getPostings(term: string): ICursor<IPosting>;
  getDocumentFrequency(term: string): number;
  getTermFrequency(term: string, docId: DocId): number;
  getDocument(docId: DocId): IDocumentInfo | undefined;
}

export function assertIndexConsistent(index: IConsistencyView): void {
  let totalTf = 0;

  for (const term of index.terms()) {
    const postings = index.getPostings(term).toArray();
    if (index.getDocumentFrequency(term) !== postings.length) {
      throw new Error(
        `Index inconsistency: df mismatch for "${term}" (expected ${postings.length}, got ${index.getDocumentFrequency(term)})`,
      );
    }

    let prevDocId = -1;
    for (const posting of postings) {
      if (posting.docId <= prevDocId || posting.docId >= index.documentCount) {
        throw new Error(
          `Index inconsistency: invalid or out-of-order docId ${posting.docId} for term "${term}"`,
        );
      }
      prevDocId = posting.docId;

      let prevPos = 0;
      for (const pos of posting.positions) {
        if (!Number.isInteger(pos) || pos < 1 || pos <= prevPos) {
          throw new Error(
            `Index inconsistency: invalid position ${pos} in doc ${posting.docId} for term "${term}"`,
          );
        }
        prevPos = pos;
      }

      if (index.getTermFrequency(term, posting.docId) !== posting.positions.length) {
        throw new Error(
          `Index inconsistency: tf mismatch for "${term}" in doc ${posting.docId}`,
        );
      }
      totalTf += posting.positions.length;
    }
  }

  let totalDocLength = 0;
  for (let d = 0; d < index.documentCount; d += 1) {
    const doc = index.getDocument(toDocId(d));
    if (doc === undefined) {
      throw new Error(`Index inconsistency: missing document info for docId ${d}`);
    }
    totalDocLength += doc.length;
  }

  if (totalTf !== totalDocLength) {
    throw new Error(
      `Index inconsistency: total term frequency (${totalTf}) does not equal total document length (${totalDocLength})`,
    );
  }
}
