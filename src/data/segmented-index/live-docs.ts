import { toLocalDocId, type LocalDocId } from './types.js';

function countBelow(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid]! < value) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export class LiveDocs {
  private constructor(
    readonly size: number,
    private readonly deleted: readonly LocalDocId[],
  ) {}

  static allLive(size: number): LiveDocs {
    return new LiveDocs(size, Object.freeze([]));
  }

  static fromDeleted(size: number, deleted: readonly number[]): LiveDocs {
    const ids: LocalDocId[] = [];
    for (const value of deleted) {
      const id = toLocalDocId(value);
      if (id >= size) {
        throw new RangeError(`Deleted document ${id} is outside the segment of ${size} documents`);
      }
      const previous = ids[ids.length - 1];
      if (previous !== undefined && id <= previous) {
        throw new RangeError(`Deleted documents must be strictly increasing, got ${id} after ${previous}`);
      }
      ids.push(id);
    }
    return new LiveDocs(size, Object.freeze(ids));
  }

  get deletedCount(): number {
    return this.deleted.length;
  }

  get liveCount(): number {
    return this.size - this.deleted.length;
  }

  deletedIds(): readonly LocalDocId[] {
    return this.deleted;
  }

  isLive(localDocId: LocalDocId): boolean {
    return this.liveOrdinal(localDocId) !== undefined;
  }

  liveOrdinal(localDocId: LocalDocId): number | undefined {
    const deletedBefore = countBelow(this.deleted, localDocId);
    return this.deleted[deletedBefore] === localDocId ? undefined : localDocId - deletedBefore;
  }

  localIdAt(ordinal: number): LocalDocId {
    let deletedBefore = 0;
    let high = this.deleted.length;
    while (deletedBefore < high) {
      const mid = (deletedBefore + high) >>> 1;
      const liveBeforeMid = this.deleted[mid]! - mid;
      if (liveBeforeMid <= ordinal) {
        deletedBefore = mid + 1;
      } else {
        high = mid;
      }
    }
    return toLocalDocId(ordinal + deletedBefore);
  }

  withDeleted(localDocId: LocalDocId): LiveDocs {
    const index = countBelow(this.deleted, localDocId);
    if (this.deleted[index] === localDocId) {
      return this;
    }
    const deleted = [...this.deleted.slice(0, index), localDocId, ...this.deleted.slice(index)];
    return new LiveDocs(this.size, Object.freeze(deleted));
  }
}
