import { describe, expect, test } from 'vitest';
import {
  DuplicateSourceError,
  InvalidTokenPositionError,
} from '../../../../src/data/inverted-index/public-api.js';
import { Segment, buildSegment, toLocalDocId } from '../../../../src/data/segmented-index/public-api.js';
import type { ISegmentPosting } from '../../../../src/data/segmented-index/types.js';
import { rebuiltIndex, segmentContent, segmentOf } from './fixtures.js';

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected function to throw');
};

describe('Data SegmentedIndex Segment', () => {
  describe('buildSegment', () => {
    test('should store the batch with local ids in batch order, sorted terms and positions', () => {
      const segment = segmentOf(['b.txt', 'cat dog cat'], ['a.txt', 'dog'], ['c.txt', 'bird']);

      expect(segmentContent(segment)).toStrictEqual({
        size: 3,
        totalLength: 5,
        documents: [
          { localDocId: 0, source: 'b.txt', length: 3 },
          { localDocId: 1, source: 'a.txt', length: 1 },
          { localDocId: 2, source: 'c.txt', length: 1 },
        ],
        terms: ['bird', 'cat', 'dog'],
        postings: [
          { term: 'bird', postings: [{ localDocId: 2, positions: [1] }] },
          { term: 'cat', postings: [{ localDocId: 0, positions: [1, 3] }] },
          {
            term: 'dog',
            postings: [
              { localDocId: 0, positions: [2] },
              { localDocId: 1, positions: [1] },
            ],
          },
        ],
      });
    });

    test('should hold the same postings as an InvertedIndex over the same batch', () => {
      const docs = [
        ['x.txt', 'red green blue red'],
        ['y.txt', ''],
        ['z.txt', 'green green'],
      ] as const;
      const segment = segmentOf(...docs);
      const index = rebuiltIndex(docs);

      for (const term of index.terms()) {
        expect(
          segment.getPostings(term).map((p) => ({ docId: p.localDocId, positions: p.positions })),
        ).toStrictEqual(index.getPostings(term).toArray());
      }
      expect(segment.terms()).toHaveLength(index.termCount);
    });

    test('should sort terms by UTF-16 code units', () => {
      const segment = segmentOf(['a.txt', 'dog Zeta apple cat été Apple']);

      expect(segment.terms()).toStrictEqual(['Apple', 'Zeta', 'apple', 'cat', 'dog', 'été']);
    });

    test('should keep an empty document with length 0', () => {
      const segment = segmentOf(['empty.txt', ''], ['one.txt', 'cat']);

      expect(segment.size).toBe(2);
      expect(segment.totalLength).toBe(1);
      expect(segment.getDocument(toLocalDocId(0))).toStrictEqual({
        localDocId: 0,
        source: 'empty.txt',
        length: 0,
      });
    });

    test('should count gaps left by stop words in positions, not in the length', () => {
      const segment = buildSegment([
        {
          source: 'a.txt',
          tokens: [
            { term: 'cat', position: 2 },
            { term: 'dog', position: 7 },
          ],
        },
      ]);

      expect(segment.totalLength).toBe(2);
      expect(segment.getPostings('dog')).toStrictEqual([{ localDocId: 0, positions: [7] }]);
    });

    test('should build an empty segment from an empty batch', () => {
      expect(segmentContent(buildSegment([]))).toStrictEqual({
        size: 0,
        totalLength: 0,
        documents: [],
        terms: [],
        postings: [],
      });
    });

    test('should throw DuplicateSourceError for a source repeated in the batch', () => {
      const error = catchError(() => segmentOf(['a.txt', 'cat'], ['a.txt', 'dog']));

      expect(error).toBeInstanceOf(DuplicateSourceError);
      expect(error).toMatchObject({ message: 'Document source "a.txt" is already indexed' });
    });

    test('should throw InvalidTokenPositionError for positions that do not increase', () => {
      const error = catchError(() =>
        buildSegment([
          {
            source: 'a.txt',
            tokens: [
              { term: 'cat', position: 2 },
              { term: 'dog', position: 2 },
            ],
          },
        ]),
      );

      expect(error).toBeInstanceOf(InvalidTokenPositionError);
    });

    test.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
      'should store the term %j like any other term',
      (term) => {
        const segment = segmentOf(['a.txt', `${term} cat`]);

        expect(segment.getPostings(term)).toStrictEqual([{ localDocId: 0, positions: [1] }]);
        expect(segment.terms()).toContain(term);
      },
    );
  });

  describe('lookups', () => {
    const segment = segmentOf(['a.txt', 'cat'], ['b.txt', 'dog']);

    test('should return undefined for a local id past the last document', () => {
      expect(segment.getDocument(toLocalDocId(2))).toBeUndefined();
    });

    test('should return no postings for an unknown term', () => {
      expect(segment.getPostings('bird')).toStrictEqual([]);
    });

    test('should return documents in local id order', () => {
      expect(segment.documents().map((doc) => doc.source)).toStrictEqual(['a.txt', 'b.txt']);
    });
  });

  describe('immutability', () => {
    const segment = segmentOf(['a.txt', 'cat dog'], ['b.txt', 'cat']);

    test('should freeze the term list, the document list and each document', () => {
      expect(Object.isFrozen(segment.terms())).toBe(true);
      expect(Object.isFrozen(segment.documents())).toBe(true);
      expect(segment.documents().every((doc) => Object.isFrozen(doc))).toBe(true);
    });

    test('should freeze posting lists, postings and positions', () => {
      const postings = segment.getPostings('cat');

      expect(Object.isFrozen(postings)).toBe(true);
      expect(postings.every((p) => Object.isFrozen(p) && Object.isFrozen(p.positions))).toBe(true);
      expect(Object.isFrozen(segment.getPostings('bird'))).toBe(true);
    });

    test('should refuse to change a frozen document', () => {
      const document = segment.documents()[0]!;

      expect(Reflect.set(document, 'source', 'x.txt')).toBe(false);
      expect(document.source).toBe('a.txt');
    });

    test('should not change when the caller changes the batch afterwards', () => {
      const tokens = [
        { term: 'cat', position: 1 },
        { term: 'dog', position: 2 },
      ];
      const built = buildSegment([{ source: 'a.txt', tokens }]);

      tokens.push({ term: 'owl', position: 9 });

      expect(built.terms()).toStrictEqual(['cat', 'dog']);
      expect(built.totalLength).toBe(2);
    });
  });

  describe('Segment constructor', () => {
    test('should sort the terms of the given map itself', () => {
      const posting: ISegmentPosting = { localDocId: toLocalDocId(0), positions: [1] };
      const segment = new Segment(
        [{ localDocId: toLocalDocId(0), source: 'a.txt', length: 2 }],
        new Map([
          ['zebra', [posting]],
          ['apple', [{ localDocId: toLocalDocId(0), positions: [2] }]],
        ]),
      );

      expect(segment.terms()).toStrictEqual(['apple', 'zebra']);
      expect(segment.totalLength).toBe(2);
      expect(Object.isFrozen(segment.getPostings('zebra'))).toBe(true);
      expect(Object.isFrozen(segment.getPostings('zebra')[0])).toBe(true);
      expect(Object.isFrozen(segment.getPostings('zebra')[0]!.positions)).toBe(true);
    });
  });
});
