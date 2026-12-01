import { describe, expect, test } from 'vitest';
import {
  assertIndexConsistent,
  toDocId,
  type ICursor,
  type IConsistencyView,
  type IPosting,
} from '../../../../src/data/inverted-index/public-api.js';

interface FakeIndexSpec {
  readonly docs: readonly (number | undefined)[];
  readonly postings: Readonly<Record<string, ReadonlyArray<{ docId: number; positions: readonly number[] }>>>;
  readonly dfOverride?: Readonly<Record<string, number>>;
  readonly tfOverride?: Readonly<Record<string, number>>;
}

function createCursor<T>(items: readonly T[]): ICursor<T> {
  return {
    hasNext: () => items.length > 0,
    toArray: () => [...items],
    *[Symbol.iterator]() {
      yield* items;
    },
  };
}

function buildConsistencyView(spec: FakeIndexSpec): IConsistencyView {
  const postingsMap = new Map<string, IPosting[]>();
  for (const [term, list] of Object.entries(spec.postings)) {
    postingsMap.set(
      term,
      list.map(({ docId, positions }) => ({ docId: toDocId(docId), positions })),
    );
  }

  return {
    documentCount: spec.docs.length,
    terms: () => postingsMap.keys(),
    getPostings: (term) => createCursor(postingsMap.get(term) ?? []),
    getDocumentFrequency: (term) => spec.dfOverride?.[term] ?? postingsMap.get(term)?.length ?? 0,
    getTermFrequency: (term, docId) => {
      const override = spec.tfOverride?.[`${term}:${docId}`];
      if (override !== undefined) {
        return override;
      }
      return postingsMap.get(term)?.find((p) => p.docId === docId)?.positions.length ?? 0;
    },
    getDocument: (docId) => {
      const length = spec.docs[docId];
      return length === undefined ? undefined : { docId, source: `doc${docId}.txt`, length };
    },
  };
}

describe('Data InvertedIndex assertIndexConsistent', () => {
  test('should pass for a consistent fake index', () => {
    const view = buildConsistencyView({
      docs: [2, 1],
      postings: {
        cat: [
          { docId: 0, positions: [1] },
          { docId: 1, positions: [1] },
        ],
        dog: [{ docId: 0, positions: [2] }],
      },
    });

    expect(() => assertIndexConsistent(view)).not.toThrow();
  });

  test.each<{ name: string; spec: FakeIndexSpec; expectedMessage: string }>([
    {
      name: 'df mismatch',
      spec: {
        docs: [1],
        postings: { cat: [{ docId: 0, positions: [1] }] },
        dfOverride: { cat: 2 },
      },
      expectedMessage: 'Index inconsistency: df mismatch for "cat" (expected 1, got 2)',
    },
    {
      name: 'docId out of order (duplicate docId)',
      spec: {
        docs: [2],
        postings: {
          cat: [
            { docId: 0, positions: [1] },
            { docId: 0, positions: [2] },
          ],
        },
      },
      expectedMessage: 'Index inconsistency: invalid or out-of-order docId 0 for term "cat"',
    },
    {
      name: 'docId >= documentCount',
      spec: {
        docs: [1],
        postings: { cat: [{ docId: 1, positions: [1] }] },
      },
      expectedMessage: 'Index inconsistency: invalid or out-of-order docId 1 for term "cat"',
    },
    {
      name: 'position 0',
      spec: {
        docs: [1],
        postings: { cat: [{ docId: 0, positions: [0] }] },
      },
      expectedMessage: 'Index inconsistency: invalid position 0 in doc 0 for term "cat"',
    },
    {
      name: 'non-integer position',
      spec: {
        docs: [1],
        postings: { cat: [{ docId: 0, positions: [1.5] }] },
      },
      expectedMessage: 'Index inconsistency: invalid position 1.5 in doc 0 for term "cat"',
    },
    {
      name: 'non-increasing positions',
      spec: {
        docs: [2],
        postings: { cat: [{ docId: 0, positions: [2, 2] }] },
      },
      expectedMessage: 'Index inconsistency: invalid position 2 in doc 0 for term "cat"',
    },
    {
      name: 'tf mismatch',
      spec: {
        docs: [1],
        postings: { cat: [{ docId: 0, positions: [1] }] },
        tfOverride: { 'cat:0': 5 },
      },
      expectedMessage: 'Index inconsistency: tf mismatch for "cat" in doc 0',
    },
    {
      name: 'missing document info',
      spec: {
        docs: [undefined],
        postings: {},
      },
      expectedMessage: 'Index inconsistency: missing document info for docId 0',
    },
    {
      name: 'total tf does not equal total document length',
      spec: {
        docs: [3],
        postings: { cat: [{ docId: 0, positions: [1] }] },
      },
      expectedMessage:
        'Index inconsistency: total term frequency (1) does not equal total document length (3)',
    },
  ])('should throw for $name', ({ spec, expectedMessage }) => {
    const view = buildConsistencyView(spec);

    expect(() => assertIndexConsistent(view)).toThrow(expectedMessage);
  });
});
