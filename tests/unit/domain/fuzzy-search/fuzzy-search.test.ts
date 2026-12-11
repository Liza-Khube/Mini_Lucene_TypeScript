import { describe, expect, test, vi } from 'vitest';
import { InvertedIndex } from '../../../../src/data/inverted-index/public-api.js';
import {
  MAX_FUZZY_DISTANCE,
  findFuzzyMatches,
  levenshteinDistance,
} from '../../../../src/domain/fuzzy-search/public-api.js';
import type { IFuzzyDictionary, IFuzzyMatch } from '../../../../src/domain/fuzzy-search/public-api.js';

vi.mock('../../../../src/domain/fuzzy-search/levenshtein.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/domain/fuzzy-search/levenshtein.js')>();
  return { ...actual, levenshteinDistance: vi.fn(actual.levenshteinDistance) };
});

const dictionaryOf = (...terms: string[]): IFuzzyDictionary => ({ terms: () => terms });

const termsOf = (matches: readonly IFuzzyMatch[]): string[] => matches.map((m) => m.term);

describe('Domain Fuzzy search', () => {
  describe('constants', () => {
    test('should fix the maximum edit distance at 2', () => {
      expect(MAX_FUZZY_DISTANCE).toBe(2);
    });
  });

  describe('levenshteinDistance', () => {
    test.each([
      { a: 'kitten', b: 'sitting', expected: 3 },
      { a: 'flaw', b: 'lawn', expected: 2 },
      { a: 'saturday', b: 'sunday', expected: 3 },
      { a: 'book', b: 'back', expected: 2 },
      { a: 'gumbo', b: 'gambol', expected: 2 },
      { a: 'intention', b: 'execution', expected: 5 },
    ])('should return $expected for the classic pair "$a" and "$b"', ({ a, b, expected }) => {
      expect(levenshteinDistance(a, b)).toBe(expected);
    });

    test.each([
      { a: '', b: '', expected: 0 },
      { a: '', b: 'abc', expected: 3 },
      { a: 'abc', b: '', expected: 3 },
      { a: '', b: 'a', expected: 1 },
    ])('should return $expected for the empty-string case "$a" and "$b"', ({ a, b, expected }) => {
      expect(levenshteinDistance(a, b)).toBe(expected);
    });

    test.each(['cat', 'a', '42', 'people', 'x'.repeat(50)])(
      'should return 0 for two identical strings %j',
      (word) => {
        expect(levenshteinDistance(word, word)).toBe(0);
      },
    );

    test.each([
      { name: 'one substitution', a: 'abc', b: 'abd', expected: 1 },
      { name: 'one substitution at the start', a: 'abc', b: 'xbc', expected: 1 },
      { name: 'one insertion at the end', a: 'abc', b: 'abcd', expected: 1 },
      { name: 'one insertion at the start', a: 'abc', b: 'xabc', expected: 1 },
      { name: 'one insertion in the middle', a: 'abc', b: 'abxc', expected: 1 },
      { name: 'one deletion at the end', a: 'abcd', b: 'abc', expected: 1 },
      { name: 'one deletion at the start', a: 'xabc', b: 'abc', expected: 1 },
      { name: 'one deletion in the middle', a: 'abxc', b: 'abc', expected: 1 },
    ])('should count $name as distance $expected', ({ a, b, expected }) => {
      expect(levenshteinDistance(a, b)).toBe(expected);
    });

    test.each([
      { a: 'ab', b: 'ba' },
      { a: 'cat', b: 'tac' },
      { a: 'cat', b: 'act' },
    ])(
      'should count the swap of adjacent or distant characters in "$a" -> "$b" as 2 edits (no transposition operation)',
      ({ a, b }) => {
        expect(levenshteinDistance(a, b)).toBe(2);
      },
    );

    test.each([
      { a: 'cat', b: 'Cat', expected: 1 },
      { a: 'cat', b: 'CAT', expected: 3 },
    ])(
      'should be case-sensitive (normalization is the Text Analyzer job): "$a" vs "$b" is $expected',
      ({ a, b, expected }) => {
        expect(levenshteinDistance(a, b)).toBe(expected);
      },
    );

    test('should treat digits as ordinary characters', () => {
      expect(levenshteinDistance('2024', '2025')).toBe(1);
      expect(levenshteinDistance('abc1', 'abc')).toBe(1);
    });

    test.each([
      { a: 'kitten', b: 'sitting' },
      { a: 'saturday', b: 'sunday' },
      { a: '', b: 'abc' },
      { a: 'cat', b: 'catt' },
      { a: 'humann', b: 'human' },
    ])('should be symmetric for "$a" and "$b"', ({ a, b }) => {
      expect(levenshteinDistance(a, b)).toBe(levenshteinDistance(b, a));
    });

    test.each([
      { a: 'cat', b: 'cut' },
      { a: 'cat', b: 'dog' },
      { a: 'cat', b: 'cat ' },
      { a: '', b: 'a' },
      { a: 'a', b: 'A' },
    ])('should return a positive distance for the different strings "$a" and "$b"', ({ a, b }) => {
      expect(levenshteinDistance(a, b)).toBeGreaterThan(0);
    });

    test.each([
      { a: 'cat', b: 'cut', c: 'cup' },
      { a: 'kitten', b: 'sitting', c: 'mitten' },
      { a: '', b: 'a', c: 'ab' },
      { a: 'cat', b: 'dog', c: 'dot' },
    ])(
      'should satisfy the triangle inequality for "$a", "$b", "$c"',
      ({ a, b, c }) => {
        expect(levenshteinDistance(a, c)).toBeLessThanOrEqual(
          levenshteinDistance(a, b) + levenshteinDistance(b, c),
        );
      },
    );

    test('should handle long strings without overflow or timeouts', () => {
      const a = 'a'.repeat(1000);
      const b = 'b'.repeat(1000);

      expect(levenshteinDistance(a, b)).toBe(1000);
      expect(levenshteinDistance(a, '')).toBe(1000);
      expect(levenshteinDistance(a, a)).toBe(0);
    });

    test('should not be capped at MAX_FUZZY_DISTANCE', () => {
      expect(levenshteinDistance('cat', 'cathedral')).toBe(6);
    });

    describe('with a maximum distance', () => {
      test.each([
        { a: 'cat', b: 'cat', max: 0, expected: 0 },
        { a: '', b: '', max: 0, expected: 0 },
        { a: 'cat', b: 'cut', max: 0, expected: 1 },
        { a: 'cat', b: 'cut', max: 1, expected: 1 },
        { a: 'flaw', b: 'lawn', max: 2, expected: 2 },
        { a: 'kitten', b: 'sitting', max: 3, expected: 3 },
        { a: 'abc', b: 'xyz', max: 5, expected: 3 },
        { a: 'ab', b: '', max: 2, expected: 2 },
        { a: 'xxab', b: 'ab', max: 2, expected: 2 },
        { a: 'ab', b: 'xxab', max: 2, expected: 2 },
        { a: 'abxxcd', b: 'abcd', max: 2, expected: 2 },
        { a: 'abcd', b: 'abxxcd', max: 2, expected: 2 },
        { a: 'ababababab', b: 'bababababa', max: 2, expected: 2 },
        { a: 'abcdefgh', b: 'bcdefghx', max: 2, expected: 2 },
      ])('should return the distance $expected of "$a" and "$b" that is within $max', ({ a, b, max, expected }) => {
        expect(levenshteinDistance(a, b, max)).toBe(expected);
      });

      test.each([
        { a: 'flaw', b: 'lawn', max: 1 },
        { a: 'ab', b: 'ba', max: 1 },
        { a: 'kitten', b: 'sitting', max: 2 },
        { a: 'abcd', b: 'wxyz', max: 1 },
        { a: 'abcdefgh', b: 'cdefghxy', max: 2 },
        { a: 'abc', b: '', max: 2 },
        { a: '', b: 'abc', max: 2 },
        { a: 'cat', b: 'cat123', max: 2 },
        { a: 'cat123', b: 'cat', max: 2 },
        { a: 'cat', b: 'cathedral', max: 2 },
      ])('should return one more than $max for "$a" and "$b" whose distance is above $max', ({ a, b, max }) => {
        expect(levenshteinDistance(a, b, max)).toBe(max + 1);
      });

      test('should compute the distance of two words of 20 000 letters within the limit', () => {
        expect(levenshteinDistance('ab'.repeat(10_000), 'ba'.repeat(10_000), 2)).toBe(2);
        expect(levenshteinDistance('a'.repeat(20_000), `${'a'.repeat(19_999)}b`, 2)).toBe(1);
        expect(levenshteinDistance('a'.repeat(20_000), 'b'.repeat(20_000), 2)).toBe(3);
      });
    });
  });

  describe('exact match in the dictionary', () => {
    test('should return only the exact term with distance 0 when the term is in the dictionary', () => {
      const dictionary = dictionaryOf('cat', 'cut', 'bat', 'cart', 'dog');

      expect(findFuzzyMatches('cat', dictionary)).toEqual([{ term: 'cat', distance: 0 }]);
    });

    test('should not return similar terms next to an exact match', () => {
      const matches = findFuzzyMatches('cat', dictionaryOf('cat', 'cats', 'ca', 'at'));

      expect(termsOf(matches)).toEqual(['cat']);
    });

    test.each(['cat', 'a', '42', 'people'])(
      'should return exactly one match for the dictionary term "%s" in a larger dictionary',
      (term) => {
        const dictionary = dictionaryOf('cat', 'a', '42', 'people', 'peopl', 'cut', 'b', '43');

        expect(findFuzzyMatches(term, dictionary)).toEqual([{ term, distance: 0 }]);
      },
    );
  });

  describe('similar terms within the maximum distance', () => {
    test('should replace a missing term with the similar dictionary terms (README example "catt")', () => {
      const dictionary = dictionaryOf('cat', 'mat', 'dog');

      expect(findFuzzyMatches('catt', dictionary)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'mat', distance: 2 },
      ]);
    });

    test('should find a single-edit neighbour (README example "humann")', () => {
      const dictionary = dictionaryOf('peopl', 'human', 'soup');

      expect(findFuzzyMatches('humann', dictionary)).toEqual([{ term: 'human', distance: 1 }]);
    });

    test.each([
      { candidate: 'cut', distance: 1 },
      { candidate: 'ca', distance: 1 },
      { candidate: 'at', distance: 1 },
      { candidate: 'ct', distance: 1 },
      { candidate: 'cats', distance: 1 },
      { candidate: 'scat', distance: 1 },
      { candidate: 'coat', distance: 1 },
      { candidate: 'bat', distance: 1 },
      { candidate: 'c', distance: 2 },
      { candidate: 'a', distance: 2 },
      { candidate: 'ab', distance: 2 },
      { candidate: 'bats', distance: 2 },
      { candidate: 'dot', distance: 2 },
      { candidate: 'cow', distance: 2 },
      { candidate: 'tac', distance: 2 },
      { candidate: 'act', distance: 2 },
      { candidate: 'catch', distance: 2 },
      { candidate: 'scats', distance: 2 },
    ])(
      'should match the candidate "$candidate" for "cat" with distance $distance',
      ({ candidate, distance }) => {
        const matches = findFuzzyMatches('cat', dictionaryOf(candidate));

        expect(matches).toEqual([{ term: candidate, distance }]);
      },
    );

    test.each(['dog', 'dig', 'abc', 'bird', 'dogs', 'abcd', 'cattle', 'catcher', 'cathedral'])(
      'should not match the candidate "%s" at a distance greater than 2 from "cat"',
      (candidate) => {
        expect(findFuzzyMatches('cat', dictionaryOf(candidate))).toEqual([]);
      },
    );

    test('should include terms at distance exactly 2 and exclude terms at distance exactly 3', () => {
      const dictionary = dictionaryOf('cattle', 'catch', 'cut', 'dog');

      const matches = findFuzzyMatches('cat', dictionary);

      expect(matches).toEqual([
        { term: 'cut', distance: 1 },
        { term: 'catch', distance: 2 },
      ]);
      expect(levenshteinDistance('cat', 'cattle')).toBe(MAX_FUZZY_DISTANCE + 1);
    });

    test('should report the true edit distance of every returned term', () => {
      const dictionary = dictionaryOf('cart', 'cat', 'cattle', 'mat', 'cut', 'scatter', 'dog');

      const matches = findFuzzyMatches('catt', dictionary);

      expect(matches.length).toBeGreaterThan(0);
      for (const match of matches) {
        expect(match.distance).toBe(levenshteinDistance('catt', match.term));
        expect(match.distance).toBeLessThanOrEqual(MAX_FUZZY_DISTANCE);
        expect(match.distance).toBeGreaterThan(0);
      }
    });

    test('should return every dictionary term within distance 2 and nothing else', () => {
      const words = ['cart', 'cat', 'cattle', 'mat', 'cut', 'scatter', 'dog', 'cats', 'batt', 'ca'];
      const expected = words.filter((w) => levenshteinDistance('catt', w) <= MAX_FUZZY_DISTANCE);

      const matches = findFuzzyMatches('catt', dictionaryOf(...words));

      expect([...termsOf(matches)].sort()).toEqual([...expected].sort());
      expect(termsOf(matches)).not.toContain('dog');
      expect(termsOf(matches)).not.toContain('scatter');
    });

    test('should treat digits as ordinary characters when matching', () => {
      const dictionary = dictionaryOf('2024', '2025', '2999', '1999');

      expect(findFuzzyMatches('2023', dictionary)).toEqual([
        { term: '2024', distance: 1 },
        { term: '2025', distance: 1 },
      ]);
    });

    test('should not impose a limit on the number of matches', () => {
      const words = Array.from({ length: 10 }, (_, i) => `cat${i}`);

      const matches = findFuzzyMatches('cat', dictionaryOf(...words));

      expect(matches).toHaveLength(10);
      expect(matches.every((m) => m.distance === 1)).toBe(true);
    });
  });

  describe('length difference between the term and a candidate', () => {
    const LONG_WORD = 'ab'.repeat(500);

    test.each([
      { name: 'a longer candidate', term: 'cat', candidate: 'cat12' },
      { name: 'a shorter candidate', term: 'cat12', candidate: 'cat' },
      { name: 'a candidate of a long word', term: LONG_WORD, candidate: `${LONG_WORD}xy` },
    ])('should match $name whose length differs by exactly 2', ({ term, candidate }) => {
      expect(findFuzzyMatches(term, dictionaryOf(candidate))).toEqual([{ term: candidate, distance: 2 }]);
    });

    test.each([
      { name: 'a longer candidate', term: 'cat', candidate: 'cat123' },
      { name: 'a shorter candidate', term: 'cat123', candidate: 'cat' },
      { name: 'a candidate of a long word', term: LONG_WORD, candidate: `${LONG_WORD}xyz` },
    ])('should not match $name whose length differs by 3', ({ term, candidate }) => {
      expect(findFuzzyMatches(term, dictionaryOf(candidate))).toEqual([]);
    });

    test('should compute the distance to every candidate only up to MAX_FUZZY_DISTANCE', () => {
      vi.mocked(levenshteinDistance).mockClear();

      findFuzzyMatches('cat', dictionaryOf('', 'ca', 'cart', 'cathedral'));

      expect(vi.mocked(levenshteinDistance).mock.calls).toEqual([
        ['cat', '', MAX_FUZZY_DISTANCE],
        ['cat', 'ca', MAX_FUZZY_DISTANCE],
        ['cat', 'cart', MAX_FUZZY_DISTANCE],
        ['cat', 'cathedral', MAX_FUZZY_DISTANCE],
      ]);
    });

    test('should return no match for a very long word over a dictionary of short terms', () => {
      const words = Array.from({ length: 3000 }, (_, i) => `term${i}`);

      expect(findFuzzyMatches('a'.repeat(100_000), dictionaryOf(...words))).toEqual([]);
    });

    test('should match a very long word against dictionary terms of similar length', () => {
      const word = 'a'.repeat(20_000);
      const close = `${'a'.repeat(19_999)}b`;

      expect(findFuzzyMatches(word, dictionaryOf(close, `${word}bcd`, 'b'.repeat(20_000)))).toEqual([
        { term: close, distance: 1 },
      ]);
    });
  });

  describe('no similar terms', () => {
    test.each(['zzzzzz', 'xylophone', 'dog', 'catcher', 'abcdefgh'])(
      'should return an empty array (not an error) when nothing in the dictionary is within distance 2 of "%s"',
      (term) => {
        const dictionary = dictionaryOf('cat', 'mat', 'people', 'soup');

        expect(() => findFuzzyMatches(term, dictionary)).not.toThrow();
        expect(findFuzzyMatches(term, dictionary)).toEqual([]);
      },
    );

    test.each(['cat', '', 'catt', 'two words', 'ünïcödé', '42'])(
      'should return an empty array for the term %j on an empty dictionary',
      (term) => {
        expect(findFuzzyMatches(term, dictionaryOf())).toEqual([]);
      },
    );
  });

  describe('ordering of results', () => {
    test('should sort matches by distance ascending, then alphabetically', () => {
      const dictionary = dictionaryOf('mat', 'cattle', 'cat', 'cart');

      expect(findFuzzyMatches('catt', dictionary)).toEqual([
        { term: 'cart', distance: 1 },
        { term: 'cat', distance: 1 },
        { term: 'cattle', distance: 2 },
        { term: 'mat', distance: 2 },
      ]);
    });

    test('should put a closer match before a farther one even when the farther one is alphabetically first', () => {
      const dictionary = dictionaryOf('aat', 'cat');

      expect(findFuzzyMatches('cats', dictionary)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'aat', distance: 2 },
      ]);
    });

    test('should return the same result regardless of the dictionary order', () => {
      const words = ['mat', 'cattle', 'cat', 'cart', 'dog', 'batt'];
      const reversed = [...words].reverse();
      const sorted = [...words].sort();

      const expected = findFuzzyMatches('catt', dictionaryOf(...words));

      expect(findFuzzyMatches('catt', dictionaryOf(...reversed))).toEqual(expected);
      expect(findFuzzyMatches('catt', dictionaryOf(...sorted))).toEqual(expected);
    });

    test('should be deterministic across repeated calls', () => {
      const dictionary = dictionaryOf('mat', 'cat', 'cart');

      expect(findFuzzyMatches('catt', dictionary)).toEqual(findFuzzyMatches('catt', dictionary));
    });
  });

  describe('edge cases: terms', () => {
    test('should match terms verbatim without case folding (normalization is the Query Analyzer job)', () => {
      const dictionary = dictionaryOf('cat');

      expect(findFuzzyMatches('Cat', dictionary)).toEqual([{ term: 'cat', distance: 1 }]);
      expect(findFuzzyMatches('CAT', dictionary)).toEqual([]);
    });

    test('should apply the plain distance definition to the empty term (matches terms of length 1..2)', () => {
      const dictionary = dictionaryOf('a', 'ab', 'abc', 'xy');

      expect(findFuzzyMatches('', dictionary)).toEqual([
        { term: 'a', distance: 1 },
        { term: 'ab', distance: 2 },
        { term: 'xy', distance: 2 },
      ]);
    });

    test('should match a one-character term against terms of up to 3 characters', () => {
      const dictionary = dictionaryOf('b', 'ab', 'abc', 'abcd');

      expect(findFuzzyMatches('a', dictionary)).toEqual([
        { term: 'ab', distance: 1 },
        { term: 'b', distance: 1 },
        { term: 'abc', distance: 2 },
      ]);
    });

    test.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])(
      'should handle the dictionary term "%s" that collides with an Object.prototype member',
      (term) => {
        expect(findFuzzyMatches(term, dictionaryOf(term))).toEqual([{ term, distance: 0 }]);
        expect(findFuzzyMatches(term, dictionaryOf('cat'))).toEqual([]);
        expect(findFuzzyMatches('cat', dictionaryOf(term))).toEqual([]);
      },
    );

    test('should not treat a term as exact merely because a prefix or a longer word exists in the dictionary', () => {
      const dictionary = dictionaryOf('cats', 'ca');

      expect(findFuzzyMatches('cat', dictionary)).toEqual([
        { term: 'ca', distance: 1 },
        { term: 'cats', distance: 1 },
      ]);
    });
  });

  describe('input isolation', () => {
    test('should not mutate or reorder the array returned by the dictionary', () => {
      const words = Object.freeze(['mat', 'cattle', 'cat', 'cart']);
      const dictionary: IFuzzyDictionary = { terms: () => words };

      expect(() => findFuzzyMatches('catt', dictionary)).not.toThrow();
      expect(words).toEqual(['mat', 'cattle', 'cat', 'cart']);
    });

    test('should work with a one-shot iterable returned by terms()', () => {
      const dictionary: IFuzzyDictionary = {
        terms: function* () {
          yield 'mat';
          yield 'cat';
          yield 'dog';
        },
      };

      expect(findFuzzyMatches('catt', dictionary)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'mat', distance: 2 },
      ]);
    });

    test('should work with a Set of terms', () => {
      const dictionary: IFuzzyDictionary = { terms: () => new Set(['mat', 'cat', 'dog']) };

      expect(termsOf(findFuzzyMatches('catt', dictionary))).toEqual(['cat', 'mat']);
    });

    test('should deduplicate duplicate candidate terms yielded by the dictionary', () => {
      const dictionary = dictionaryOf('cat', 'mat', 'cat', 'mat', 'dog');

      expect(findFuzzyMatches('catt', dictionary)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'mat', distance: 2 },
      ]);
    });
  });

  describe('output isolation', () => {
    test('should return a fresh array on every call', () => {
      const dictionary = dictionaryOf('cat', 'mat');

      const first = findFuzzyMatches('catt', dictionary);
      first.push({ term: 'intruder', distance: 1 });
      first.length = 0;

      expect(findFuzzyMatches('catt', dictionary)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'mat', distance: 2 },
      ]);
    });

    test('should return a fresh array for the exact match case too', () => {
      const dictionary = dictionaryOf('cat');

      const first = findFuzzyMatches('cat', dictionary);
      first.length = 0;

      expect(findFuzzyMatches('cat', dictionary)).toEqual([{ term: 'cat', distance: 0 }]);
    });
  });

  describe('integration with InvertedIndex as the dictionary', () => {
    const buildIndex = (): InvertedIndex => {
      const index = new InvertedIndex();
      index.addDocument('people.txt', [
        { term: 'cat', position: 1 },
        { term: 'mat', position: 2 },
      ]);
      index.addDocument('b.txt', [
        { term: 'human', position: 1 },
        { term: 'dog', position: 3 },
      ]);
      return index;
    };

    test('should search the terms of all indexed documents', () => {
      const index = buildIndex();

      expect(findFuzzyMatches('catt', index)).toEqual([
        { term: 'cat', distance: 1 },
        { term: 'mat', distance: 2 },
      ]);
      expect(findFuzzyMatches('humann', index)).toEqual([{ term: 'human', distance: 1 }]);
    });

    test('should return only the exact term for a term that is in the index', () => {
      expect(findFuzzyMatches('cat', buildIndex())).toEqual([{ term: 'cat', distance: 0 }]);
    });

    test('should not search document sources, only indexed terms', () => {
      expect(findFuzzyMatches('peopl', buildIndex())).toEqual([]);
    });

    test('should return an empty array for an empty index', () => {
      expect(findFuzzyMatches('catt', new InvertedIndex())).toEqual([]);
    });

    test('should see terms added to the index after an earlier call', () => {
      const index = buildIndex();
      expect(findFuzzyMatches('fish', index)).toEqual([]);

      index.addDocument('c.txt', [{ term: 'fist', position: 1 }]);

      expect(findFuzzyMatches('fish', index)).toEqual([{ term: 'fist', distance: 1 }]);
    });
  });

  describe('larger dictionaries', () => {
    const WORD_COUNT = 2000;

    const buildLargeDictionary = (): IFuzzyDictionary =>
      dictionaryOf(...Array.from({ length: WORD_COUNT }, (_, i) => `term${i}`));

    test('should find all terms within distance 2 and skip those at distance 3 or more', () => {
      const matches = findFuzzyMatches('termx', buildLargeDictionary());

      const distanceOne = matches.filter((m) => m.distance === 1);
      const distanceTwo = matches.filter((m) => m.distance === 2);

      expect(distanceOne).toHaveLength(10);
      expect(distanceTwo).toHaveLength(90);
      expect(matches).toHaveLength(100);
      expect(termsOf(matches).slice(0, 10)).toEqual(
        Array.from({ length: 10 }, (_, i) => `term${i}`),
      );
    });

    test('should return only the exact term for a term that is in a large dictionary', () => {
      expect(findFuzzyMatches('term1500', buildLargeDictionary())).toEqual([
        { term: 'term1500', distance: 0 },
      ]);
    });

    test('should return an empty array for a term far from everything in a large dictionary', () => {
      expect(findFuzzyMatches('zzzzzzzzzz', buildLargeDictionary())).toEqual([]);
    });
  });
});
