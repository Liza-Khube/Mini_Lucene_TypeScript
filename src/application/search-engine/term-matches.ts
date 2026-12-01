import type { DocId, InvertedIndex } from '../../data/inverted-index/public-api.js';
import type { IPositiveTerm } from '../../domain/query-analyzer/public-api.js';
import type { ITermMatch } from './types.js';

export function collectTermMatches(
  index: InvertedIndex,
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
