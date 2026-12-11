import { describe, expect, test, vi } from 'vitest';

import { InvertedIndex } from '../../../../src/data/inverted-index/public-api.js';
import {
  DEFAULT_BLOCK_SIZE,
  DEFAULT_PRUNING_STRATEGY,
  MAX_BLOCK_MAX_WAND_TERMS,
  PrunedSearcher,
  resolvePruningOptions,
  selectPruningAlgorithm,
  type IPrunedSearcherOptions,
  type IPruningOptions,
  type PruningStrategy,
} from '../../../../src/domain/dynamic-pruning/public-api.js';
import { runBlockMaxWand } from '../../../../src/domain/dynamic-pruning/block-max-wand.js';
import { runMaxScore } from '../../../../src/domain/dynamic-pruning/max-score.js';
import type { ExecutableQueryNode } from '../../../../src/domain/query-analyzer/public-api.js';
import { MissingDocumentError } from '../../../../src/domain/ranking/public-api.js';
import { buildIndex, ids, rankExhaustively, repeat, searchPruned } from './fixtures.js';

vi.mock('../../../../src/domain/dynamic-pruning/block-max-wand.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/domain/dynamic-pruning/block-max-wand.js')>();
  return { ...actual, runBlockMaxWand: vi.fn(actual.runBlockMaxWand) };
});

vi.mock('../../../../src/domain/dynamic-pruning/max-score.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/domain/dynamic-pruning/max-score.js')>();
  return { ...actual, runMaxScore: vi.fn(actual.runMaxScore) };
});

const STRATEGIES = ['block-max-wand', 'max-score', 'auto'] as const;

const LARGE_DOCS = Array.from({ length: 200 }, (_, i) =>
  i < 10 ? 'rare common pad' : 'common pad pad',
);

const SAMPLE_DOCS = ['cat cat dog', 'dog pad', 'cat pad pad pad', 'bird', 'cat dog bird bird'];

interface IInvalidOptionsCase {
  readonly name: string;
  readonly options: IPruningOptions;
  readonly expectedMessage: string;
}

const INVALID_OPTIONS_CASES: readonly IInvalidOptionsCase[] = [
  { name: 'blockSize 0', options: { blockSize: 0 }, expectedMessage: 'blockSize must be a positive integer, got 0' },
  { name: 'negative blockSize', options: { blockSize: -2 }, expectedMessage: 'blockSize must be a positive integer, got -2' },
  { name: 'fractional blockSize', options: { blockSize: 1.5 }, expectedMessage: 'blockSize must be a positive integer, got 1.5' },
  { name: 'NaN blockSize', options: { blockSize: Number.NaN }, expectedMessage: 'blockSize must be a positive integer, got NaN' },
  {
    name: 'Infinity blockSize',
    options: { blockSize: Number.POSITIVE_INFINITY },
    expectedMessage: 'blockSize must be a positive integer, got Infinity',
  },
  {
    name: 'unknown strategy',
    options: { strategy: 'wand' as PruningStrategy },
    expectedMessage:
      'pruning strategy must be one of auto, block-max-wand, max-score, exhaustive, got wand',
  },
  {
    name: 'strategy in upper case',
    options: { strategy: 'AUTO' as PruningStrategy },
    expectedMessage:
      'pruning strategy must be one of auto, block-max-wand, max-score, exhaustive, got AUTO',
  },
];

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

const term = (value: string): ExecutableQueryNode => ({ type: 'term', value, surface: value });

