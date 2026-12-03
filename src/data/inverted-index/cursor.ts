import type { ICursor } from './types.js';

export class ReadonlyArrayCursor<T> implements ICursor<T> {
  constructor(private readonly items: readonly T[]) {}

  hasNext(): boolean {
    return this.items.length > 0;
  }

  toArray(): T[] {
    return [...this.items];
  }

  *[Symbol.iterator](): IterableIterator<T> {
    yield* this.items;
  }
}

export function createEmptyCursor<T>(): ICursor<T> {
  return new ReadonlyArrayCursor<T>([]);
}

export function createArrayCursor<T>(items: readonly T[]): ICursor<T> {
  return new ReadonlyArrayCursor<T>(items);
}
