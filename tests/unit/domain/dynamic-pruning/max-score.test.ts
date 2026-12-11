import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildIndex, ids, rankExhaustively, searchPruned, stallCursors } from './fixtures.js';

const MAX_SCORE = { strategy: 'max-score', b: 0 } as const;

const DISCARD_DOCS = ['rare rare common', 'common', 'common', 'rare', 'common', 'common'];

const NON_ESSENTIAL_HIT_DOCS = ['rare common', 'common', 'rare rare common', 'common', 'common'];

const ORDER_DOCS = ['c c', 'b c', 'b a', 'b a', 'b a', 'a', 'a', 'a', 'a', 'a'];

const REVERSED_NAME_DOCS = ['x x', 'y x', 'y z', 'y z', 'y z', 'z', 'z', 'z', 'z', 'z'];

describe('Domain Dynamic Pruning MaxScore', () => {
  test('should drop a candidate whose partial score and remaining bounds cannot compete', () => {
    const index = buildIndex(DISCARD_DOCS);

    const result = searchPruned(index, ['rare', 'common'], 1, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['rare', 'common'], 1, { b: 0 }));
    expect(ids(result.documents)).toStrictEqual([0]);
    expect(result.totalHits).toBe(6);
    expect(result.scoredDocuments).toBe(1);
  });

  test('should add the contribution of a non-essential term found on the candidate', () => {
    const index = buildIndex(NON_ESSENTIAL_HIT_DOCS);

    const result = searchPruned(index, ['common', 'rare'], 1, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['common', 'rare'], 1, { b: 0 }));
    expect(ids(result.documents)).toStrictEqual([2]);
    expect(result.totalHits).toBe(5);
    expect(result.scoredDocuments).toBe(2);
  });

  test('should check non-essential terms from the largest bound down', () => {
    const index = buildIndex(ORDER_DOCS);

    const result = searchPruned(index, ['a', 'b', 'c'], 1, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['a', 'b', 'c'], 1, { b: 0 }));
    expect(ids(result.documents)).toStrictEqual([1]);
    expect(result.totalHits).toBe(10);
    expect(result.scoredDocuments).toBe(2);
  });

  test('should order terms by bound, not by name, before splitting them', () => {
    const index = buildIndex(REVERSED_NAME_DOCS);

    const result = searchPruned(index, ['x', 'y', 'z'], 1, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['x', 'y', 'z'], 1, { b: 0 }));
    expect(ids(result.documents)).toStrictEqual([1]);
    expect(result.totalHits).toBe(10);
    expect(result.scoredDocuments).toBe(2);
  });

  test('should score every match while fewer than topK documents are collected', () => {
    const index = buildIndex(ORDER_DOCS);

    const result = searchPruned(index, ['a', 'b', 'c'], 10, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['a', 'b', 'c'], 10, { b: 0 }));
    expect(result.scoredDocuments).toBe(10);
  });

  test('should keep the essential terms after the threshold rises when they can still compete', () => {
    const index = buildIndex(DISCARD_DOCS);

    const result = searchPruned(index, ['rare', 'common'], 2, MAX_SCORE);

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['rare', 'common'], 2, { b: 0 }));
    expect(ids(result.documents)).toStrictEqual([0, 3]);
  });

  test('should score nothing for topK 0 because every term is non-essential', () => {
    const index = buildIndex(ORDER_DOCS);

    expect(searchPruned(index, ['a', 'b', 'c'], 0, MAX_SCORE)).toStrictEqual({
      documents: [],
      totalHits: 10,
      scoredDocuments: 0,
    });
  });

  test('should give the same results as the exhaustive ranker for k1 = 0, where all scores tie', () => {
    const index = buildIndex(['a b', 'a', 'b b b', 'a a', 'b', 'c']);

    const result = searchPruned(index, ['a', 'b', 'c'], 2, { ...MAX_SCORE, k1: 0 });

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['a', 'b', 'c'], 2, { k1: 0, b: 0 }));
  });

  test('should score every document of a single term whose bound equals the threshold, even with blocks of 1', () => {
    const index = buildIndex([['a', 'a', 'a'], 'a', 'a', 'a', 'a', 'a']);

    const result = searchPruned(index, ['a'], 1, { ...MAX_SCORE, blockSize: 1 });

    expect(result.documents).toStrictEqual(rankExhaustively(index, ['a'], 1, { b: 0 }));
    expect(result.scoredDocuments).toBe(6);
  });

  test('should ignore block sizes, which MaxScore does not use', () => {
    const index = buildIndex(ORDER_DOCS);

    for (const blockSize of [1, 2, 128]) {
      const result = searchPruned(index, ['a', 'b', 'c'], 1, { ...MAX_SCORE, blockSize });

      expect(result.scoredDocuments).toBe(2);
    }
  });

  describe('cursors that stop moving', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    test('should throw an internal error after as many steps as postings instead of looping forever', () => {
      const index = buildIndex(['x y', 'x', 'y']);
      stallCursors();

      expect(() => searchPruned(index, ['x', 'y'], 1, MAX_SCORE)).toThrow(
        'Internal error: MaxScore exceeded the step limit of 4',
      );
    });
  });
});
