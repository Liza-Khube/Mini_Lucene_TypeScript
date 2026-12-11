import { describe, expect, test } from 'vitest';

import { toDocId } from '../../../../src/data/inverted-index/public-api.js';
import {
  NO_MORE_DOCS,
  TermCursor,
  buildTermImpacts,
} from '../../../../src/domain/dynamic-pruning/public-api.js';

const DOC_IDS = [2, 5, 7, 10, 11, 20, 31];
const FREQUENCIES = [1, 4, 2, 1, 3, 2, 5];
const BLOCK_BOUNDS = [0.5, 0.75, 0.25];

function createCursor(
  docIds: readonly number[] = DOC_IDS,
  frequencies: readonly number[] = FREQUENCIES,
  blockSize = 3,
  blockBounds: readonly number[] = BLOCK_BOUNDS,
): TermCursor {
  const impacts = buildTermImpacts(
    docIds.map((docId, i) => ({
      docId: toDocId(docId),
      termFrequency: frequencies[i]!,
      documentLength: 10,
    })),
    blockSize,
  );
  return new TermCursor(3, impacts, blockBounds, 0.9);
}

function advancedTo(target: number, start = 0): TermCursor {
  const cursor = createCursor();
  cursor.advanceTo(start);
  cursor.advanceTo(target);
  return cursor;
}

