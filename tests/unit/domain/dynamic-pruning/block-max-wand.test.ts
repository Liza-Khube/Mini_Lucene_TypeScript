import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildIndex, ids, rankExhaustively, repeat, searchPruned, stallCursors } from './fixtures.js';

const WAND = { strategy: 'block-max-wand', b: 0 } as const;

// b = 0, so a score depends only on tf: s(1) = idf, s(3) = idf * 6.6 / 4.2
// "a": doc0 tf=3, doc1..doc5 tf=1
const ONE_TERM_DOCS = [repeat('a', 3), 'a', 'a', 'a', 'a', 'a'];

// "x": doc0 tf=3, doc1, doc2, doc4 tf=1; "y": doc4 tf=1. N=6, df(x)=4, df(y)=1
// idf(x)=ln(1+2.5/4.5)=0.4418, idf(y)=ln(1+5.5/1.5)=1.5404; s_x(3)=0.6943 < s_x(1)+s_y(1)=1.9822
const JUMP_CAP_DOCS = [repeat('x', 3), 'x', 'x', 'pad', 'x y', 'pad'];

// "x": doc0..doc5 tf=1; "y": doc0 and doc5 tf=1. N=6
// bound(x)=idf(x) < idf(x)+idf(y), bound(y)=idf(y) < idf(x)+idf(y)
const CATCH_UP_DOCS = ['x y', 'x', 'x', 'x', 'x', 'x y'];

describe('Domain Dynamic Pruning Block-Max WAND', () => {
  describe('a single term with blocks of different bounds', () => {
    const index = buildIndex(ONE_TERM_DOCS);

    // blockSize 1: doc0 is scored, every other block has bound s(1) < s(3)
    // blockSize 2: blocks {0,1} s(3), {2,3} s(1), {4,5} s(1) -> doc0 and doc1 are scored
    // blockSize 3: blocks {0,1,2} s(3), {3,4,5} s(1) -> doc0..doc2 are scored
    // blockSize 128: one block with bound s(3) = threshold -> every document is scored
    test.each([
      { blockSize: 1, scored: 1 },
      { blockSize: 2, scored: 2 },
      { blockSize: 3, scored: 3 },
      { blockSize: 128, scored: 6 },
    ])('should score $scored of 6 documents with blockSize $blockSize', ({ blockSize, scored }) => {
      const result = searchPruned(index, ['a'], 1, { ...WAND, blockSize });

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['a'], 1, { b: 0 }));
      expect(ids(result.documents)).toStrictEqual([0]);
      expect(result.totalHits).toBe(6);
      expect(result.scoredDocuments).toBe(scored);
    });
  });

  describe('the jump after a block that cannot compete', () => {
    const index = buildIndex(JUMP_CAP_DOCS);

    // x blocks: {0,1} bound s_x(3), {2,4} bound s_x(1); y block: {4} bound s_y(1)
    // doc0 scored (threshold s_x(3)), doc1 scored (same block), at doc2 the block {2,4} cannot compete:
    // the jump target is min(4 + 1, DocId of y = 4) = 4, so doc4 is scored with both terms
    test('should not jump past the DocId of the next cursor', () => {
      const result = searchPruned(index, ['x', 'y'], 1, { ...WAND, blockSize: 2 });

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['x', 'y'], 1, { b: 0 }));
      expect(ids(result.documents)).toStrictEqual([4]);
      expect(result.totalHits).toBe(4);
      expect(result.scoredDocuments).toBe(3);
    });

    test('should find the same top document for every block size', () => {
      for (const blockSize of [1, 2, 3, 4, 128]) {
        const result = searchPruned(index, ['y', 'x'], 1, { ...WAND, blockSize });

        expect(result.documents).toStrictEqual(rankExhaustively(index, ['x', 'y'], 1, { b: 0 }));
      }
    });
  });

  describe('moving the cursors before the pivot', () => {
    const index = buildIndex(CATCH_UP_DOCS);

    // doc0 scored, threshold idf(x)+idf(y); then x alone cannot compete, so the pivot is y at doc5:
    // x jumps from doc1 to doc5, and doc5 (a tie that loses on DocId) is scored
    test('should advance the lagging cursor to the pivot document', () => {
      const result = searchPruned(index, ['x', 'y'], 1, { ...WAND, blockSize: 128 });

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['x', 'y'], 1, { b: 0 }));
      expect(ids(result.documents)).toStrictEqual([0]);
      expect(result.totalHits).toBe(6);
      expect(result.scoredDocuments).toBe(2);
    });

    test('should score every document while fewer than topK documents are collected', () => {
      const result = searchPruned(index, ['x', 'y'], 6, { ...WAND, blockSize: 128 });

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['x', 'y'], 6, { b: 0 }));
      expect(ids(result.documents)).toStrictEqual([0, 5, 1, 2, 3, 4]);
      expect(result.scoredDocuments).toBe(6);
    });
  });

  describe('edge cases', () => {
    test('should score nothing for topK 0 and still count the matches', () => {
      const index = buildIndex(CATCH_UP_DOCS);

      const result = searchPruned(index, ['x', 'y'], 0, WAND);

      expect(result).toStrictEqual({ documents: [], totalHits: 6, scoredDocuments: 0 });
    });

    test('should return nothing when every term is missing', () => {
      const index = buildIndex(CATCH_UP_DOCS);

      expect(searchPruned(index, ['missing', 'absent'], 3, WAND)).toStrictEqual({
        documents: [],
        totalHits: 0,
        scoredDocuments: 0,
      });
    });

    test('should score each document once when all terms stand on the same documents', () => {
      const index = buildIndex(['p q r', 'p q r', 'p q r']);

      const result = searchPruned(index, ['r', 'q', 'p'], 2, WAND);

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['p', 'q', 'r'], 2, { b: 0 }));
      expect(result.scoredDocuments).toBe(3);
    });

    test('should give the same results as the exhaustive ranker for k1 = 0, where all scores tie', () => {
      const index = buildIndex(['a b', 'a', 'b b b', 'a a', 'b']);

      const result = searchPruned(index, ['a', 'b'], 2, { ...WAND, k1: 0, blockSize: 1 });

      expect(result.documents).toStrictEqual(rankExhaustively(index, ['a', 'b'], 2, { k1: 0, b: 0 }));
    });
  });

  describe('cursors that stop moving', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    test('should throw an internal error after as many steps as postings instead of looping forever', () => {
      const index = buildIndex(['x y', 'x', 'y']);
      stallCursors();

      expect(() => searchPruned(index, ['x', 'y'], 1, WAND)).toThrow(
        'Internal error: Block-Max WAND exceeded the step limit of 4',
      );
    });
  });
});
