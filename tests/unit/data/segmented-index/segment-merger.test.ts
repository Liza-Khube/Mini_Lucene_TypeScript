import { describe, expect, test, vi } from 'vitest';
import { SegmentedIndexReader } from '../../../../src/data/segmented-index/public-api.js';
import { mergeSegments, mergeUntilStable } from '../../../../src/data/segmented-index/segment-merger.js';
import type { IMergeRange, ISegmentEntry } from '../../../../src/data/segmented-index/types.js';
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

const MAX_TERM_READS = 1000;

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

  test('should throw an internal error after as many rounds as terms when a segment cursor stops moving', () => {
    const segment = segmentOf(['a.txt', 'cat dog']);
    let reads = 0;
    vi.spyOn(segment, 'terms').mockImplementation(() => {
      reads += 1;
      if (reads > MAX_TERM_READS) {
        throw new Error('Segment merge kept reading the term dictionary without stopping');
      }
      return reads % 2 === 1 ? ['cat', 'dog'] : ['dog', 'owl'];
    });

    expect(() => mergeSegments([entryOf(segment)])).toThrow(
      'Internal error: segment merge exceeded the round limit of 2',
    );
  });
});

describe('Data SegmentedIndex mergeUntilStable', () => {
  const entries = [entryOf(segmentOf(...A_DOCS), [1]), entryOf(segmentOf(...B_DOCS))];

  const rangesThenStop = (count: number) => {
    let left = count;
    return (): IMergeRange | null => {
      left -= 1;
      return left >= 0 ? { start: 0, end: 1 } : null;
    };
  };

  test('should merge the ranges found by the policy until it finds none', () => {
    const mergeAll = (current: readonly ISegmentEntry[], range: IMergeRange): ISegmentEntry[] => [
      ...current.slice(0, range.start),
      entryOf(mergeSegments(current.slice(range.start, range.end))),
      ...current.slice(range.end),
    ];

    const result = mergeUntilStable(
      entries,
      (current) => (current.length > 1 ? { start: 0, end: current.length } : null),
      mergeAll,
    );

    expect(result.map(({ segment }) => segmentContent(segment))).toStrictEqual([
      segmentContent(segmentOf(A_DOCS[0]!, A_DOCS[2]!, ...B_DOCS)),
    ]);
  });

  test('should return the entries unchanged when the policy finds no merge', () => {
    expect(mergeUntilStable(entries, () => null, () => [])).toBe(entries);
  });

  test('should allow as many steps as there are segments and deleted documents', () => {
    let steps = 0;

    const result = mergeUntilStable(entries, rangesThenStop(3), (current) => {
      steps += 1;
      return current;
    });

    expect(result).toBe(entries);
    expect(steps).toBe(3);
  });

  test('should throw an internal error instead of looping when the policy never stops finding merges', () => {
    let steps = 0;

    expect(() =>
      mergeUntilStable(entries, rangesThenStop(Number.POSITIVE_INFINITY), (current) => {
        steps += 1;
        return current;
      }),
    ).toThrow('Internal error: segment merges exceeded the step limit of 3');
    expect(steps).toBe(3);
  });
});
