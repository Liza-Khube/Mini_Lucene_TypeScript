import { describe, expect, test } from 'vitest';
import type { IConsistencyView } from '../../../../src/data/inverted-index/public-api.js';
import {
  LiveDocs,
  Segment,
  SegmentedIndex,
  SegmentedIndexReader,
  toLocalDocId,
  type ISegmentEntry,
} from '../../../../src/data/segmented-index/public-api.js';
import { assertSegmentedIndexConsistent } from '../../../../src/data/segmented-index/consistency.js';
import { batch, entryOf, segmentOf } from './fixtures.js';

interface IRawSegment {
  readonly lengths: readonly number[];
  readonly localIds?: readonly number[];
  readonly postings: Readonly<Record<string, ReadonlyArray<readonly [localDocId: number, positions: readonly number[]]>>>;
}

const rawSegment = (raw: IRawSegment): Segment =>
  new Segment(
    raw.lengths.map((length, i) => ({
      localDocId: toLocalDocId(raw.localIds?.[i] ?? i),
      source: `doc${i}.txt`,
      length,
    })),
    new Map(
      Object.entries(raw.postings).map(([term, list]) => [
        term,
        list.map(([localDocId, positions]) => ({ localDocId: toLocalDocId(localDocId), positions })),
      ]),
    ),
  );

const viewOf = (segments: readonly ISegmentEntry[]) => ({
  segments,
  reader: new SegmentedIndexReader(segments),
});

const messageOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected function to throw');
};

