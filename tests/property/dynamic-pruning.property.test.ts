import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  SearchEngine,
  type IDocumentInput,
  type ISearchEngineOptions,
  type SearchResult,
} from '../../src/application/search-engine/public-api.js';
import { InvertedIndex, toDocId, type DocId } from '../../src/data/inverted-index/public-api.js';
import {
  COMPETITIVE_SLACK,
  ImpactIndex,
  PrunedSearcher,
  maxImpactScore,
} from '../../src/domain/dynamic-pruning/public-api.js';
import type { ExecutableQueryNode } from '../../src/domain/query-analyzer/public-api.js';
import { QueryExecutor } from '../../src/domain/query-executor/public-api.js';
import { Bm25Ranker, MAX_K1, TermScorer } from '../../src/domain/ranking/public-api.js';
import {
  FC_ENGINE_PARAMS,
  FC_PARAMS,
  STEM_FAMILY_WORDS,
  STOP_WORDS_SAMPLE,
} from './arbitraries.js';

const VOCABULARY = ['a', 'b', 'c', 'd', 'pad'] as const;
const QUERY_TERMS = ['a', 'b', 'c', 'd', 'e', 'missing'] as const;
const STRATEGIES = ['block-max-wand', 'max-score'] as const;

const finiteDouble = (min: number, max: number): fc.Arbitrary<number> =>
  fc
    .double({ min, max, noNaN: true, noDefaultInfinity: true })
    .map((v) => (Object.is(v, -0) ? 0 : v));

const k1Arb = fc.oneof(
  fc.constant(0),
  fc.constant(1.2),
  fc.constant(MAX_K1),
  finiteDouble(0, 5),
  finiteDouble(1, MAX_K1),
);
const bArb = fc.oneof(fc.constant(0), fc.constant(0.75), fc.constant(1), finiteDouble(0, 1));
const blockSizeArb = fc.constantFrom(1, 2, 3, 128);

const docArb: fc.Arbitrary<readonly string[]> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom<readonly string[]>(
      ['a', 'pad'],
      ['a', 'a'],
      ['b', 'pad'],
      ['a', 'b'],
      ['c', 'pad', 'pad'],
      ['pad', 'pad'],
      ['d', 'a', 'pad'],
    ),
  },
  {
    weight: 2,
    arbitrary: fc.array(fc.constantFrom(...VOCABULARY), { minLength: 1, maxLength: 6 }),
  },
);

const collectionArb = (maxLength: number): fc.Arbitrary<readonly (readonly string[])[]> =>
  fc.array(docArb, { minLength: 0, maxLength });

const queryTermsArb = fc.array(fc.constantFrom(...QUERY_TERMS), { minLength: 0, maxLength: 7 });

function buildIndex(docs: readonly (readonly string[])[]): InvertedIndex {
  const index = new InvertedIndex();
  docs.forEach((terms, docNumber) => {
    index.addDocument(
      `doc-${docNumber}.txt`,
      terms.map((term, offset) => ({ term, position: offset + 1 })),
    );
  });
  return index;
}

function matchingDocIds(index: InvertedIndex, terms: readonly string[]): Set<DocId> {
  const docIds = new Set<number>();
  for (const term of terms) {
    for (const posting of index.getPostings(term)) {
      docIds.add(posting.docId);
    }
  }
  return new Set([...docIds].sort((a, b) => a - b).map((docId) => toDocId(docId)));
}

function orTree(terms: readonly string[]): ExecutableQueryNode {
  let node: ExecutableQueryNode = { type: 'term', value: terms[0]!, surface: terms[0]! };
  for (let i = 1; i < terms.length; i += 1) {
    node = { type: 'or', left: node, right: { type: 'term', value: terms[i]!, surface: terms[i]! } };
  }
  return node;
}

