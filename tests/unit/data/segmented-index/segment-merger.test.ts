import { describe, expect, test } from 'vitest';
import { SegmentedIndexReader } from '../../../../src/data/segmented-index/public-api.js';
import { mergeSegments } from '../../../../src/data/segmented-index/segment-merger.js';
import { entryOf, segmentContent, segmentOf, viewSnapshot, type DocSpec } from './fixtures.js';

const A_DOCS: readonly DocSpec[] = [
  ['a0.txt', 'cat dog'],
  ['a1.txt', 'cat owl'],
  ['a2.txt', 'bird cat cat'],
];

const B_DOCS: readonly DocSpec[] = [
  ['b0.txt', 'dog fish'],
  ['b1.txt', 'cat'],
];

describe('Data SegmentedIndex mergeSegments', () => {
  test('should concatenate two clean segments, renumbering local ids in order', () => {
    const merged = mergeSegments([entryOf(segmentOf(...A_DOCS)), entryOf(segmentOf(...B_DOCS))]);

    expect(segmentContent(merged)).toStrictEqual(segmentContent(segmentOf(...A_DOCS, ...B_DOCS)));
    expect(merged.documents().map((doc) => [doc.localDocId, doc.source])).toStrictEqual([
      [0, 'a0.txt'],
      [1, 'a1.txt'],
      [2, 'a2.txt'],
      [3, 'b0.txt'],
      [4, 'b1.txt'],
    ]);
  });

  test('should keep a term that occurs in only one of the segments', () => {
    const merged = mergeSegments([entryOf(segmentOf(...A_DOCS)), entryOf(segmentOf(...B_DOCS))]);

    expect(merged.getPostings('fish')).toStrictEqual([{ localDocId: 3, positions: [2] }]);
    expect(merged.getPostings('bird')).toStrictEqual([{ localDocId: 2, positions: [1] }]);
  });

  test('should drop deleted documents and a term that occurs only in them', () => {
    const merged = mergeSegments([entryOf(segmentOf(...A_DOCS), [1]), entryOf(segmentOf(...B_DOCS))]);

    expect(segmentContent(merged)).toStrictEqual(
      segmentContent(segmentOf(A_DOCS[0]!, A_DOCS[2]!, ...B_DOCS)),
    );
    expect(merged.terms()).not.toContain('owl');
  });

  test.each<{ name: string; deleted: number[]; live: DocSpec[] }>([
    { name: 'first', deleted: [0], live: [A_DOCS[1]!, A_DOCS[2]!] },
    { name: 'last', deleted: [2], live: [A_DOCS[0]!, A_DOCS[1]!] },
    { name: 'first and last', deleted: [0, 2], live: [A_DOCS[1]!] },
  ])('should rewrite one segment without its $name document', ({ deleted, live }) => {
    const merged = mergeSegments([entryOf(segmentOf(...A_DOCS), deleted)]);

    expect(segmentContent(merged)).toStrictEqual(segmentContent(segmentOf(...live)));
  });

  test('should produce an empty segment when every document is deleted', () => {
    const merged = mergeSegments([entryOf(segmentOf(...A_DOCS), [0, 1, 2]), entryOf(segmentOf(...B_DOCS), [0, 1])]);

    expect(segmentContent(merged)).toStrictEqual({
      size: 0,
      totalLength: 0,
      documents: [],
      terms: [],
      postings: [],
    });
  });

  test('should merge the term dictionaries of three segments whose terms interleave', () => {
    const first: DocSpec[] = [['1.txt', 'apple melon']];
    const second: DocSpec[] = [['2.txt', 'banana zebra apple']];
    const third: DocSpec[] = [['3.txt', 'melon cherry'], ['4.txt', 'apple']];

    const merged = mergeSegments([
      entryOf(segmentOf(...first)),
      entryOf(segmentOf(...second)),
      entryOf(segmentOf(...third)),
    ]);

    expect(segmentContent(merged)).toStrictEqual(
      segmentContent(segmentOf(...first, ...second, ...third)),
    );
    expect(merged.terms()).toStrictEqual(['apple', 'banana', 'cherry', 'melon', 'zebra']);
  });

  test('should reuse the positions arrays instead of copying them', () => {
    const source = segmentOf(...A_DOCS);

    const merged = mergeSegments([entryOf(source, [0])]);

    expect(merged.getPostings('bird')[0]!.positions).toBe(source.getPostings('bird')[0]!.positions);
  });

  test('should give the same reader view before and after the merge', () => {
    const entries = [
      entryOf(segmentOf(...A_DOCS), [1]),
      entryOf(segmentOf(...B_DOCS), [0]),
      entryOf(segmentOf(['c0.txt', 'cat cat owl'])),
    ];

    const before = new SegmentedIndexReader(entries);
    const after = new SegmentedIndexReader([entryOf(mergeSegments(entries))]);

    expect(viewSnapshot(after)).toStrictEqual(viewSnapshot(before));
  });
});
