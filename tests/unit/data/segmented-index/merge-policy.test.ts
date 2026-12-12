import { describe, expect, test } from 'vitest';
import {
  findMerge,
  resolveMergePolicy,
  type IMergePolicy,
} from '../../../../src/data/segmented-index/merge-policy.js';
import type { ISegmentStats } from '../../../../src/data/segmented-index/types.js';

const POLICY: IMergePolicy = { mergeFactor: 3, maxDeletedRatio: 0.5 };

const stats = (...pairs: ReadonlyArray<readonly [live: number, deleted: number]>): ISegmentStats[] =>
  pairs.map(([liveCount, deletedCount]) => ({ liveCount, deletedCount }));

const live = (...counts: number[]): ISegmentStats[] => counts.map((liveCount) => ({ liveCount, deletedCount: 0 }));

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

describe('Data SegmentedIndex merge policy', () => {
  describe('resolveMergePolicy', () => {
    test('should use mergeFactor 10 and maxDeletedRatio 0.5 by default', () => {
      expect(resolveMergePolicy()).toStrictEqual({ mergeFactor: 10, maxDeletedRatio: 0.5 });
      expect(resolveMergePolicy({})).toStrictEqual({ mergeFactor: 10, maxDeletedRatio: 0.5 });
    });

    test.each([
      { options: { mergeFactor: 2 }, expected: { mergeFactor: 2, maxDeletedRatio: 0.5 } },
      { options: { maxDeletedRatio: 0 }, expected: { mergeFactor: 10, maxDeletedRatio: 0 } },
      { options: { maxDeletedRatio: 1 }, expected: { mergeFactor: 10, maxDeletedRatio: 1 } },
      { options: { mergeFactor: 7, maxDeletedRatio: 0.25 }, expected: { mergeFactor: 7, maxDeletedRatio: 0.25 } },
    ])('should accept $options', ({ options, expected }) => {
      expect(resolveMergePolicy(options)).toStrictEqual(expected);
    });

    test.each([1, 0, -3, 2.5, Number.NaN, Number.POSITIVE_INFINITY])(
      'should reject mergeFactor %s with RangeError',
      (mergeFactor) => {
        const error = catchError(() => resolveMergePolicy({ mergeFactor }));

        expect(error).toBeInstanceOf(RangeError);
        expect(error).toMatchObject({
          message: `mergeFactor must be an integer of at least 2, got ${mergeFactor}`,
        });
      },
    );

    test.each([-0.1, 1.1, Number.NaN, Number.NEGATIVE_INFINITY])(
      'should reject maxDeletedRatio %s with RangeError',
      (maxDeletedRatio) => {
        const error = catchError(() => resolveMergePolicy({ maxDeletedRatio }));

        expect(error).toBeInstanceOf(RangeError);
        expect(error).toMatchObject({
          message: `maxDeletedRatio must be a number from 0 to 1, got ${maxDeletedRatio}`,
        });
      },
    );
  });

  describe('segment level floor(log_mergeFactor(liveCount))', () => {
    const ones = (count: number): number[] => Array.from({ length: count }, () => 1);
    const tens = (count: number): number[] => Array.from({ length: count }, () => 10);

    test.each<{ name: string; mergeFactor: number; segments: ISegmentStats[]; expected: { start: number; end: number } | null }>([
      { name: '9 is level 0 with mergeFactor 10', mergeFactor: 10, segments: live(9, ...ones(9)), expected: { start: 0, end: 10 } },
      { name: '10 is level 1 with mergeFactor 10', mergeFactor: 10, segments: live(10, ...ones(9)), expected: null },
      { name: '99 is level 1 with mergeFactor 10', mergeFactor: 10, segments: live(99, ...tens(9)), expected: { start: 0, end: 10 } },
      { name: '100 is level 2 with mergeFactor 10', mergeFactor: 10, segments: live(100, ...tens(9)), expected: null },
      { name: '1 is level 0 with mergeFactor 2', mergeFactor: 2, segments: live(1, 1), expected: { start: 0, end: 2 } },
      { name: '2 is level 1 with mergeFactor 2', mergeFactor: 2, segments: live(2, 1), expected: null },
      { name: '3 is level 1 with mergeFactor 2', mergeFactor: 2, segments: live(3, 2), expected: { start: 0, end: 2 } },
      { name: '4 is level 2 with mergeFactor 2', mergeFactor: 2, segments: live(4, 2), expected: null },
      { name: '8 is level 1 with mergeFactor 3', mergeFactor: 3, segments: live(8, 3, 3), expected: { start: 0, end: 3 } },
      { name: '9 is level 2 with mergeFactor 3', mergeFactor: 3, segments: live(9, 3, 3), expected: null },
      { name: '26 is level 2 with mergeFactor 3', mergeFactor: 3, segments: live(26, 9, 9), expected: { start: 0, end: 3 } },
      { name: '27 is level 3 with mergeFactor 3', mergeFactor: 3, segments: live(27, 9, 9), expected: null },
    ])('should know that $name', ({ mergeFactor, segments, expected }) => {
      expect(findMerge(segments, { mergeFactor, maxDeletedRatio: 0.5 })).toStrictEqual(expected);
    });
  });

  describe('findMerge', () => {
    test.each<{ name: string; segments: ISegmentStats[]; expected: { start: number; end: number } | null }>([
      { name: 'no segments', segments: [], expected: null },
      { name: 'one clean segment', segments: live(5), expected: null },
      { name: 'fewer segments than mergeFactor', segments: live(1, 1), expected: null },
      { name: 'mergeFactor segments of level 0', segments: live(1, 2, 1), expected: { start: 0, end: 3 } },
      { name: 'more small segments than mergeFactor', segments: live(1, 1, 1, 1), expected: { start: 0, end: 3 } },
      { name: 'a big segment followed by two small ones', segments: live(9, 1, 1), expected: null },
      { name: 'a big segment followed by three small ones', segments: live(9, 1, 1, 1), expected: { start: 1, end: 4 } },
      { name: 'small segments after a level-1 segment', segments: live(3, 1, 1, 1), expected: { start: 1, end: 4 } },
      { name: 'three level-1 segments after a bigger one', segments: live(27, 3, 3, 8, 1), expected: { start: 1, end: 4 } },
      { name: 'a small segment between two big ones', segments: live(9, 1, 9), expected: { start: 0, end: 3 } },
      { name: 'one segment of every level', segments: live(27, 9, 3, 1), expected: null },
    ])('should return $expected for $name', ({ segments, expected }) => {
      expect(findMerge(segments, POLICY)).toStrictEqual(expected);
    });

    test.each<{ name: string; segments: ISegmentStats[]; expected: { start: number; end: number } }>([
      { name: 'the only segment', segments: stats([0, 3]), expected: { start: 0, end: 1 } },
      { name: 'the first of two such segments', segments: stats([0, 1], [0, 1]), expected: { start: 0, end: 1 } },
      { name: 'a later segment', segments: stats([5, 0], [0, 3]), expected: { start: 1, end: 2 } },
    ])('should drop $name when it has no live documents', ({ segments, expected }) => {
      expect(findMerge(segments, POLICY)).toStrictEqual(expected);
    });

    test('should drop a segment without live documents even when maxDeletedRatio is 1', () => {
      expect(findMerge(stats([2, 0], [0, 9]), { mergeFactor: 3, maxDeletedRatio: 1 })).toStrictEqual({
        start: 1,
        end: 2,
      });
    });

    test('should not rewrite a segment whose deleted share is exactly at the limit', () => {
      expect(findMerge(stats([2, 2]), POLICY)).toBeNull();
    });

    test('should rewrite a segment whose deleted share is above the limit', () => {
      expect(findMerge(stats([5, 0], [2, 3]), POLICY)).toStrictEqual({ start: 1, end: 2 });
    });

    test('should rewrite a segment with too many deletions before merging small segments', () => {
      expect(findMerge(stats([1, 0], [1, 0], [1, 0], [1, 2]), POLICY)).toStrictEqual({ start: 3, end: 4 });
    });

    test('should rewrite any segment with a deletion when maxDeletedRatio is 0', () => {
      expect(findMerge(stats([50, 1]), { mergeFactor: 3, maxDeletedRatio: 0 })).toStrictEqual({
        start: 0,
        end: 1,
      });
    });

    test('should never rewrite a live segment when maxDeletedRatio is 1', () => {
      expect(findMerge(stats([1, 99]), { mergeFactor: 3, maxDeletedRatio: 1 })).toBeNull();
    });

    test('should use the level of live documents, not of all documents', () => {
      expect(findMerge(stats([2, 2], [1, 0], [1, 0]), POLICY)).toStrictEqual({ start: 0, end: 3 });
    });

    test('should merge pairs as a binary counter with mergeFactor 2', () => {
      const policy: IMergePolicy = { mergeFactor: 2, maxDeletedRatio: 0.5 };

      expect(findMerge(live(4, 1), policy)).toBeNull();
      expect(findMerge(live(4, 1, 1), policy)).toStrictEqual({ start: 1, end: 3 });
      expect(findMerge(live(4, 2, 2), policy)).toStrictEqual({ start: 1, end: 3 });
      expect(findMerge(live(4, 4), policy)).toStrictEqual({ start: 0, end: 2 });
    });
  });

  describe('cascade', () => {
    const applyAll = (segments: ISegmentStats[], policy: IMergePolicy): ISegmentStats[] => {
      let current = segments;
      for (let step = 0; step < 1000; step += 1) {
        const range = findMerge(current, policy);
        if (range === null) {
          return current;
        }
        const merged = current.slice(range.start, range.end).reduce((sum, s) => sum + s.liveCount, 0);
        current = [
          ...current.slice(0, range.start),
          ...(merged === 0 ? [] : [{ liveCount: merged, deletedCount: 0 }]),
          ...current.slice(range.end),
        ];
      }
      throw new Error('merge policy did not terminate');
    };

    test('should keep merging until no merge is left', () => {
      expect(applyAll(live(1, 1, 1, 1, 1, 1, 1, 1, 1), POLICY)).toStrictEqual(live(9));
    });

    test('should leave fewer than mergeFactor segments in each window', () => {
      expect(applyAll(live(1, 1, 1, 1, 1, 1, 1, 1), POLICY)).toStrictEqual(live(3, 3, 1, 1));
    });

    test('should leave mergeFactor segments of one level unmerged when a bigger segment splits them into two windows', () => {
      expect(applyAll(live(3, 9, 3, 3), POLICY)).toStrictEqual(live(3, 9, 3, 3));
    });

    test('should clean up deletions and empty segments before merging', () => {
      expect(applyAll(stats([1, 0], [0, 2], [1, 3], [1, 0], [2, 0]), POLICY)).toStrictEqual(live(3, 2));
    });
  });
});
