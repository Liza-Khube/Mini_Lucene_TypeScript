import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  SearchEngine,
  type IDocumentInput,
  type SearchResult,
} from '../../src/application/search-engine/public-api.js';
import {
  DuplicateSourceError,
  InvertedIndex,
  type IToken,
} from '../../src/data/inverted-index/public-api.js';
import { SegmentedIndex, type IIndexDocument } from '../../src/data/segmented-index/public-api.js';
import { assertSegmentedIndexConsistent } from '../../src/data/segmented-index/consistency.js';
import { findMerge, type IMergePolicy } from '../../src/data/segmented-index/merge-policy.js';
import type { ISegmentStats } from '../../src/data/segmented-index/types.js';
import {
  deserializeSegmentedIndex,
  serializeSegmentedIndex,
} from '../../src/infrastructure/serialization/public-api.js';
import { viewSnapshot } from '../unit/data/segmented-index/fixtures.js';
import { FC_ENGINE_PARAMS, FC_PARAMS, STEM_FAMILY_WORDS, STOP_WORDS_SAMPLE } from './arbitraries.js';

const SOURCES = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.txt'] as const;
const TERMS = ['cat', 'dog', 'owl', 'fox', 'bee'] as const;

type DataStep =
  | { readonly kind: 'add'; readonly docs: readonly IIndexDocument[] }
  | { readonly kind: 'delete'; readonly source: string }
  | { readonly kind: 'forceMerge' }
  | { readonly kind: 'roundTrip' };

const tokensArb: fc.Arbitrary<IToken[]> = fc
  .array(fc.tuple(fc.constantFrom(...TERMS), fc.integer({ min: 1, max: 3 })), { maxLength: 6 })
  .map((pairs) => {
    let position = 0;
    return pairs.map(([term, gap]) => {
      position += gap;
      return { term, position };
    });
  });

const documentArb: fc.Arbitrary<IIndexDocument> = fc.record({
  source: fc.constantFrom(...SOURCES),
  tokens: tokensArb,
});

const dataStepArb: fc.Arbitrary<DataStep> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .array(documentArb, { minLength: 1, maxLength: 3 })
      .map((docs): DataStep => ({ kind: 'add', docs })),
  },
  {
    weight: 4,
    arbitrary: fc
      .constantFrom(...SOURCES, 'unknown.txt')
      .map((source): DataStep => ({ kind: 'delete', source })),
  },
  { weight: 1, arbitrary: fc.constant<DataStep>({ kind: 'forceMerge' }) },
  { weight: 1, arbitrary: fc.constant<DataStep>({ kind: 'roundTrip' }) },
);

const policyArb: fc.Arbitrary<IMergePolicy> = fc.record({
  mergeFactor: fc.integer({ min: 2, max: 3 }),
  maxDeletedRatio: fc.constantFrom(0, 0.3, 0.5, 1),
});

const rebuild = (docs: readonly IIndexDocument[]): InvertedIndex => {
  const index = new InvertedIndex();
  for (const doc of docs) {
    index.addDocument(doc.source, doc.tokens);
  }
  return index;
};

const statsOf = (index: SegmentedIndex): ISegmentStats[] =>
  index.segments.map((entry) => ({
    liveCount: entry.liveDocs.liveCount,
    deletedCount: entry.liveDocs.deletedCount,
  }));

const catchError = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
};