describe('Property Dynamic Pruning', () => {
  test('returns exactly the exhaustive top K with both algorithms for any collection, terms, k1, b, topK and block size', () => {
    let runsWithSkips = 0;

    fc.assert(
      fc.property(
        collectionArb(80),
        queryTermsArb,
        k1Arb,
        bArb,
        fc.integer({ min: 0, max: 15 }),
        blockSizeArb,
        (docs, terms, k1, b, topK, blockSize) => {
          const index = buildIndex(docs);
          const candidates = matchingDocIds(index, terms);
          const expected = new Bm25Ranker(index, { k1, b }).rank(candidates, terms, topK);

          for (const strategy of STRATEGIES) {
            const result = new PrunedSearcher(index, { k1, b, strategy, blockSize }).search(terms, topK);

            expect(result.documents).toStrictEqual(expected);
            expect(result.totalHits).toBe(candidates.size);
            expect(result.scoredDocuments).toBeLessThanOrEqual(result.totalHits);
            if (result.scoredDocuments < result.totalHits) {
              runsWithSkips += 1;
            }
          }
        },
      ),
      FC_PARAMS,
    );

    expect(runsWithSkips).toBeGreaterThan(0);
  });

  test('bounds every posting contribution by its block bound and every block bound by the term bound', () => {
    fc.assert(
      fc.property(collectionArb(40), k1Arb, bArb, blockSizeArb, (docs, k1, b, blockSize) => {
        const index = buildIndex(docs);
        const impactIndex = new ImpactIndex(index, blockSize);

        for (const term of VOCABULARY) {
          const impacts = impactIndex.getTermImpacts(term);
          const scorer = new TermScorer(index, [term], k1, b);
          const scoreOf = (termFrequency: number, documentLength: number): number =>
            scorer.termScore(0, termFrequency, scorer.lengthNorm(documentLength));
          const termBound = maxImpactScore(impacts.impacts, scoreOf);
          const postings = index.getPostings(term).toArray();
          let bruteForceMax = 0;

          expect(impacts.docIds).toStrictEqual(postings.map((posting) => posting.docId));
          impacts.blocks.forEach((block, blockIndex) => {
            const blockBound = maxImpactScore(block.impacts, scoreOf);
            const blockPostings = postings.slice(blockIndex * blockSize, (blockIndex + 1) * blockSize);

            expect(block.lastDocId).toBe(blockPostings[blockPostings.length - 1]!.docId);
            expect(blockBound).toBeLessThanOrEqual(termBound * (1 + COMPETITIVE_SLACK));
            for (const { docId, positions } of blockPostings) {
              const contribution = scoreOf(positions.length, index.getDocument(docId)!.length);
              bruteForceMax = Math.max(bruteForceMax, contribution);

              expect(contribution).toBeLessThanOrEqual(blockBound * (1 + COMPETITIVE_SLACK));
            }
          });
          expect(Math.abs(termBound - bruteForceMax)).toBeLessThanOrEqual(1e-9 * bruteForceMax);
        }
      }),
      FC_PARAMS,
    );
  });

  test('counts the same number of matches as the query executor for term disjunctions', () => {
    fc.assert(
      fc.property(
        collectionArb(140),
        fc.array(fc.constantFrom(...QUERY_TERMS), { minLength: 1, maxLength: 7 }),
        fc.integer({ min: 0, max: 5 }),
        (docs, terms, topK) => {
          const index = buildIndex(docs);
          const expected = new QueryExecutor(index).execute(orTree(terms)).size;

          expect(new PrunedSearcher(index).search(terms, topK).totalHits).toBe(expected);
        },
      ),
      FC_PARAMS,
    );
  });
});

type EngineStep =
  | { readonly kind: 'add'; readonly texts: readonly string[] }
  | { readonly kind: 'delete'; readonly pick: number }
  | { readonly kind: 'merge' };

const ENGINE_WORDS = [...STEM_FAMILY_WORDS, ...STOP_WORDS_SAMPLE];

const ENGINE_QUERIES = [
  'cat',
  'cat OR dogs',
  'red OR green OR blue OR real',
  'connect OR red OR green OR blue OR real OR run',
  'catt~',
  'runing~ OR 99',
  'cat dogs',
  'cat AND NOT red',
] as const;

const textArb: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...ENGINE_WORDS), { maxLength: 8 })
  .map((words) => words.join(' '));

const engineStepArb: fc.Arbitrary<EngineStep> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc
      .array(textArb, { minLength: 1, maxLength: 4 })
      .map((texts): EngineStep => ({ kind: 'add', texts })),
  },
  { weight: 2, arbitrary: fc.nat().map((pick): EngineStep => ({ kind: 'delete', pick })) },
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

describe('Property: SearchEngine with dynamic pruning against exhaustive ranking', () => {
  test('gives the same results with and without pruning after random add, delete and merge', () => {
    fc.assert(
      fc.property(
        fc.array(textArb, { minLength: 1, maxLength: 12 }),
        fc.array(engineStepArb, { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 0, max: 6 }),
        (initialTexts, steps, topK) => {
          let nextId = 0;
          const nextDocs = (texts: readonly string[]): IDocumentInput[] =>
            texts.map((rawText) => {
              nextId += 1;
              return { source: `doc-${String(nextId).padStart(4, '0')}.txt`, rawText };
            });
          const optionsList: readonly ISearchEngineOptions[] = [
            { pruning: { strategy: 'exhaustive' } },
            { pruning: { strategy: 'auto', blockSize: 2 } },
            { pruning: { strategy: 'block-max-wand', blockSize: 1 } },
            { pruning: { strategy: 'max-score' } },
          ];
          const engines = optionsList.map(
            (options) => new SearchEngine({ ...options, mergePolicy: { mergeFactor: 2 } }),
          );
          let live = nextDocs(initialTexts);
          for (const engine of engines) {
            engine.indexDocuments(live);
          }

          for (const step of steps) {
            switch (step.kind) {
              case 'add': {
                const docs = nextDocs(step.texts);
                engines.forEach((engine) => engine.addDocuments(docs));
                live = [...live, ...docs];
                break;
              }
              case 'delete': {
                if (live.length > 0) {
                  const source = live[step.pick % live.length]!.source;
                  engines.forEach((engine) => engine.delete(source));
                  live = live.filter((doc) => doc.source !== source);
                }
                break;
              }
              case 'merge':
                engines.forEach((engine) => engine.merge());
                break;
            }
          }

          const [exhaustive, ...pruned] = engines;
          for (const query of ENGINE_QUERIES) {
            const expected = exhaustive!.search(query, { topK });
            for (const engine of pruned) {
              const result = engine.search(query, { topK });

              expect(outcomeOf(result)).toStrictEqual(outcomeOf(expected));
              if (result.status === 'ok') {
                expect(result.scoredDocuments).toBeLessThanOrEqual(result.totalHits);
              }
            }
          }
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });
});
