export type {
  IFuzzyDictionary,
  IFuzzyExpansion,
  IFuzzyExpansionIndex,
  IFuzzyExpansionResult,
  IFuzzyMatch,
} from './types.js';
export { levenshteinDistance } from './levenshtein.js';
export { MAX_FUZZY_DISTANCE, findFuzzyMatches } from './fuzzy-search.js';
export { expandFuzzyTerms } from './fuzzy-expansion.js';