describe('Property: SegmentedIndex against a rebuilt InvertedIndex', () => {
  test('should show the live documents of the model after every add, delete, merge and round trip', () => {
    const counters = { merges: 0, mergesWithDeletions: 0, rejectedBatches: 0, deletions: 0 };

    fc.assert(
      fc.property(policyArb, fc.array(dataStepArb, { minLength: 1, maxLength: 25 }), (policy, steps) => {
        let index = new SegmentedIndex(policy);
        let model: IIndexDocument[] = [];

        for (const step of steps) {
          const segmentsBefore = index.segmentCount;
          const deletedBefore = index.deletedCount;
          const snapshotBefore = viewSnapshot(index.reader);

          switch (step.kind) {
            case 'add': {
              const sources = step.docs.map((doc) => doc.source);
              const live = new Set(model.map((doc) => doc.source));
              const isValid =
                new Set(sources).size === sources.length && sources.every((source) => !live.has(source));
              const error = catchError(() => index.addBatch(step.docs));
              if (isValid) {
                expect(error).toBeUndefined();
                model = [...model, ...step.docs];
                if (index.segmentCount <= segmentsBefore) {
                  counters.merges += 1;
                }
              } else {
                expect(error).toBeInstanceOf(DuplicateSourceError);
                expect(viewSnapshot(index.reader)).toStrictEqual(snapshotBefore);
                expect(index.segmentCount).toBe(segmentsBefore);
                counters.rejectedBatches += 1;
              }
              break;
            }
            case 'delete': {
              const expected = model.some((doc) => doc.source === step.source);
              expect(index.delete(step.source)).toBe(expected);
              model = model.filter((doc) => doc.source !== step.source);
              if (expected) {
                counters.deletions += 1;
              }
              break;
            }
            case 'forceMerge':
              index.forceMerge();
              expect(index.segmentCount).toBe(model.length === 0 ? 0 : 1);
              expect(index.deletedCount).toBe(0);
              break;
            case 'roundTrip': {
              const loaded = deserializeSegmentedIndex(serializeSegmentedIndex(index), policy);
              expect(loaded.segmentCount).toBe(index.segmentCount);
              expect(loaded.deletedCount).toBe(index.deletedCount);
              index = loaded;
              break;
            }
          }

          if (deletedBefore > 0 && index.deletedCount < deletedBefore && step.kind !== 'roundTrip') {
            counters.mergesWithDeletions += 1;
          }

          assertSegmentedIndexConsistent(index);
          expect(viewSnapshot(index.reader)).toStrictEqual(viewSnapshot(rebuild(model)));
          expect(index.deletedCount).toBe(
            index.segments.reduce((sum, entry) => sum + entry.liveDocs.deletedCount, 0),
          );
          if (step.kind !== 'roundTrip') {
            expect(findMerge(statsOf(index), policy)).toBeNull();
          }
        }
      }),
      FC_PARAMS,
    );

    expect(counters.merges).toBeGreaterThan(0);
    expect(counters.mergesWithDeletions).toBeGreaterThan(0);
    expect(counters.rejectedBatches).toBeGreaterThan(0);
    expect(counters.deletions).toBeGreaterThan(0);
  });
});

describe('Property: merge policy', () => {
  const segmentStatsArb: fc.Arbitrary<ISegmentStats[]> = fc.array(
    fc.record({ liveCount: fc.nat({ max: 40 }), deletedCount: fc.nat({ max: 10 }) }),
    { maxLength: 20 },
  );

  test('should reach a state without merges in a bounded number of steps, and each step should shrink the index', () => {
    fc.assert(
      fc.property(policyArb, segmentStatsArb, (policy, initial) => {
        let current = initial.filter((s) => s.liveCount + s.deletedCount > 0);
        const liveTotal = current.reduce((sum, s) => sum + s.liveCount, 0);
        const maxSteps = 2 * current.length + 1;

        for (let step = 0; step <= maxSteps; step += 1) {
          const range = findMerge(current, policy);
          if (range === null) {
            expect(current.every((s) => s.liveCount > 0)).toBe(true);
            expect(current.reduce((sum, s) => sum + s.liveCount, 0)).toBe(liveTotal);
            return;
          }
          expect(range.start).toBeGreaterThanOrEqual(0);
          expect(range.end).toBeGreaterThan(range.start);
          expect(range.end).toBeLessThanOrEqual(current.length);

          const merged = current.slice(range.start, range.end);
          const live = merged.reduce((sum, s) => sum + s.liveCount, 0);
          const deleted = merged.reduce((sum, s) => sum + s.deletedCount, 0);
          expect(range.end - range.start > 1 || deleted > 0).toBe(true);

          current = [
            ...current.slice(0, range.start),
            ...(live === 0 ? [] : [{ liveCount: live, deletedCount: 0 }]),
            ...current.slice(range.end),
          ];
        }
        throw new Error('merge policy did not reach a state without merges');
      }),
      FC_PARAMS,
    );
  });

  const levelOf = (liveCount: number, mergeFactor: number): number => {
    let level = 0;
    for (let power = mergeFactor; power <= liveCount; power *= mergeFactor) {
      level += 1;
    }
    return level;
  };

  const settle = (segments: ISegmentStats[], policy: IMergePolicy): ISegmentStats[] => {
    let current = segments;
    for (let step = 0; step <= segments.length; step += 1) {
      const range = findMerge(current, policy);
      if (range === null) {
        return current;
      }
      const live = current.slice(range.start, range.end).reduce((sum, s) => sum + s.liveCount, 0);
      current = [...current.slice(0, range.start), { liveCount: live, deletedCount: 0 }, ...current.slice(range.end)];
    }
    throw new Error('merge policy did not reach a state without merges');
  };

  test('should leave fewer than mergeFactor segments in each window once no merge is left, so at most (mergeFactor - 1) * (top level + 1) segments', () => {
    let atLeastMergeFactorSegments = 0;

    fc.assert(
      fc.property(policyArb, fc.array(fc.integer({ min: 1, max: 40 }), { maxLength: 30 }), (policy, batches) => {
        let current: ISegmentStats[] = [];
        for (const liveCount of batches) {
          current = settle([...current, { liveCount, deletedCount: 0 }], policy);
        }

        const levels = current.map((s) => levelOf(s.liveCount, policy.mergeFactor));
        let windowSize = 0;
        levels.forEach((level, i) => {
          windowSize += 1;
          if (levels.slice(i + 1).every((later) => later < level)) {
            expect(windowSize).toBeLessThan(policy.mergeFactor);
            windowSize = 0;
          }
        });
        expect(current.length).toBeLessThanOrEqual((policy.mergeFactor - 1) * (Math.max(-1, ...levels) + 1));

        if (current.length >= policy.mergeFactor) {
          atLeastMergeFactorSegments += 1;
        }
      }),
      FC_PARAMS,
    );

    expect(atLeastMergeFactorSegments).toBeGreaterThan(0);
  });
});

