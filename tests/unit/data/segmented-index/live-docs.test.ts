import { describe, expect, test } from 'vitest';
import { LiveDocs, toLocalDocId } from '../../../../src/data/segmented-index/public-api.js';
import type { LocalDocId } from '../../../../src/data/segmented-index/types.js';

const local = (value: number): LocalDocId => toLocalDocId(value);

const ordinalsOf = (liveDocs: LiveDocs): Array<number | undefined> =>
  Array.from({ length: liveDocs.size }, (_, i) => liveDocs.liveOrdinal(local(i)));

const localIdsOf = (liveDocs: LiveDocs): number[] =>
  Array.from({ length: liveDocs.liveCount }, (_, ordinal) => liveDocs.localIdAt(ordinal));

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

describe('Data SegmentedIndex LiveDocs', () => {
  describe('toLocalDocId', () => {
    test.each([0, 1, 42])('should accept %i', (value) => {
      expect(toLocalDocId(value)).toBe(value);
    });

    test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      'should throw RangeError for %s',
      (value) => {
        const error = catchError(() => toLocalDocId(value));

        expect(error).toBeInstanceOf(RangeError);
        expect(error).toMatchObject({
          message: `LocalDocId must be a non-negative integer, got ${value}`,
        });
      },
    );
  });

  describe('a segment without deletions', () => {
    test('should map every local id to the same ordinal and back', () => {
      const liveDocs = LiveDocs.allLive(3);

      expect(liveDocs.size).toBe(3);
      expect(liveDocs.liveCount).toBe(3);
      expect(liveDocs.deletedCount).toBe(0);
      expect(liveDocs.deletedIds()).toStrictEqual([]);
      expect(ordinalsOf(liveDocs)).toStrictEqual([0, 1, 2]);
      expect(localIdsOf(liveDocs)).toStrictEqual([0, 1, 2]);
      expect([0, 1, 2].map((i) => liveDocs.isLive(local(i)))).toStrictEqual([true, true, true]);
    });

    test('should describe an empty segment', () => {
      const liveDocs = LiveDocs.allLive(0);

      expect(liveDocs.liveCount).toBe(0);
      expect(liveDocs.deletedCount).toBe(0);
      expect(localIdsOf(liveDocs)).toStrictEqual([]);
    });
  });

  describe('tombstones', () => {
    test.each<{ name: string; deleted: number[]; ordinals: Array<number | undefined>; localIds: number[] }>([
      { name: 'first document', deleted: [0], ordinals: [undefined, 0, 1, 2, 3], localIds: [1, 2, 3, 4] },
      { name: 'last document', deleted: [4], ordinals: [0, 1, 2, 3, undefined], localIds: [0, 1, 2, 3] },
      { name: 'every second document', deleted: [1, 3], ordinals: [0, undefined, 1, undefined, 2], localIds: [0, 2, 4] },
      { name: 'two adjacent documents', deleted: [2, 3], ordinals: [0, 1, undefined, undefined, 2], localIds: [0, 1, 4] },
      { name: 'a leading run', deleted: [0, 1, 2], ordinals: [undefined, undefined, undefined, 0, 1], localIds: [3, 4] },
      {
        name: 'all documents',
        deleted: [0, 1, 2, 3, 4],
        ordinals: [undefined, undefined, undefined, undefined, undefined],
        localIds: [],
      },
    ])('should skip deleted ids when the $name is deleted', ({ deleted, ordinals, localIds }) => {
      const liveDocs = LiveDocs.fromDeleted(5, deleted);

      expect(liveDocs.liveCount).toBe(5 - deleted.length);
      expect(liveDocs.deletedCount).toBe(deleted.length);
      expect(liveDocs.deletedIds()).toStrictEqual(deleted);
      expect(ordinalsOf(liveDocs)).toStrictEqual(ordinals);
      expect(localIdsOf(liveDocs)).toStrictEqual(localIds);
      expect([0, 1, 2, 3, 4].map((i) => liveDocs.isLive(local(i)))).toStrictEqual(
        ordinals.map((ordinal) => ordinal !== undefined),
      );
    });

    test('should be a bijection between live local ids and ordinals', () => {
      const liveDocs = LiveDocs.fromDeleted(12, [0, 3, 4, 7, 11]);

      for (let ordinal = 0; ordinal < liveDocs.liveCount; ordinal += 1) {
        expect(liveDocs.liveOrdinal(liveDocs.localIdAt(ordinal))).toBe(ordinal);
      }
    });

    test('should return a new object with the id inserted in order, leaving the original unchanged', () => {
      const original = LiveDocs.allLive(5);

      const once = original.withDeleted(local(3));
      const twice = once.withDeleted(local(1));

      expect(original.deletedIds()).toStrictEqual([]);
      expect(original.liveCount).toBe(5);
      expect(once.deletedIds()).toStrictEqual([3]);
      expect(twice.deletedIds()).toStrictEqual([1, 3]);
      expect(twice.liveCount).toBe(3);
      expect(localIdsOf(twice)).toStrictEqual([0, 2, 4]);
    });

    test('should return the same object when the document is already deleted', () => {
      const liveDocs = LiveDocs.fromDeleted(3, [1]);

      expect(liveDocs.withDeleted(local(1))).toBe(liveDocs);
    });

    test('should insert a deletion after existing ones and at the front', () => {
      const liveDocs = LiveDocs.fromDeleted(6, [2]);

      expect(liveDocs.withDeleted(local(5)).deletedIds()).toStrictEqual([2, 5]);
      expect(liveDocs.withDeleted(local(0)).deletedIds()).toStrictEqual([0, 2]);
    });

    test('should expose frozen deleted ids', () => {
      expect(Object.isFrozen(LiveDocs.fromDeleted(3, [0, 2]).deletedIds())).toBe(true);
      expect(Object.isFrozen(LiveDocs.allLive(2).withDeleted(local(1)).deletedIds())).toBe(true);
    });

    test('should not keep a reference to the caller array', () => {
      const deleted = [1];
      const liveDocs = LiveDocs.fromDeleted(3, deleted);

      deleted.push(2);

      expect(liveDocs.deletedIds()).toStrictEqual([1]);
    });
  });

  describe('fromDeleted validation', () => {
    test.each<{ name: string; size: number; deleted: number[]; message: string }>([
      { name: 'a negative id', size: 3, deleted: [-1], message: 'LocalDocId must be a non-negative integer, got -1' },
      { name: 'a fractional id', size: 3, deleted: [0.5], message: 'LocalDocId must be a non-negative integer, got 0.5' },
      { name: 'an id equal to the size', size: 3, deleted: [3], message: 'Deleted document 3 is outside the segment of 3 documents' },
      { name: 'an id in an empty segment', size: 0, deleted: [0], message: 'Deleted document 0 is outside the segment of 0 documents' },
      { name: 'a descending pair', size: 5, deleted: [2, 1], message: 'Deleted documents must be strictly increasing, got 1 after 2' },
      { name: 'a repeated id', size: 5, deleted: [1, 1], message: 'Deleted documents must be strictly increasing, got 1 after 1' },
    ])('should throw RangeError for $name', ({ size, deleted, message }) => {
      const error = catchError(() => LiveDocs.fromDeleted(size, deleted));

      expect(error).toBeInstanceOf(RangeError);
      expect(error).toMatchObject({ message });
    });

    test('should accept the last valid id', () => {
      expect(LiveDocs.fromDeleted(3, [0, 2]).deletedIds()).toStrictEqual([0, 2]);
    });
  });
});
