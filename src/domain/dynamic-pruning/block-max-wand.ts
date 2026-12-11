import type { TopKCollector } from '../ranking/public-api.js';
import type { CandidateScorer } from './candidate-scorer.js';
import { isCompetitive } from './competitive.js';
import { NO_MORE_DOCS, totalPostingCount, type TermCursor } from './term-cursor.js';

function compareCursors(a: TermCursor, b: TermCursor): number {
  return a.docId - b.docId;
}

function sortLiveCursors(cursors: TermCursor[]): void {
  let liveCount = 0;
  for (const cursor of cursors) {
    if (cursor.docId !== NO_MORE_DOCS) {
      cursors[liveCount] = cursor;
      liveCount += 1;
    }
  }
  cursors.length = liveCount;
  cursors.sort(compareCursors);
}

function findPivot(cursors: readonly TermCursor[], threshold: number): number {
  let boundSum = 0;
  for (let i = 0; i < cursors.length; i += 1) {
    boundSum += cursors[i]!.termBound;
    if (isCompetitive(boundSum, threshold)) {
      return i;
    }
  }
  return -1;
}

function lastCursorOn(cursors: readonly TermCursor[], pivot: number): number {
  const pivotDoc = cursors[pivot]!.docId;
  let last = pivot;
  while (last + 1 < cursors.length && cursors[last + 1]!.docId === pivotDoc) {
    last += 1;
  }
  return last;
}

function blockBoundSum(cursors: readonly TermCursor[], last: number, pivotDoc: number): number {
  let boundSum = 0;
  for (let i = 0; i <= last; i += 1) {
    const cursor = cursors[i]!;
    boundSum += cursor.blockBound(cursor.blockIndexFor(pivotDoc));
  }
  return boundSum;
}

function skipTarget(cursors: readonly TermCursor[], last: number, pivotDoc: number): number {
  let target = cursors[last + 1]?.docId ?? NO_MORE_DOCS;
  for (let i = 0; i <= last; i += 1) {
    const cursor = cursors[i]!;
    target = Math.min(target, cursor.blockLastDocId(cursor.blockIndexFor(pivotDoc)) + 1);
  }
  return target;
}

function advanceAll(cursors: readonly TermCursor[], count: number, target: number): void {
  for (let i = 0; i < count; i += 1) {
    cursors[i]!.advanceTo(target);
  }
}

export function runBlockMaxWand(
  cursors: readonly TermCursor[],
  collector: TopKCollector,
  scorer: CandidateScorer,
): number {
  const live = [...cursors];
  const maxSteps = totalPostingCount(cursors);
  let steps = 0;
  let scoredDocuments = 0;
  sortLiveCursors(live);

  while (true) {
    const threshold = collector.threshold;
    const pivot = findPivot(live, threshold);
    if (pivot < 0) {
      break;
    }

    steps += 1;
    if (steps > maxSteps) {
      throw new Error(`Internal error: Block-Max WAND exceeded the step limit of ${maxSteps}`);
    }

    const pivotDoc = live[pivot]!.docId;
    const last = lastCursorOn(live, pivot);

    if (!isCompetitive(blockBoundSum(live, last, pivotDoc), threshold)) {
      advanceAll(live, last + 1, skipTarget(live, last, pivotDoc));
    } else if (live[0]!.docId === pivotDoc) {
      const candidate = scorer.begin(pivotDoc);
      for (let i = 0; i <= last; i += 1) {
        const cursor = live[i]!;
        candidate.add(cursor.termIndex, cursor.termFrequency);
        cursor.next();
      }
      collector.offer(candidate.finish());
      scoredDocuments += 1;
    } else {
      advanceAll(live, pivot, pivotDoc);
    }

    sortLiveCursors(live);
  }

  return scoredDocuments;
}