type EngineStep =
  | { readonly kind: 'add'; readonly texts: readonly string[] }
  | { readonly kind: 'delete'; readonly pick: number; readonly known: boolean }
  | { readonly kind: 'merge' };

const ENGINE_WORDS = [...STEM_FAMILY_WORDS, ...STOP_WORDS_SAMPLE];

const QUERIES = [
  'cat',
  'dogs OR run',
  'connect AND NOT red',
  '"cat dog"',
  '(green OR blue) AND real',
  'catt~',
  'runing~ OR 99',
] as const;

const textArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...ENGINE_WORDS), { maxLength: 8 })
  .map((words) => words.join(' '));

const engineStepArb: fc.Arbitrary<EngineStep> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc
      .array(textArb, { minLength: 1, maxLength: 3 })
      .map((texts): EngineStep => ({ kind: 'add', texts })),
  },
  {
    weight: 3,
    arbitrary: fc
      .record({ pick: fc.nat(), known: fc.boolean() })
      .map(({ pick, known }): EngineStep => ({ kind: 'delete', pick, known })),
  },
  { weight: 1, arbitrary: fc.constant<EngineStep>({ kind: 'merge' }) },
);

const outcomeOf = (result: SearchResult) =>
  result.status === 'ok'
    ? {
        status: result.status,
        totalHits: result.totalHits,
        fuzzyExpansions: result.fuzzyExpansions,
        hits: result.hits,
      }
    : { status: result.status };

describe('Property: SearchEngine with incremental updates against a fresh index', () => {
  test('should return the same search results as indexDocuments over the live documents', () => {
    fc.assert(
      fc.property(
        policyArb,
        fc.array(textArb, { minLength: 1, maxLength: 4 }),
        fc.array(engineStepArb, { minLength: 1, maxLength: 12 }),
        (policy, initialTexts, steps) => {
          let nextId = 0;
          const nextDocs = (texts: readonly string[]): IDocumentInput[] =>
            texts.map((rawText) => {
              nextId += 1;
              return { source: `doc-${String(nextId).padStart(4, '0')}.txt`, rawText };
            });

          const engine = new SearchEngine({ mergePolicy: policy });
          let model = nextDocs(initialTexts);
          engine.indexDocuments(model);

          for (const step of steps) {
            switch (step.kind) {
              case 'add': {
                const docs = nextDocs(step.texts);
                const summary = engine.addDocuments(docs);
                model = [...model, ...docs];
                expect(summary.addedCount).toBe(docs.length);
                expect(summary.documentCount).toBe(model.length);
                break;
              }
              case 'delete': {
                const source =
                  step.known && model.length > 0
                    ? model[step.pick % model.length]!.source
                    : 'missing.txt';
                expect(engine.delete(source)).toBe(source !== 'missing.txt');
                model = model.filter((doc) => doc.source !== source);
                break;
              }
              case 'merge':
                expect(engine.merge()).toMatchObject({
                  segmentCount: model.length === 0 ? 0 : 1,
                  documentCount: model.length,
                });
                break;
            }
          }

          const fresh = new SearchEngine();
          fresh.indexDocuments(model);
          expect(engine.stats().documentCount).toBe(fresh.stats().documentCount);
          expect(engine.stats().termCount).toBe(fresh.stats().termCount);
          for (const query of QUERIES) {
            expect(outcomeOf(engine.search(query))).toStrictEqual(outcomeOf(fresh.search(query)));
          }
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });
});
