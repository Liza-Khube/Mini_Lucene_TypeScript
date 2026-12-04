import { describe, expect, test } from 'vitest';
import {
  SearchEngine,
  type IDocumentInput,
  type IPruningOptions,
  type ISearchEngineOptions,
  type SearchResult,
} from '../../../../src/application/search-engine/public-api.js';
import { README_CORPUS } from './fixtures.js';

// 200 documents of length 3; "rare" in doc000..doc009, "common" in all of them
const LARGE_CORPUS: readonly IDocumentInput[] = Array.from({ length: 200 }, (_, i) => ({
  source: `doc${String(i).padStart(3, '0')}.txt`,
  rawText: i < 10 ? 'rare common pad' : 'common pad pad',
}));

interface IOkSearchResult {
  readonly totalHits: number;
  readonly scoredDocuments: number;
  readonly hits: SearchResult['hits'];
}

function okResult(result: SearchResult): IOkSearchResult {
  if (result.status !== 'ok') {
    throw new Error(`expected status ok, got ${result.status}`);
  }
  return { totalHits: result.totalHits, scoredDocuments: result.scoredDocuments, hits: result.hits };
}

function indexedEngine(
  documents: readonly IDocumentInput[],
  options: ISearchEngineOptions = {},
): SearchEngine {
  const engine = new SearchEngine({ ...options, clock: () => 0 });
  engine.indexDocuments(documents);
  return engine;
}

