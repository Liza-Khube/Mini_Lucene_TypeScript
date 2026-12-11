import type { TopKCollector } from '../ranking/public-api.js';
import type { CandidateScorer } from './candidate-scorer.js';
import { isCompetitive } from './competitive.js';
import { NO_MORE_DOCS, totalPostingCount, type TermCursor } from './term-cursor.js';

function compareByTermBound(a: TermCursor, b: TermCursor): number {
  return a.termBound - b.termBound;
}

function prefixSums(cursors: readonly TermCursor[]): number[] {
  const sums: number[] = [];
  let boundSum = 0;
  for (const cursor of cursors) {
    boundSum += cursor.termBound;
    sums.push(boundSum);
  }
  return sums;
}

class MaxScoreSearch {
  private readonly cursors: readonly TermCursor[];
  private readonly prefixBounds: readonly number[];
  private firstEssential = 0;

  constructor(
    cursors: readonly TermCursor[],
    private readonly collector: TopKCollector,
    private readonly scorer: CandidateScorer,
  ) {
    this.cursors = [...cursors].sort(compareByTermBound);
    this.prefixBounds = prefixSums(this.cursors);
  }

  run(): number {
    const maxSteps = totalPostingCount(this.cursors);
    let steps = 0;
    let scoredDocuments = 0;

    while (true) {
      const threshold = this.collector.threshold;
      this.updateEssentialTerms(threshold);

      const candidate = this.nextCandidate();
      if (candidate === NO_MORE_DOCS) {
        break;
      }

      steps += 1;
      if (steps > maxSteps) {
        throw new Error(`Internal error: MaxScore exceeded the step limit of ${maxSteps}`);
      }

      if (this.scoreCandidate(candidate, threshold)) {
        scoredDocuments += 1;
      }
    }

    return scoredDocuments;
  }

  private updateEssentialTerms(threshold: number): void {
    while (
      this.firstEssential < this.cursors.length &&
      !isCompetitive(this.prefixBounds[this.firstEssential]!, threshold)
    ) {
      this.firstEssential += 1;
    }
  }

  private nextCandidate(): number {
    let candidate = NO_MORE_DOCS;
    for (let i = this.firstEssential; i < this.cursors.length; i += 1) {
      candidate = Math.min(candidate, this.cursors[i]!.docId);
    }
    return candidate;
  }

  private scoreCandidate(candidate: number, threshold: number): boolean {
    const scoring = this.scorer.begin(candidate);
    let partialScore = 0;

    for (let i = this.firstEssential; i < this.cursors.length; i += 1) {
      const cursor = this.cursors[i]!;
      if (cursor.docId === candidate) {
        partialScore += scoring.add(cursor.termIndex, cursor.termFrequency);
        cursor.next();
      }
    }

    for (let i = this.firstEssential - 1; i >= 0; i -= 1) {
      if (!isCompetitive(partialScore + this.prefixBounds[i]!, threshold)) {
        return false;
      }
      const cursor = this.cursors[i]!;
      cursor.advanceTo(candidate);
      if (cursor.docId === candidate) {
        partialScore += scoring.add(cursor.termIndex, cursor.termFrequency);
      }
    }

    this.collector.offer(scoring.finish());
    return true;
  }
}

export function runMaxScore(
  cursors: readonly TermCursor[],
  collector: TopKCollector,
  scorer: CandidateScorer,
): number {
  return new MaxScoreSearch(cursors, collector, scorer).run();
}