describe('Domain Dynamic Pruning searcher', () => {
  describe('defaults', () => {
    test('should default to the auto strategy, blocks of 128 and Block-Max WAND up to 4 terms', () => {
      expect(DEFAULT_PRUNING_STRATEGY).toBe('auto');
      expect(DEFAULT_BLOCK_SIZE).toBe(128);
      expect(MAX_BLOCK_MAX_WAND_TERMS).toBe(4);
    });
  });

  describe(resolvePruningOptions.name, () => {
    test('should fill in the defaults', () => {
      expect(resolvePruningOptions()).toStrictEqual({ strategy: 'auto', blockSize: 128 });
      expect(resolvePruningOptions({})).toStrictEqual({ strategy: 'auto', blockSize: 128 });
    });

    test.each(['auto', 'block-max-wand', 'max-score', 'exhaustive'] as const)(
      'should accept the strategy %s',
      (strategy) => {
        expect(resolvePruningOptions({ strategy, blockSize: 1 })).toStrictEqual({
          strategy,
          blockSize: 1,
        });
      },
    );

    test.each(INVALID_OPTIONS_CASES)(
      'should throw RangeError for $name',
      ({ options, expectedMessage }) => {
        const caught = captureError(() => resolvePruningOptions(options));

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: expectedMessage });
      },
    );
  });

  describe(selectPruningAlgorithm.name, () => {
    test.each([
      { termCount: 1, algorithm: 'block-max-wand' },
      { termCount: 4, algorithm: 'block-max-wand' },
      { termCount: 5, algorithm: 'max-score' },
      { termCount: 40, algorithm: 'max-score' },
    ])('should choose $algorithm for $termCount terms with the auto strategy', ({ termCount, algorithm }) => {
      expect(selectPruningAlgorithm('auto', termCount)).toBe(algorithm);
    });

    test.each([1, 4, 5, 40])('should keep a forced algorithm for %i terms', (termCount) => {
      expect(selectPruningAlgorithm('block-max-wand', termCount)).toBe('block-max-wand');
      expect(selectPruningAlgorithm('max-score', termCount)).toBe('max-score');
    });
  });

  describe(PrunedSearcher.name, () => {
    describe('constructor validation', () => {
      test.each(INVALID_OPTIONS_CASES)(
        'should throw RangeError for $name',
        ({ options, expectedMessage }) => {
          const caught = captureError(
            () => new PrunedSearcher(buildIndex(SAMPLE_DOCS), options as IPrunedSearcherOptions),
          );

          expect(caught).toBeInstanceOf(RangeError);
          expect(caught).toMatchObject({ message: expectedMessage });
        },
      );

      test.each([
        {
          options: { k1: -1 },
          expectedMessage: 'k1 must be a finite number between 0 and 1000000, got -1',
        },
        { options: { b: 2 }, expectedMessage: 'b must be a finite number between 0 and 1, got 2' },
      ])('should throw RangeError for BM25 options $options', ({ options, expectedMessage }) => {
        const caught = captureError(() => new PrunedSearcher(buildIndex(SAMPLE_DOCS), options));

        expect(caught).toBeInstanceOf(RangeError);
        expect(caught).toMatchObject({ message: expectedMessage });
      });
    });

    describe('shouldPrune', () => {
      test('should prune a term disjunction unless the strategy is exhaustive', () => {
        const index = buildIndex(SAMPLE_DOCS);
        const disjunction: ExecutableQueryNode = { type: 'or', left: term('cat'), right: term('dog') };

        expect(new PrunedSearcher(index).shouldPrune(disjunction)).toBe(true);
        expect(new PrunedSearcher(index, { strategy: 'max-score' }).shouldPrune(term('cat'))).toBe(true);
        expect(new PrunedSearcher(index, { strategy: 'exhaustive' }).shouldPrune(disjunction)).toBe(false);
      });

      test('should not prune a query that is not a term disjunction', () => {
        const conjunction: ExecutableQueryNode = { type: 'and', left: term('cat'), right: term('dog') };

        expect(new PrunedSearcher(buildIndex(SAMPLE_DOCS)).shouldPrune(conjunction)).toBe(false);
      });
    });

    describe('search', () => {
      test.each(STRATEGIES)(
        'should score 10 of 200 documents of the large collection with %s',
        (strategy) => {
          const index = buildIndex(LARGE_DOCS);

          const result = searchPruned(index, ['common', 'rare'], 10, { strategy });

          expect(result.documents).toStrictEqual(rankExhaustively(index, ['common', 'rare'], 10));
          expect(ids(result.documents)).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
          expect(result.totalHits).toBe(200);
          expect(result.scoredDocuments).toBe(10);
        },
      );

      test.each(STRATEGIES)('should score nothing for topK 0 with %s', (strategy) => {
        expect(searchPruned(buildIndex(LARGE_DOCS), ['common', 'rare'], 0, { strategy })).toStrictEqual({
          documents: [],
          totalHits: 200,
          scoredDocuments: 0,
        });
      });

      test.each(STRATEGIES)('should return the single best document for topK 1 with %s', (strategy) => {
        const index = buildIndex(SAMPLE_DOCS);

        const result = searchPruned(index, ['bird', 'cat'], 1, { strategy, blockSize: 1 });

        expect(result.documents).toStrictEqual(rankExhaustively(index, ['bird', 'cat'], 1));
        expect(result.totalHits).toBe(4);
      });

      test.each(STRATEGIES)('should score every match when topK is above the match count with %s', (strategy) => {
        const index = buildIndex(SAMPLE_DOCS);

        const result = searchPruned(index, ['cat', 'dog'], 10, { strategy, blockSize: 2 });

        expect(result.documents).toStrictEqual(rankExhaustively(index, ['cat', 'dog'], 10));
        expect(ids(result.documents)).toHaveLength(4);
        expect(result.totalHits).toBe(4);
        expect(result.scoredDocuments).toBe(4);
      });

      test('should give the same results with 4 terms and 5 terms under every strategy', () => {
        const index = buildIndex([
          'a b c d e',
          'a a pad',
          'b b b',
          'c pad pad pad',
          'd d',
          'e e e e',
          'a e',
          'pad',
        ]);
        const fourTerms = ['a', 'b', 'c', 'd'];
        const fiveTerms = ['a', 'b', 'c', 'd', 'e'];

        for (const strategy of STRATEGIES) {
          expect(searchPruned(index, fourTerms, 2, { strategy, blockSize: 1 }).documents).toStrictEqual(
            rankExhaustively(index, fourTerms, 2),
          );
          expect(searchPruned(index, fiveTerms, 2, { strategy, blockSize: 1 }).documents).toStrictEqual(
            rankExhaustively(index, fiveTerms, 2),
          );
        }
      });

      test.each([
        {
          name: 'four dictionary terms with a repeated and a missing term',
          terms: ['a', 'b', 'missing', 'c', 'd', 'a'],
          wandCalls: 1,
          maxScoreCalls: 0,
        },
        { name: 'five dictionary terms', terms: ['a', 'b', 'c', 'd', 'e'], wandCalls: 0, maxScoreCalls: 1 },
      ])(
        'should choose the algorithm by the distinct dictionary terms for $name with the auto strategy',
        ({ terms, wandCalls, maxScoreCalls }) => {
          vi.mocked(runBlockMaxWand).mockClear();
          vi.mocked(runMaxScore).mockClear();

          searchPruned(buildIndex(['a b c d e', 'a pad']), terms, 1);

          expect(vi.mocked(runBlockMaxWand)).toHaveBeenCalledTimes(wandCalls);
          expect(vi.mocked(runMaxScore)).toHaveBeenCalledTimes(maxScoreCalls);
        },
      );

      test('should ignore repeated and missing terms', () => {
        const index = buildIndex(SAMPLE_DOCS);

        const result = searchPruned(index, ['dog', 'missing', 'cat', 'dog', 'cat'], 3);

        expect(result).toStrictEqual(searchPruned(index, ['cat', 'dog'], 3));
        expect(result.documents).toStrictEqual(rankExhaustively(index, ['cat', 'dog'], 3));
        expect(result.totalHits).toBe(4);
      });

      test('should count the df of a single term as the number of matches', () => {
        const result = searchPruned(buildIndex(SAMPLE_DOCS), ['missing', 'cat'], 1);

        expect(result.totalHits).toBe(3);
      });

      test('should return an empty result for no terms', () => {
        expect(searchPruned(buildIndex(SAMPLE_DOCS), [], 5)).toStrictEqual({
          documents: [],
          totalHits: 0,
          scoredDocuments: 0,
        });
      });

      test('should return an empty result for an empty index', () => {
        expect(searchPruned(new InvertedIndex(), ['cat', 'dog'], 5)).toStrictEqual({
          documents: [],
          totalHits: 0,
          scoredDocuments: 0,
        });
      });

      test('should match exhaustive scores bit for bit for custom k1 and b', () => {
        const index = buildIndex([
          [...repeat('cat', 3), ...repeat('pad', 9)],
          ['cat', 'dog'],
          [...repeat('dog', 5), 'pad'],
          ['cat', ...repeat('dog', 2), ...repeat('pad', 4)],
          ['bird'],
        ]);
        const options = { k1: 2.5, b: 0.3, blockSize: 2 };

        for (const strategy of STRATEGIES) {
          const result = searchPruned(index, ['dog', 'cat'], 2, { ...options, strategy });

          expect(result.documents).toStrictEqual(rankExhaustively(index, ['cat', 'dog'], 2, options));
        }
      });

      test('should not mutate the query terms', () => {
        const terms: readonly string[] = Object.freeze(['dog', 'cat']);

        searchPruned(buildIndex(SAMPLE_DOCS), terms, 2);

        expect(terms).toStrictEqual(['dog', 'cat']);
      });

      test('should be reusable and build the impacts of a term only once', () => {
        const index = buildIndex(LARGE_DOCS);
        const getPostings = vi.spyOn(index, 'getPostings');
        const searcher = new PrunedSearcher(index);

        const first = searcher.search(['rare', 'common'], 5);
        const second = searcher.search(['rare', 'common'], 5);
        const rareOnly = searcher.search(['rare'], 3);

        expect(second).toStrictEqual(first);
        expect(ids(rareOnly.documents)).toStrictEqual([0, 1, 2]);
        expect(getPostings).toHaveBeenCalledTimes(2);
      });

      test.each(STRATEGIES)(
        'should throw MissingDocumentError with %s when a candidate from cached impacts has no document record',
        (strategy) => {
          const index = buildIndex(SAMPLE_DOCS);
          const searcher = new PrunedSearcher(index, { strategy });
          searcher.search(['cat', 'dog'], 2);
          vi.spyOn(index, 'getDocument').mockReturnValue(undefined);

          expect(() => searcher.search(['cat', 'dog'], 2)).toThrow(MissingDocumentError);
          expect(() => searcher.search(['cat', 'dog'], 2)).toThrow(
            'Document with DocId 0 was not found in the index',
          );
        },
      );
    });
  });
});