describe('Data SegmentedIndex assertSegmentedIndexConsistent', () => {
  test('should pass for an index built by add, delete and merge', () => {
    const index = new SegmentedIndex({ mergeFactor: 2 });
    index.addBatch(batch(['a.txt', 'cat dog'], ['b.txt', 'cat']));
    index.addBatch(batch(['c.txt', 'owl']));
    index.delete('b.txt');

    expect(() => assertSegmentedIndexConsistent(index)).not.toThrow();
  });

  test('should pass for a hand-built segment with an empty document and stop-word gaps', () => {
    const segment = rawSegment({ lengths: [2, 0], postings: { cat: [[0, [1, 4]]] } });

    expect(() => assertSegmentedIndexConsistent(viewOf([entryOf(segment)]))).not.toThrow();
  });

  test.each<{ name: string; entries: () => ISegmentEntry[]; message: string }>([
    {
      name: 'an empty segment',
      entries: () => [{ segment: rawSegment({ lengths: [], postings: {} }), liveDocs: LiveDocs.allLive(0) }],
      message: 'Segmented index inconsistency: segment 0 is empty',
    },
    {
      name: 'live documents of another size',
      entries: () => [{ segment: segmentOf(['a.txt', 'cat'], ['b.txt', 'dog']), liveDocs: LiveDocs.allLive(3) }],
      message: 'Segmented index inconsistency: segment 0 has live documents for 3 documents, but holds 2',
    },
    {
      name: 'a segment without live documents',
      entries: () => [entryOf(segmentOf(['a.txt', 'cat'])), entryOf(segmentOf(['b.txt', 'dog']), [0])],
      message: 'Segmented index inconsistency: segment 1 has no live documents',
    },
    {
      name: 'a document with a wrong local id',
      entries: () => [entryOf(rawSegment({ lengths: [1], localIds: [1], postings: { cat: [[0, [1]]] } }))],
      message: 'Segmented index inconsistency: document 0 of segment 0 has local id 1',
    },
    {
      name: 'a term without postings',
      entries: () => [entryOf(rawSegment({ lengths: [1], postings: { cat: [[0, [1]]], dog: [] } }))],
      message: 'Segmented index inconsistency: term "dog" in segment 0 has no postings',
    },
    {
      name: 'postings out of order',
      entries: () => [entryOf(rawSegment({ lengths: [1, 1], postings: { cat: [[1, [1]], [0, [1]]] } }))],
      message: 'Segmented index inconsistency: invalid or out-of-order local id 0 for term "cat" in segment 0',
    },
    {
      name: 'a duplicated posting',
      entries: () => [entryOf(rawSegment({ lengths: [2, 0], postings: { cat: [[0, [1]], [0, [2]]] } }))],
      message: 'Segmented index inconsistency: invalid or out-of-order local id 0 for term "cat" in segment 0',
    },
    {
      name: 'a posting past the last document',
      entries: () => [entryOf(rawSegment({ lengths: [1], postings: { cat: [[0, [1]], [1, [1]]] } }))],
      message: 'Segmented index inconsistency: invalid or out-of-order local id 1 for term "cat" in segment 0',
    },
    {
      name: 'a repeated position',
      entries: () => [entryOf(rawSegment({ lengths: [2], postings: { cat: [[0, [2, 2]]] } }))],
      message: 'Segmented index inconsistency: invalid position 2 of term "cat" in document 0 of segment 0',
    },
    {
      name: 'position 0',
      entries: () => [entryOf(rawSegment({ lengths: [1], postings: { cat: [[0, [0]]] } }))],
      message: 'Segmented index inconsistency: invalid position 0 of term "cat" in document 0 of segment 0',
    },
    {
      name: 'a fractional position',
      entries: () => [entryOf(rawSegment({ lengths: [1], postings: { cat: [[0, [1.5]]] } }))],
      message: 'Segmented index inconsistency: invalid position 1.5 of term "cat" in document 0 of segment 0',
    },
    {
      name: 'term frequencies that do not add up to the document lengths',
      entries: () => [entryOf(rawSegment({ lengths: [2], postings: { cat: [[0, [1]]] } }))],
      message:
        'Segmented index inconsistency: segment 0: total term frequency (1) does not equal total document length (2)',
    },
    {
      name: 'a live source in two segments',
      entries: () => [entryOf(segmentOf(['a.txt', 'cat'])), entryOf(segmentOf(['a.txt', 'dog']))],
      message: 'Segmented index inconsistency: live source "a.txt" occurs more than once',
    },
  ])('should report $name', ({ entries, message }) => {
    expect(messageOf(() => assertSegmentedIndexConsistent(viewOf(entries())))).toBe(message);
  });

  test('should accept a source that is deleted in one segment and live in another', () => {
    const entries = [
      entryOf(segmentOf(['a.txt', 'cat'], ['b.txt', 'owl']), [0]),
      entryOf(segmentOf(['a.txt', 'dog'])),
    ];

    expect(() => assertSegmentedIndexConsistent(viewOf(entries))).not.toThrow();
  });

  test('should report a reader that does not show the live documents of the segments', () => {
    const entries = [entryOf(segmentOf(['a.txt', 'cat'], ['b.txt', 'dog']))];
    const reader = new SegmentedIndexReader([entryOf(segmentOf(['a.txt', 'cat']))]);

    expect(messageOf(() => assertSegmentedIndexConsistent({ segments: entries, reader }))).toBe(
      'Segmented index inconsistency: reader has 1 documents, but the segments have 2 live documents',
    );
  });

  test('should run the inverted index consistency check on the reader', () => {
    const entries = [entryOf(segmentOf(['a.txt', 'cat']))];
    const real = new SegmentedIndexReader(entries);
    const reader: IConsistencyView = {
      documentCount: real.documentCount,
      terms: () => real.terms(),
      getPostings: (term) => real.getPostings(term),
      getDocumentFrequency: (term) => real.getDocumentFrequency(term) + 1,
      getTermFrequency: (term, docId) => real.getTermFrequency(term, docId),
      getDocument: (docId) => real.getDocument(docId),
    };

    expect(messageOf(() => assertSegmentedIndexConsistent({ segments: entries, reader }))).toBe(
      'Index inconsistency: df mismatch for "cat" (expected 1, got 2)',
    );
  });
});
