import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  InvalidTokenPositionError,
} from '../../../../src/data/inverted-index/public-api.js';
import { SegmentedIndex } from '../../../../src/data/segmented-index/public-api.js';
import { assertSegmentedIndexConsistent } from '../../../../src/data/segmented-index/consistency.js';
import { batch, entryOf, rebuiltIndex, segmentOf, viewSnapshot, type DocSpec } from './fixtures.js';

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

const segmentSizes = (index: SegmentedIndex): Array<[size: number, deleted: number]> =>
  index.segments.map(({ segment, liveDocs }) => [segment.size, liveDocs.deletedCount]);

const expectView = (index: SegmentedIndex, live: readonly DocSpec[]): void => {
  assertSegmentedIndexConsistent(index);
  expect(viewSnapshot(index.reader)).toStrictEqual(viewSnapshot(rebuiltIndex(live)));
};

const single = (name: string, text = 'cat'): DocSpec => [`${name}.txt`, text];

describe('Data SegmentedIndex', () => {
  describe('a new index', () => {
    test('should have no segments and an empty reader', () => {
      const index = new SegmentedIndex();

      expect(index.segmentCount).toBe(0);
      expect(index.deletedCount).toBe(0);
      expect(index.segments).toStrictEqual([]);
      expectView(index, []);
    });

    test('should reject invalid merge policy options', () => {
      expect(() => new SegmentedIndex({ mergeFactor: 1 })).toThrow(
        new RangeError('mergeFactor must be an integer of at least 2, got 1'),
      );
    });
  });

  describe('addBatch', () => {
    test('should add one segment per batch, keeping the batch order', () => {
      const index = new SegmentedIndex();

      index.addBatch(batch(['b.txt', 'cat dog'], ['a.txt', 'dog']));

      expect(segmentSizes(index)).toStrictEqual([[2, 0]]);
      expectView(index, [['b.txt', 'cat dog'], ['a.txt', 'dog']]);
    });

    test('should append later batches after earlier ones', () => {
      const index = new SegmentedIndex();

      index.addBatch(batch(['b.txt', 'cat dog']));
      index.addBatch(batch(['a.txt', 'dog bird'], ['c.txt', 'cat']));

      expect(segmentSizes(index)).toStrictEqual([
        [1, 0],
        [2, 0],
      ]);
      expectView(index, [['b.txt', 'cat dog'], ['a.txt', 'dog bird'], ['c.txt', 'cat']]);
    });

    test('should not create a segment for an empty batch', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));
      const reader = index.reader;

      index.addBatch([]);

      expect(index.segmentCount).toBe(1);
      expect(index.reader).toBe(reader);
    });

    test('should keep an empty document as a live document', () => {
      const index = new SegmentedIndex();

      index.addBatch(batch(['empty.txt', ''], ['a.txt', 'cat']));

      expectView(index, [['empty.txt', ''], ['a.txt', 'cat']]);
    });

    test.each<{ name: string; second: DocSpec[]; source: string }>([
      { name: 'a source that is already live', second: [['new.txt', 'owl'], ['a.txt', 'owl']], source: 'a.txt' },
      { name: 'a source repeated inside the batch', second: [['n.txt', 'owl'], ['n.txt', 'fox']], source: 'n.txt' },
    ])('should reject $name and leave the index unchanged', ({ second, source }) => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));
      const segments = index.segments;
      const reader = index.reader;

      const error = catchError(() => index.addBatch(batch(...second)));

      expect(error).toBeInstanceOf(DuplicateSourceError);
      expect(error).toMatchObject({ message: `Document source "${source}" is already indexed` });
      expect(index.segments).toBe(segments);
      expect(index.reader).toBe(reader);
      expectView(index, [['a.txt', 'cat']]);
    });

    test('should reject invalid token positions and leave the index unchanged', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));

      const error = catchError(() =>
        index.addBatch([{ source: 'b.txt', tokens: [{ term: 'dog', position: 0 }] }]),
      );

      expect(error).toBeInstanceOf(InvalidTokenPositionError);
      expectView(index, [['a.txt', 'cat']]);
      expect(() => index.addBatch(batch(['b.txt', 'dog']))).not.toThrow();
    });

    test('should handle sources and terms named like Object.prototype keys', () => {
      const index = new SegmentedIndex({ mergeFactor: 2 });
      index.addBatch(batch(['__proto__', 'constructor toString'], ['constructor', '__proto__']));
      index.addBatch(batch(['toString', 'hasOwnProperty constructor']));

      expect(index.delete('hasOwnProperty')).toBe(false);
      expect(index.delete('__proto__')).toBe(true);
      expect(catchError(() => index.addBatch(batch(['constructor', 'x'])))).toBeInstanceOf(DuplicateSourceError);
      expectView(index, [['constructor', '__proto__'], ['toString', 'hasOwnProperty constructor']]);
    });
  });

  describe('delete', () => {
    test('should mark the document as deleted and renumber the following documents', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'cat bird']));

      expect(index.delete('a.txt')).toBe(true);

      expect(index.deletedCount).toBe(1);
      expect(segmentSizes(index)).toStrictEqual([[3, 1]]);
      expectView(index, [['b.txt', 'dog'], ['c.txt', 'cat bird']]);
    });

    test('should return false for an unknown source and keep the same reader', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));
      const reader = index.reader;

      expect(index.delete('missing.txt')).toBe(false);
      expect(index.delete('A.TXT')).toBe(false);

      expect(index.reader).toBe(reader);
      expect(index.deletedCount).toBe(0);
    });

    test('should return false when the same document is deleted twice', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']));

      expect(index.delete('b.txt')).toBe(true);
      expect(index.delete('b.txt')).toBe(false);

      expect(index.deletedCount).toBe(1);
    });

    test('should find documents in any segment', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']));
      index.addBatch(batch(['d.txt', 'cat'], ['e.txt', 'fox'], ['f.txt', 'owl']));

      expect(index.delete('e.txt')).toBe(true);
      expect(index.delete('a.txt')).toBe(true);

      expect(segmentSizes(index)).toStrictEqual([
        [3, 1],
        [3, 1],
      ]);
      expectView(index, [['b.txt', 'dog'], ['c.txt', 'owl'], ['d.txt', 'cat'], ['f.txt', 'owl']]);
    });

    test('should allow adding a deleted source again, at the end of the index', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']));
      index.delete('a.txt');

      index.addBatch(batch(['a.txt', 'fox']));

      expectView(index, [['b.txt', 'dog'], ['c.txt', 'owl'], ['a.txt', 'fox']]);
      expect(index.delete('a.txt')).toBe(true);
      expectView(index, [['b.txt', 'dog'], ['c.txt', 'owl']]);
    });

    test('should drop a segment whose last live document is deleted', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));
      index.addBatch(batch(['b.txt', 'dog']));

      index.delete('a.txt');

      expect(segmentSizes(index)).toStrictEqual([[1, 0]]);
      expectView(index, [['b.txt', 'dog']]);
    });

    test('should become empty when every document is deleted', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog']));

      index.delete('a.txt');
      index.delete('b.txt');

      expect(index.segmentCount).toBe(0);
      expectView(index, []);
    });

    test('should rewrite a segment once more than maxDeletedRatio of it is deleted', () => {
      const index = new SegmentedIndex({ maxDeletedRatio: 0.5 });
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl'], ['d.txt', 'fox']));

      index.delete('a.txt');
      index.delete('c.txt');
      expect(segmentSizes(index)).toStrictEqual([[4, 2]]);

      index.delete('d.txt');

      expect(segmentSizes(index)).toStrictEqual([[1, 0]]);
      expect(index.deletedCount).toBe(0);
      expectView(index, [['b.txt', 'dog']]);
    });

    test('should still find a document after its segment was rewritten', () => {
      const index = new SegmentedIndex({ maxDeletedRatio: 0 });
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']));

      index.delete('a.txt');

      expect(index.delete('c.txt')).toBe(true);
      expectView(index, [['b.txt', 'dog']]);
    });
  });

  describe('automatic merges', () => {
    test('should merge segments as a binary counter with mergeFactor 2', () => {
      const index = new SegmentedIndex({ mergeFactor: 2 });
      const docs: DocSpec[] = [];
      const counts: number[][] = [];

      for (let i = 0; i < 7; i += 1) {
        docs.push(single(`d${i}`, `cat w${i}`));
        index.addBatch(batch(docs[i]!));
        counts.push(index.segments.map(({ segment }) => segment.size));
      }

      expect(counts).toStrictEqual([[1], [2], [2, 1], [4], [4, 1], [4, 2], [4, 2, 1]]);
      expectView(index, docs);
    });

    test('should find and delete documents that moved into a merged segment', () => {
      const index = new SegmentedIndex({ mergeFactor: 2 });
      index.addBatch(batch(single('a'), single('b')));
      index.addBatch(batch(single('c'), single('d')));
      expect(index.segmentCount).toBe(1);

      expect(index.delete('c.txt')).toBe(true);

      expectView(index, [single('a'), single('b'), single('d')]);
    });
  });

  describe('forceMerge', () => {
    test('should merge all segments into one without tombstones and keep the view', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog']));
      index.addBatch(batch(['c.txt', 'owl cat'], ['d.txt', 'fox']));
      index.delete('b.txt');
      const before = viewSnapshot(index.reader);

      index.forceMerge();

      expect(segmentSizes(index)).toStrictEqual([[3, 0]]);
      expect(viewSnapshot(index.reader)).toStrictEqual(before);
      assertSegmentedIndexConsistent(index);
    });

    test('should rewrite a single segment that has tombstones', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']));
      index.delete('b.txt');

      index.forceMerge();

      expect(segmentSizes(index)).toStrictEqual([[2, 0]]);
      expectView(index, [['a.txt', 'cat'], ['c.txt', 'owl']]);
    });

    test('should do nothing for one clean segment or an empty index', () => {
      const index = new SegmentedIndex();
      const emptySegments = index.segments;
      const emptyReader = index.reader;
      index.forceMerge();
      expect(index.segmentCount).toBe(0);
      expect(index.segments).toBe(emptySegments);
      expect(index.reader).toBe(emptyReader);

      index.addBatch(batch(['a.txt', 'cat']));
      const segments = index.segments;
      const reader = index.reader;
      index.forceMerge();

      expect(index.segments).toBe(segments);
      expect(index.reader).toBe(reader);
    });
  });

  describe('reader snapshots', () => {
    test('should return the same reader until the index changes', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));

      expect(index.reader).toBe(index.reader);
    });

    test('should keep an old reader unchanged after add, delete and merge', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat'], ['b.txt', 'dog']));
      const oldReader = index.reader;
      const oldView = viewSnapshot(oldReader);

      index.addBatch(batch(['c.txt', 'owl']));
      index.delete('a.txt');
      index.forceMerge();

      expect(index.reader).not.toBe(oldReader);
      expect(viewSnapshot(oldReader)).toStrictEqual(oldView);
      expectView(index, [['b.txt', 'dog'], ['c.txt', 'owl']]);
    });

    test('should expose a frozen segment list', () => {
      const index = new SegmentedIndex();
      index.addBatch(batch(['a.txt', 'cat']));

      expect(Object.isFrozen(index.segments)).toBe(true);
    });
  });

  describe('restoring from segments', () => {
    test('should keep the given segments and tombstones without merging them', () => {
      const index = new SegmentedIndex({ mergeFactor: 2 }, [
        entryOf(segmentOf(['a.txt', 'cat'], ['b.txt', 'dog'], ['c.txt', 'owl']), [0, 1]),
        entryOf(segmentOf(['d.txt', 'fox'])),
      ]);

      expect(segmentSizes(index)).toStrictEqual([
        [3, 2],
        [1, 0],
      ]);
      expectView(index, [['c.txt', 'owl'], ['d.txt', 'fox']]);
      expect(index.delete('d.txt')).toBe(true);
      expect(index.delete('a.txt')).toBe(false);
    });

    test('should accept a deleted document whose source is live in another segment', () => {
      const index = new SegmentedIndex({}, [
        entryOf(segmentOf(['a.txt', 'cat'], ['b.txt', 'dog']), [0]),
        entryOf(segmentOf(['a.txt', 'fox'])),
      ]);

      expectView(index, [['b.txt', 'dog'], ['a.txt', 'fox']]);
    });

    test('should reject two live documents with the same source', () => {
      const error = catchError(
        () =>
          new SegmentedIndex({}, [
            entryOf(segmentOf(['a.txt', 'cat'])),
            entryOf(segmentOf(['a.txt', 'fox'])),
          ]),
      );

      expect(error).toBeInstanceOf(DuplicateSourceError);
      expect(error).toMatchObject({ message: 'Document source "a.txt" is already indexed' });
    });

    test('should not depend on later changes of the caller array', () => {
      const entries = [entryOf(segmentOf(['a.txt', 'cat']))];
      const index = new SegmentedIndex({}, entries);

      entries.push(entryOf(segmentOf(['b.txt', 'dog'])));

      expect(index.segmentCount).toBe(1);
    });
  });
});
