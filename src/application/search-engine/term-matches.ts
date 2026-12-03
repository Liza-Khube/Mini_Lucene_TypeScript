import type { DocId, ICursor } from '../../data/inverted-index/public-api.js';
import type { IPositiveTerm } from '../../domain/query-analyzer/public-api.js';
import type { ITermMatch } from './types.js';

export interface IPositionIndex {
  getPositions(term: string, docId: DocId): ICursor<number>;
}

export function collectTermMatches(
  index: IPositionIndex,
  docId: DocId,
  positiveTerms: readonly IPositiveTerm[],
): ITermMatch[] {
  const matches: ITermMatch[] = [];

  for (const { indexedTerm, surface } of positiveTerms) {
    const positions = index.getPositions(indexedTerm, docId).toArray();
    if (positions.length === 0) {
      continue;
    }

    matches.push({
      term: surface,
      indexedTerm,
      positions,
    });
  }

  return matches;
}
