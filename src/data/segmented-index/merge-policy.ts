import type { IMergeRange, ISegmentStats } from './types.js';

const DEFAULT_MERGE_FACTOR = 10;
const DEFAULT_MAX_DELETED_RATIO = 0.5;

export interface IMergePolicyOptions {
  readonly mergeFactor?: number;
  readonly maxDeletedRatio?: number;
}

export interface IMergePolicy {
  readonly mergeFactor: number;
  readonly maxDeletedRatio: number;
}

export function resolveMergePolicy(options: IMergePolicyOptions = {}): IMergePolicy {
  const mergeFactor = options.mergeFactor ?? DEFAULT_MERGE_FACTOR;
  const maxDeletedRatio = options.maxDeletedRatio ?? DEFAULT_MAX_DELETED_RATIO;

  if (!Number.isInteger(mergeFactor) || mergeFactor < 2) {
    throw new RangeError(`mergeFactor must be an integer of at least 2, got ${mergeFactor}`);
  }
  if (!(maxDeletedRatio >= 0 && maxDeletedRatio <= 1)) {
    throw new RangeError(`maxDeletedRatio must be a number from 0 to 1, got ${maxDeletedRatio}`);
  }

  return { mergeFactor, maxDeletedRatio };
}

function segmentLevel(liveCount: number, mergeFactor: number): number {
  let level = 0;
  for (let rest = liveCount; rest >= mergeFactor; rest = Math.floor(rest / mergeFactor)) {
    level += 1;
  }
  return level;
}

function singleSegment(index: number): IMergeRange {
  return { start: index, end: index + 1 };
}

function findLevelMerge(levels: readonly number[], mergeFactor: number): IMergeRange | null {
  let windowStart = 0;
  while (windowStart < levels.length) {
    const remaining = levels.slice(windowStart);
    const windowEnd = windowStart + remaining.lastIndexOf(Math.max(...remaining));
    if (windowEnd - windowStart + 1 >= mergeFactor) {
      return { start: windowStart, end: windowStart + mergeFactor };
    }
    windowStart = windowEnd + 1;
  }
  return null;
}

export function findMerge(segments: readonly ISegmentStats[], policy: IMergePolicy): IMergeRange | null {
  const withoutLive = segments.findIndex((stats) => stats.liveCount === 0);
  if (withoutLive !== -1) {
    return singleSegment(withoutLive);
  }

  const overDeleted = segments.findIndex(
    (stats) => stats.deletedCount > policy.maxDeletedRatio * (stats.liveCount + stats.deletedCount),
  );
  if (overDeleted !== -1) {
    return singleSegment(overDeleted);
  }

  return findLevelMerge(
    segments.map((stats) => segmentLevel(stats.liveCount, policy.mergeFactor)),
    policy.mergeFactor,
  );
}
