import type { ITermImpacts } from './types.js';

export const NO_MORE_DOCS = Number.POSITIVE_INFINITY;

export class TermCursor {
  private position = 0;

  constructor(
    readonly termIndex: number,
    private readonly impacts: ITermImpacts,
    private readonly blockBounds: readonly number[],
    readonly termBound: number,
  ) {}

  get docId(): number {
    return this.impacts.docIds[this.position] ?? NO_MORE_DOCS;
  }

  get termFrequency(): number {
    return this.impacts.termFrequencies[this.position] ?? 0;
  }

  get postingCount(): number {
    return this.impacts.docIds.length;
  }

  next(): void {
    this.position += 1;
  }

  advanceTo(target: number): void {
    const { docIds } = this.impacts;
    if (this.docId >= target) {
      return;
    }

    let low = this.position;
    let step = 1;
    let high = low + step;
    while (high < docIds.length && docIds[high]! < target) {
      low = high;
      step *= 2;
      high = low + step;
    }

    high = Math.min(high, docIds.length);
    while (high - low > 1) {
      const mid = (low + high) >>> 1;
      if (docIds[mid]! < target) {
        low = mid;
      } else {
        high = mid;
      }
    }

    this.position = high;
  }

  blockIndexFor(target: number): number {
    const { blocks } = this.impacts;
    let low = 0;
    let high = blocks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (blocks[mid]!.lastDocId < target) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  }

  blockBound(blockIndex: number): number {
    return this.blockBounds[blockIndex] ?? 0;
  }

  blockLastDocId(blockIndex: number): number {
    return this.impacts.blocks[blockIndex]?.lastDocId ?? NO_MORE_DOCS;
  }
}

export function totalPostingCount(cursors: readonly TermCursor[]): number {
  return cursors.reduce((sum, cursor) => sum + cursor.postingCount, 0);
}
