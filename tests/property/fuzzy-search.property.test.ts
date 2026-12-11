import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  MAX_FUZZY_DISTANCE,
  findFuzzyMatches,
  levenshteinDistance,
  type IFuzzyDictionary,
} from '../../src/domain/fuzzy-search/public-api.js';
import { FC_PARAMS, lowercaseAlnumCharArb } from './arbitraries.js';

const wordArb: fc.Arbitrary<string> = fc.string({
  unit: lowercaseAlnumCharArb,
  minLength: 0,
  maxLength: 10,
});

const dictionaryWordsArb: fc.Arbitrary<string[]> = fc.array(wordArb, {
  minLength: 0,
  maxLength: 40,
});

const smallAlphabetWordArb: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom('a', 'b', 'c'),
  minLength: 0,
  maxLength: 12,
});

describe('Property FuzzySearch', () => {
  test('levenshteinDistance is a metric (non-negative, identity, symmetric, triangle inequality)', () => {
    fc.assert(
      fc.property(wordArb, wordArb, wordArb, (a, b, c) => {
        const dAB = levenshteinDistance(a, b);
        const dBA = levenshteinDistance(b, a);
        const dAC = levenshteinDistance(a, c);
        const dBC = levenshteinDistance(b, c);

        expect(dAB).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(dAB)).toBe(true);
        expect(dAB).toBe(dBA);
        expect(dAB === 0).toBe(a === b);
        expect(dAC).toBeLessThanOrEqual(dAB + dBC);
      }),
      FC_PARAMS,
    );
  });

  test('levenshteinDistance with a maximum distance equals the exact distance capped at one more than the maximum', () => {
    fc.assert(
      fc.property(
        smallAlphabetWordArb,
        smallAlphabetWordArb,
        fc.integer({ min: 0, max: 4 }),
        (a, b, maxDistance) => {
          expect(levenshteinDistance(a, b, maxDistance)).toBe(
            Math.min(levenshteinDistance(a, b), maxDistance + 1),
          );
        },
      ),
      FC_PARAMS,
    );
  });

  test('findFuzzyMatches returns exact match or all unique dictionary words within MAX_FUZZY_DISTANCE sorted by distance then alphabetically', () => {
    fc.assert(
      fc.property(wordArb, dictionaryWordsArb, (query, words) => {
        const dictionary: IFuzzyDictionary = { terms: () => words };
        const actual = findFuzzyMatches(query, dictionary);

        const uniqueWords = [...new Set(words)];
        if (uniqueWords.includes(query)) {
          expect(actual).toStrictEqual([{ term: query, distance: 0 }]);
          return;
        }

        const expected = uniqueWords
          .map((term) => ({ term, distance: levenshteinDistance(query, term) }))
          .filter((match) => match.distance <= MAX_FUZZY_DISTANCE)
          .sort((a, b) =>
            a.distance !== b.distance ? a.distance - b.distance : a.term < b.term ? -1 : 1,
          );

        expect(actual).toStrictEqual(expected);
      }),
      FC_PARAMS,
    );
  });
});
