import { vi } from 'vitest';
import { InvertedIndex, toDocId, type DocId } from '../../../../src/data/inverted-index/public-api.js';
import {
  PrunedSearcher,
  TermCursor,
  type IPrunedResult,
  type IPrunedSearcherOptions,
} from '../../../../src/domain/dynamic-pruning/public-api.js';
import {
  Bm25Ranker,
  type IBm25Options,
  type IScoredDocument,
} from '../../../../src/domain/ranking/public-api.js';

const words = (text: string): string[] => {
  const trimmed = text.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
};

export const repeat = (term: string, times: number): string[] => Array<string>(times).fill(term);

export function buildIndex(docs: readonly (string | readonly string[])[]): InvertedIndex {
  const index = new InvertedIndex();
  docs.forEach((doc, docNumber) => {
    const terms = typeof doc === 'string' ? words(doc) : doc;
    index.addDocument(
      `doc${docNumber}.txt`,
      terms.map((term, offset) => ({ term, position: offset + 1 })),
    );
  });
  return index;
}

export function matchingDocIds(index: InvertedIndex, terms: readonly string[]): Set<DocId> {
  const docIds = new Set<number>();
  for (const term of terms) {
    for (const posting of index.getPostings(term)) {
      docIds.add(posting.docId);
    }
  }
  return new Set([...docIds].sort((a, b) => a - b).map((docId) => toDocId(docId)));
}

export function rankExhaustively(
  index: InvertedIndex,
  terms: readonly string[],
  topK: number,
  options: IBm25Options = {},
): IScoredDocument[] {
  return new Bm25Ranker(index, options).rank(matchingDocIds(index, terms), terms, topK);
}

export function searchPruned(
  index: InvertedIndex,
  terms: readonly string[],
  topK: number,
  options: IPrunedSearcherOptions = {},
): IPrunedResult {
  return new PrunedSearcher(index, options).search(terms, topK);
}

export const ids = (documents: readonly IScoredDocument[]): number[] =>
  documents.map((document) => document.docId);

const MAX_STALLED_MOVES = 1_000;

export function stallCursors(): void {
  let moves = 0;
  const stall = (): void => {
    moves += 1;
    if (moves > MAX_STALLED_MOVES) {
      throw new Error(`cursors were moved ${MAX_STALLED_MOVES} times without progress`);
    }
  };
  vi.spyOn(TermCursor.prototype, 'next').mockImplementation(stall);
  vi.spyOn(TermCursor.prototype, 'advanceTo').mockImplementation(stall);
}