describe('Domain Dynamic Pruning term cursor', () => {
  describe(TermCursor.name, () => {
    test('should expose the term index and the term bound it was created with', () => {
      const cursor = createCursor();

      expect(cursor.termIndex).toBe(3);
      expect(cursor.termBound).toBe(0.9);
    });

    test('should count every posting of the term wherever the cursor stands', () => {
      const cursor = createCursor();
      expect(cursor.postingCount).toBe(DOC_IDS.length);

      cursor.advanceTo(NO_MORE_DOCS);
      expect(cursor.docId).toBe(NO_MORE_DOCS);
      expect(cursor.postingCount).toBe(DOC_IDS.length);
    });

    test('should start on the first posting', () => {
      const cursor = createCursor();

      expect(cursor.docId).toBe(2);
      expect(cursor.termFrequency).toBe(1);
    });

    test('should move one posting forward on next', () => {
      const cursor = createCursor();

      cursor.next();
      expect(cursor.docId).toBe(5);
      expect(cursor.termFrequency).toBe(4);

      cursor.next();
      expect(cursor.docId).toBe(7);
      expect(cursor.termFrequency).toBe(2);
    });

    test('should report NO_MORE_DOCS and frequency 0 after the last posting', () => {
      const cursor = createCursor();
      for (let i = 0; i < DOC_IDS.length; i += 1) {
        cursor.next();
      }

      expect(cursor.docId).toBe(NO_MORE_DOCS);
      expect(cursor.termFrequency).toBe(0);
      expect(NO_MORE_DOCS).toBe(Number.POSITIVE_INFINITY);
    });

    test('should be exhausted from the start for an empty posting list', () => {
      const cursor = createCursor([], [], 3, []);

      expect(cursor.docId).toBe(NO_MORE_DOCS);
      cursor.advanceTo(4);
      expect(cursor.docId).toBe(NO_MORE_DOCS);
    });

    describe('advanceTo', () => {
      test.each([
        { name: 'the current DocId', start: 7, target: 7, expected: 7, frequency: 2 },
        { name: 'the next DocId', start: 7, target: 10, expected: 10, frequency: 1 },
        { name: 'a DocId in a gap', start: 2, target: 8, expected: 10, frequency: 1 },
        { name: 'a DocId far ahead', start: 2, target: 21, expected: 31, frequency: 5 },
        { name: 'the last DocId', start: 2, target: 31, expected: 31, frequency: 5 },
        { name: 'a DocId before the first posting', start: 0, target: 1, expected: 2, frequency: 1 },
        { name: 'a DocId behind the cursor', start: 10, target: 5, expected: 10, frequency: 1 },
      ])('should move to $expected for $name', ({ start, target, expected, frequency }) => {
        const cursor = advancedTo(target, start);

        expect(cursor.docId).toBe(expected);
        expect(cursor.termFrequency).toBe(frequency);
      });

      test('should be exhausted after advancing beyond the last DocId', () => {
        const cursor = advancedTo(32, 11);

        expect(cursor.docId).toBe(NO_MORE_DOCS);
        expect(cursor.termFrequency).toBe(0);
      });

      test('should be exhausted after advancing to NO_MORE_DOCS', () => {
        expect(advancedTo(NO_MORE_DOCS).docId).toBe(NO_MORE_DOCS);
      });

      test('should land on the first DocId not below the target from every start and every target', () => {
        const docIds = Array.from({ length: 70 }, (_, i) => i * 3 + (i % 4));
        const frequencies = docIds.map((_, i) => i + 1);

        for (let start = 0; start < docIds.length; start += 1) {
          for (let target = 0; target <= docIds[docIds.length - 1]! + 1; target += 1) {
            const cursor = createCursor(docIds, frequencies, 4, []);
            for (let i = 0; i < start; i += 1) {
              cursor.next();
            }

            cursor.advanceTo(target);

            const expectedIndex = docIds.findIndex(
              (docId, i) => i >= start && docId >= target,
            );
            expect(cursor.docId).toBe(expectedIndex === -1 ? NO_MORE_DOCS : docIds[expectedIndex]);
            expect(cursor.termFrequency).toBe(expectedIndex === -1 ? 0 : frequencies[expectedIndex]);
          }
        }
      });
    });

    describe('block lookup', () => {
      test.each([
        { target: 0, block: 0 },
        { target: 2, block: 0 },
        { target: 7, block: 0 },
        { target: 8, block: 1 },
        { target: 10, block: 1 },
        { target: 20, block: 1 },
        { target: 21, block: 2 },
        { target: 31, block: 2 },
        { target: 32, block: 3 },
      ])('should find block $block for DocId $target', ({ target, block }) => {
        expect(createCursor().blockIndexFor(target)).toBe(block);
      });

      test('should give the bound and last DocId of each block', () => {
        const cursor = createCursor();

        expect([0, 1, 2].map((block) => cursor.blockBound(block))).toStrictEqual(BLOCK_BOUNDS);
        expect([0, 1, 2].map((block) => cursor.blockLastDocId(block))).toStrictEqual([7, 20, 31]);
      });

      test('should give bound 0 and NO_MORE_DOCS for a block after the last one', () => {
        const cursor = createCursor();

        expect(cursor.blockBound(3)).toBe(0);
        expect(cursor.blockLastDocId(3)).toBe(NO_MORE_DOCS);
      });

      test('should not move the cursor', () => {
        const cursor = createCursor();
        cursor.next();

        cursor.blockIndexFor(25);
        cursor.blockBound(2);
        cursor.blockLastDocId(2);

        expect(cursor.docId).toBe(5);
        expect(cursor.termFrequency).toBe(4);
      });

      test('should find blocks in a list with one block per posting', () => {
        const cursor = createCursor(DOC_IDS, FREQUENCIES, 1, DOC_IDS.map((docId) => docId / 100));

        expect(DOC_IDS.map((docId) => cursor.blockIndexFor(docId))).toStrictEqual([
          0, 1, 2, 3, 4, 5, 6,
        ]);
        expect(DOC_IDS.map((docId) => cursor.blockIndexFor(docId + 1))).toStrictEqual([
          1, 2, 3, 4, 5, 6, 7,
        ]);
        expect(cursor.blockBound(cursor.blockIndexFor(11))).toBe(0.11);
      });

      test('should find no block in an empty posting list', () => {
        const cursor = createCursor([], [], 3, []);

        expect(cursor.blockIndexFor(0)).toBe(0);
        expect(cursor.blockBound(0)).toBe(0);
        expect(cursor.blockLastDocId(0)).toBe(NO_MORE_DOCS);
      });
    });
  });
});
