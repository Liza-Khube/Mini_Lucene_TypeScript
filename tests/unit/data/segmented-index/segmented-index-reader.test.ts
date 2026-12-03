import { describe, expect, test } from 'vitest';
import { assertIndexConsistent, toDocId } from '../../../../src/data/inverted-index/public-api.js';
import { SegmentedIndexReader } from '../../../../src/data/segmented-index/public-api.js';
import { entryOf, rebuiltIndex, segmentOf, viewSnapshot, type DocSpec } from './fixtures.js';

const A_DOCS: readonly DocSpec[] = [
  ['a0.txt', 'cat dog'],
  ['a1.txt', 'cat owl'],
  ['a2.txt', 'bird cat cat'],
];

const B_DOCS: readonly DocSpec[] = [
  ['b0.txt', 'dog fish'],
  ['b1.txt', 'cat'],
];

const LIVE_DOCS: readonly DocSpec[] = [A_DOCS[0]!, A_DOCS[2]!, ...B_DOCS];

const createReader = (): SegmentedIndexReader =>
  new SegmentedIndexReader([entryOf(segmentOf(...A_DOCS), [1]), entryOf(segmentOf(...B_DOCS))]);

describe('Data SegmentedIndex SegmentedIndexReader', () => {
  describe('an empty index', () => {
    test('should have no documents, no terms and average length 0', () => {
      const reader = new SegmentedIndexReader([]);

      expect(reader.documentCount).toBe(0);
      expect(reader.termCount).toBe(0);
      expect(reader.averageDocumentLength).toBe(0);
      expect([...reader.terms()]).toStrictEqual([]);
      expect(reader.getDocument(toDocId(0))).toBeUndefined();
      expect(reader.getPostings('cat').toArray()).toStrictEqual([]);
      expect(reader.getDocumentFrequency('cat')).toBe(0);
    });
  });

  describe('two segments with a tombstone', () => {
    test('should number live documents 0..n-1 in segment order, skipping the deleted one', () => {
      const reader = createReader();

      expect(reader.documentCount).toBe(4);
      expect([0, 1, 2, 3, 4].map((d) => reader.getDocument(toDocId(d)))).toStrictEqual([
        { docId: 0, source: 'a0.txt', length: 2 },
        { docId: 1, source: 'a2.txt', length: 3 },
        { docId: 2, source: 'b0.txt', length: 2 },
        { docId: 3, source: 'b1.txt', length: 1 },
        undefined,
      ]);
    });

    test('should concatenate postings of all segments and remap local ids to DocIds', () => {
      const reader = createReader();

      expect(reader.getPostings('cat').toArray()).toStrictEqual([
        { docId: 0, positions: [1] },
        { docId: 1, positions: [2, 3] },
        { docId: 3, positions: [1] },
      ]);
      expect(reader.getPostings('dog').toArray()).toStrictEqual([
        { docId: 0, positions: [2] },
        { docId: 2, positions: [1] },
      ]);
    });

    test('should count df, tf and positions over live documents only', () => {
      const reader = createReader();

      expect(reader.getDocumentFrequency('cat')).toBe(3);
      expect(reader.getTermFrequency('cat', toDocId(1))).toBe(2);
      expect(reader.getTermFrequency('cat', toDocId(2))).toBe(0);
      expect(reader.getPositions('cat', toDocId(1)).toArray()).toStrictEqual([2, 3]);
      expect(reader.getPositions('cat', toDocId(2)).toArray()).toStrictEqual([]);
      expect(reader.getPositions('unicorn', toDocId(0)).toArray()).toStrictEqual([]);
      expect(reader.getTermFrequency('unicorn', toDocId(0))).toBe(0);
    });

    test('should hide a term that occurs only in deleted documents', () => {
      const reader = createReader();

      expect(reader.getDocumentFrequency('owl')).toBe(0);
      expect(reader.getPostings('owl').toArray()).toStrictEqual([]);
      expect([...reader.terms()].sort()).toStrictEqual(['bird', 'cat', 'dog', 'fish']);
      expect(reader.termCount).toBe(4);
    });

    test('should average the lengths of live documents only', () => {
      expect(createReader().averageDocumentLength).toBe((2 + 3 + 2 + 1) / 4);
    });

    test('should look exactly like an InvertedIndex rebuilt from the live documents', () => {
      expect(viewSnapshot(createReader())).toStrictEqual(viewSnapshot(rebuiltIndex(LIVE_DOCS)));
    });

    test('should pass the inverted index consistency check', () => {
      expect(() => assertIndexConsistent(createReader())).not.toThrow();
    });
  });

  describe('segments without live documents', () => {
    test.each<{ name: string; deletedA: number[]; deletedB: number[]; live: DocSpec[] }>([
      { name: 'first segment', deletedA: [0, 1, 2], deletedB: [], live: [...B_DOCS] },
      { name: 'last segment', deletedA: [], deletedB: [0, 1], live: [...A_DOCS] },
      { name: 'both segments', deletedA: [0, 1, 2], deletedB: [0, 1], live: [] },
    ])('should skip the $name when all its documents are deleted', ({ deletedA, deletedB, live }) => {
      const reader = new SegmentedIndexReader([
        entryOf(segmentOf(...A_DOCS), deletedA),
        entryOf(segmentOf(...B_DOCS), deletedB),
      ]);

      expect(viewSnapshot(reader)).toStrictEqual(viewSnapshot(rebuiltIndex(live)));
    });

    test('should map DocIds across an empty segment between two live ones', () => {
      const reader = new SegmentedIndexReader([
        entryOf(segmentOf(['x.txt', 'cat'])),
        entryOf(segmentOf(...A_DOCS), [0, 1, 2]),
        entryOf(segmentOf(...B_DOCS)),
      ]);

      expect(viewSnapshot(reader)).toStrictEqual(
        viewSnapshot(rebuiltIndex([['x.txt', 'cat'], ...B_DOCS])),
      );
    });
  });

  describe('many segments', () => {
    test('should locate documents in every segment by binary search over the live bases', () => {
      const docs: DocSpec[] = Array.from({ length: 9 }, (_, i) => [`d${i}.txt`, `w${i % 3} common`]);
      const entries = [0, 3, 6].map((start) => entryOf(segmentOf(...docs.slice(start, start + 3)), [1]));
      const live = docs.filter((_, i) => i % 3 !== 1);

      expect(viewSnapshot(new SegmentedIndexReader(entries))).toStrictEqual(
        viewSnapshot(rebuiltIndex(live)),
      );
    });
  });

  describe('caching and immutability', () => {
    test('should return frozen postings with the same content on repeated calls', () => {
      const reader = createReader();
      const first = reader.getPostings('cat').toArray();
      const second = reader.getPostings('cat').toArray();

      expect(second).toStrictEqual(first);
      expect(second[0]).toBe(first[0]);
      expect(first.every((p) => Object.isFrozen(p) && Object.isFrozen(p.positions))).toBe(true);
    });

    test('should return a frozen document record', () => {
      expect(Object.isFrozen(createReader().getDocument(toDocId(0)))).toBe(true);
    });

    test('should not depend on later changes of the caller entry array', () => {
      const entries = [entryOf(segmentOf(...A_DOCS))];
      const reader = new SegmentedIndexReader(entries);

      entries.push(entryOf(segmentOf(...B_DOCS)));

      expect(reader.documentCount).toBe(3);
      expect(reader.getDocument(toDocId(3))).toBeUndefined();
    });
  });
});