const search = (engine: SearchEngine, query: string, topK?: number): IOkSearchResult =>
  okResult(engine.search(query, topK === undefined ? {} : { topK }));

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe('Application SearchEngine dynamic pruning', () => {
  describe('constructor options', () => {
    test.each([
      { pruning: { blockSize: 0 }, expectedMessage: 'blockSize must be a positive integer, got 0' },
      { pruning: { blockSize: 2.5 }, expectedMessage: 'blockSize must be a positive integer, got 2.5' },
      {
        pruning: { strategy: 'fastest' },
        expectedMessage:
          'pruning strategy must be one of auto, block-max-wand, max-score, exhaustive, got fastest',
      },
    ])('should throw RangeError for pruning $pruning', ({ pruning, expectedMessage }) => {
      const caught = captureError(
        () => new SearchEngine({ pruning: pruning as IPruningOptions }),
      );

      expect(caught).toBeInstanceOf(RangeError);
      expect(caught).toMatchObject({ message: expectedMessage });
    });

    test('should snapshot pruning options so later caller mutations have no effect', () => {
      const pruning: { strategy: 'auto' | 'exhaustive' } = { strategy: 'auto' };
      const engine = new SearchEngine({ pruning, clock: () => 0 });
      pruning.strategy = 'exhaustive';
      engine.indexDocuments(LARGE_CORPUS);

      expect(search(engine, 'rare OR common').scoredDocuments).toBe(10);
    });
  });

  describe('pruned queries', () => {
    const auto = indexedEngine(LARGE_CORPUS);
    const exhaustive = indexedEngine(LARGE_CORPUS, { pruning: { strategy: 'exhaustive' } });

    test('should score 10 of 200 matching documents for an OR of a rare and a common term', () => {
      const result = search(auto, 'rare OR common');

      expect(result.totalHits).toBe(200);
      expect(result.scoredDocuments).toBe(10);
      expect(result.hits.map((hit) => hit.source)).toStrictEqual(
        LARGE_CORPUS.slice(0, 10).map((doc) => doc.source),
      );
      expect(result.hits).toStrictEqual(search(exhaustive, 'rare OR common').hits);
    });

    test('should score every matching document with the exhaustive strategy', () => {
      const result = search(exhaustive, 'rare OR common');

      expect(result.totalHits).toBe(200);
      expect(result.scoredDocuments).toBe(200);
    });

    test.each(['block-max-wand', 'max-score'] as const)(
      'should give the same hits as the exhaustive strategy with %s and blocks of 1',
      (strategy) => {
        const forced = indexedEngine(LARGE_CORPUS, { pruning: { strategy, blockSize: 1 } });

        for (const query of ['rare OR common', 'common', 'pad OR rare', 'rare OR pad OR common']) {
          expect(search(forced, query, 7).hits).toStrictEqual(search(exhaustive, query, 7).hits);
          expect(search(forced, query, 7).totalHits).toBe(search(exhaustive, query, 7).totalHits);
        }
      },
    );

    test('should prune an OR whose operand is a fuzzy expansion', () => {
      const result = search(auto, 'rarr~ OR common');

      expect(result.totalHits).toBe(200);
      expect(result.scoredDocuments).toBe(10);
      expect(result.hits).toStrictEqual(search(exhaustive, 'rarr~ OR common').hits);
    });

    test('should score ties with the K-th document and skip the rest', () => {
      const result = search(auto, 'rare OR common', 5);

      expect(result.totalHits).toBe(200);
      expect(result.scoredDocuments).toBe(10);
      expect(result.hits).toStrictEqual(search(exhaustive, 'rare OR common', 5).hits);
    });

    test('should score nothing for topK 0 but still count the matches', () => {
      expect(search(auto, 'rare OR common', 0)).toStrictEqual({
        totalHits: 200,
        scoredDocuments: 0,
        hits: [],
      });
      expect(search(exhaustive, 'rare OR common', 0)).toStrictEqual({
        totalHits: 200,
        scoredDocuments: 0,
        hits: [],
      });
    });

    test('should count all matches when the terms are missing from the index', () => {
      expect(search(auto, 'unicorn OR dragon')).toStrictEqual({
        totalHits: 0,
        scoredDocuments: 0,
        hits: [],
      });
    });
  });

  describe('queries that are not pruned', () => {
    const auto = indexedEngine(LARGE_CORPUS);

    test.each([
      { query: 'common pad', totalHits: 200 },
      { query: 'common AND pad', totalHits: 200 },
      { query: 'common AND NOT rare', totalHits: 190 },
      { query: '"common pad"', totalHits: 200 },
      { query: 'rare OR "common pad"', totalHits: 200 },
      { query: 'NOT rare', totalHits: 190 },
    ])('should score every match of $query', ({ query, totalHits }) => {
      const result = search(auto, query);

      expect(result.totalHits).toBe(totalHits);
      expect(result.scoredDocuments).toBe(totalHits);
    });
  });

  describe('incremental updates', () => {
    test('should keep pruning after delete, merge and add', () => {
      const engine = indexedEngine(LARGE_CORPUS, { mergePolicy: { mergeFactor: 10 } });
      const fresh = (documents: readonly IDocumentInput[]): IOkSearchResult =>
        search(indexedEngine(documents, { pruning: { strategy: 'exhaustive' } }), 'rare OR common', 5);

      engine.delete('doc000.txt');
      const live = LARGE_CORPUS.slice(1);
      const afterDelete = search(engine, 'rare OR common', 5);
      expect(afterDelete.totalHits).toBe(199);
      expect(afterDelete.scoredDocuments).toBe(9);
      expect(afterDelete.hits).toStrictEqual(fresh(live).hits);

      engine.merge();
      expect(search(engine, 'rare OR common', 5)).toStrictEqual(afterDelete);

      const added = { source: 'new.txt', rawText: 'common pad pad' };
      engine.addDocuments([added]);
      const afterAdd = search(engine, 'rare OR common', 5);
      expect(afterAdd.totalHits).toBe(200);
      expect(afterAdd.scoredDocuments).toBe(9);
      expect(afterAdd.hits).toStrictEqual(fresh([...live, added]).hits);
    });
  });

  describe('small collections', () => {
    test('should score every match when topK is not below the number of matches', () => {
      const engine = indexedEngine(README_CORPUS);

      const result = search(engine, 'people OR soup');

      expect(result.totalHits).toBe(4);
      expect(result.scoredDocuments).toBe(4);
    });
  });
});
