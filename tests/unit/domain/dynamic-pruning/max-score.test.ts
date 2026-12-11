import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildIndex, ids, rankExhaustively, searchPruned, stallCursors } from './fixtures.js';

const MAX_SCORE = { strategy: 'max-score', b: 0 } as const;

// b = 0, k1 = 1.2: s(1) = idf, s(2) = idf * 4.4 / 3.2
// N=6, df(rare)=2, df(common)=5: idf(rare)=ln 2.8=1.0296, idf(common)=ln(1+1.5/5.5)=0.2412
// bounds: common 0.2412 < rare s(2)=1.4157; doc0 = 1.6569 becomes the threshold
// at doc3: s_rare(1) + bound(common) = 1.2708 < 1.6569, so doc3 is dropped before scoring
const DISCARD_DOCS = ['rare rare common', 'common', 'common', 'rare', 'common', 'common'];

// N=5, df(rare)=2, df(common)=5: idf(rare)=ln 2.4=0.8755, idf(common)=ln(1+0.5/5.5)=0.0870
// doc0 = 0.9625 is the threshold; at doc2: s_rare(2) + bound(common) = 1.2908 can compete,
// so common is moved to doc2 and adds its contribution
const NON_ESSENTIAL_HIT_DOCS = ['rare common', 'common', 'rare rare common', 'common', 'common'];

// N=10, df(a)=8, df(b)=4, df(c)=2: idf(a)=0.2578, idf(b)=0.8938, idf(c)=1.4816
// bounds a 0.2578 < b 0.8938 < c s(2)=2.0372; after doc0 only c is essential
// at doc1: s_c(1) + bound(a) + bound(b) = 2.6332 >= 2.0372 -> b is checked first and found,
// then s_c(1) + s_b(1) + bound(a) = 2.6332 -> a is checked; doc1 = 2.3754 is the new top
const ORDER_DOCS = ['c c', 'b c', 'b a', 'b a', 'b a', 'a', 'a', 'a', 'a', 'a'];

// the same collection with the names reversed: the term with the largest bound now sorts first
// by name, so only sorting the terms by bound makes "x" and "y" non-essential after doc0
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
    // "a": doc0 tf=3, doc1..doc5 tf=1; the term bound s(3) stays competitive against the threshold s(3),
    // so MaxScore keeps the term essential, while Block-Max WAND with blocks of 1 would score only doc0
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
