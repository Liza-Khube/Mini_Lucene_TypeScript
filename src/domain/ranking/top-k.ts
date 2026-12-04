import type { IScoredDocument } from './types.js';

export function validateTopK(topK: number): void {
  if (!Number.isInteger(topK) || topK < 0) {
    throw new RangeError(`topK must be a non-negative integer, got ${topK}`);
  }
}

function compareScoredDocuments(a: IScoredDocument, b: IScoredDocument): number {
  if (a.score !== b.score) {
    return b.score - a.score;
  }
  return a.docId - b.docId;
}

function siftUp(heap: IScoredDocument[], startIndex: number): void {
  let index = startIndex;

  while (index > 0) {
    const parentIndex = (index - 1) >>> 1;
    const current = heap[index]!;
    const parent = heap[parentIndex]!;

    if (compareScoredDocuments(current, parent) <= 0) {
      break;
    }

    heap[index] = parent;
    heap[parentIndex] = current;
    index = parentIndex;
  }
}

function siftDown(heap: IScoredDocument[], startIndex: number): void {
  let index = startIndex;
  const length = heap.length;

  while (true) {
    const leftIndex = index * 2 + 1;
    if (leftIndex >= length) {
      break;
    }

    const rightIndex = leftIndex + 1;
    let worstIndex = index;

    if (compareScoredDocuments(heap[leftIndex]!, heap[worstIndex]!) > 0) {
      worstIndex = leftIndex;
    }

    if (rightIndex < length && compareScoredDocuments(heap[rightIndex]!, heap[worstIndex]!) > 0) {
      worstIndex = rightIndex;
    }

    if (worstIndex === index) {
      break;
    }

    const current = heap[index]!;
    heap[index] = heap[worstIndex]!;
    heap[worstIndex] = current;
    index = worstIndex;
  }
}

export class TopKCollector {
  private readonly heap: IScoredDocument[] = [];

  constructor(private readonly topK: number) {}

  get threshold(): number {
    if (this.heap.length < this.topK) {
      return Number.NEGATIVE_INFINITY;
    }
    return this.heap[0]?.score ?? Number.POSITIVE_INFINITY;
  }

  offer(candidate: IScoredDocument): void {
    if (this.heap.length < this.topK) {
      this.heap.push(candidate);
      siftUp(this.heap, this.heap.length - 1);
      return;
    }

    const worst = this.heap[0];
    if (worst !== undefined && compareScoredDocuments(candidate, worst) < 0) {
      this.heap[0] = candidate;
      siftDown(this.heap, 0);
    }
  }

  results(): IScoredDocument[] {
    return [...this.heap].sort(compareScoredDocuments);
  }
}

export function selectTopK(scored: readonly IScoredDocument[], topK?: number): IScoredDocument[] {
  if (topK === undefined || topK >= scored.length) {
    return [...scored].sort(compareScoredDocuments);
  }

  const collector = new TopKCollector(topK);
  for (const candidate of scored) {
    collector.offer(candidate);
  }

  return collector.results();
}
