import { levenshteinDistance } from './levenshtein.js';
import type { IFuzzyDictionary, IFuzzyMatch } from './types.js';

export const MAX_FUZZY_DISTANCE = 2;

function compareFuzzyMatches(a: IFuzzyMatch, b: IFuzzyMatch): number {
  if (a.distance !== b.distance) {
    return a.distance - b.distance;
  }
  return a.term < b.term ? -1 : 1;
}

export function findFuzzyMatches(term: string, dictionary: IFuzzyDictionary): IFuzzyMatch[] {
  const seen = new Set<string>();
  const matches: IFuzzyMatch[] = [];

  for (const candidate of dictionary.terms()) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);

    if (candidate === term) {
      return [{ term, distance: 0 }];
    }
    if (Math.abs(candidate.length - term.length) > MAX_FUZZY_DISTANCE) {
      continue;
    }

    const distance = levenshteinDistance(term, candidate);
    if (distance <= MAX_FUZZY_DISTANCE) {
      matches.push({ term: candidate, distance });
    }
  }

  matches.sort(compareFuzzyMatches);
  return matches;
}
