import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { SearchEngine } from '../../src/application/search-engine/public-api.js';
import { toDocId, type DocId } from '../../src/data/inverted-index/public-api.js';
import { Bm25Ranker, MAX_K1, type IScoringIndex } from '../../src/domain/ranking/public-api.js';
import { FC_ENGINE_PARAMS } from './arbitraries.js';

const finiteNonNegDouble = (max: number): fc.Arbitrary<number> =>
  fc
    .double({ min: 0, max, noNaN: true, noDefaultInfinity: true })
    .map((v) => (Object.is(v, -0) ? 0 : v));

const validK1Arb = fc.oneof(
  fc.constant(0),
  fc.constant(1.2),
  fc.constant(MAX_K1),
  finiteNonNegDouble(10),
  fc.double({ min: 1, max: MAX_K1, noNaN: true, noDefaultInfinity: true }),
);

const validBArb = fc.oneof(
  fc.constant(0),
  fc.constant(0.75),
  fc.constant(1),
  finiteNonNegDouble(1),
);

function buildScoringIndex(docs: readonly (readonly string[])[]): IScoringIndex {
  const totalLength = docs.reduce((sum, doc) => sum + doc.length, 0);
  return {
    documentCount: docs.length,
    averageDocumentLength: docs.length === 0 ? 0 : totalLength / docs.length,
    getDocument: (docId: DocId) => {
      const doc = docs[docId];
      return doc === undefined
        ? undefined
        : { docId, source: `doc-${docId}.txt`, length: doc.length };
    },
    getDocumentFrequency: (term: string) => docs.filter((doc) => doc.includes(term)).length,
    getTermFrequency: (term: string, docId: DocId) =>
      docs[docId]?.filter((t) => t === term).length ?? 0,
  };
}

interface IReferenceQuery {
  readonly text: string;
  readonly positiveTerms: readonly string[];
  readonly matches: (words: readonly string[]) => boolean;
}

const RELATIVE_TOLERANCE = 1e-9;

const has = (words: readonly string[], term: string): boolean => words.includes(term);

const hasPhrase = (words: readonly string[], first: string, second: string): boolean =>
  words.some((word, i) => word === first && words[i + 1] === second);

const REFERENCE_QUERIES: readonly IReferenceQuery[] = [
  { text: 'cat', positiveTerms: ['cat'], matches: (w) => has(w, 'cat') },
  { text: 'cat OR dog', positiveTerms: ['cat', 'dog'], matches: (w) => has(w, 'cat') || has(w, 'dog') },
  { text: 'cat OR cat OR dog', positiveTerms: ['cat', 'dog'], matches: (w) => has(w, 'cat') || has(w, 'dog') },
  {
    text: 'cat OR dog OR bird OR fish OR pad',
    positiveTerms: ['cat', 'dog', 'bird', 'fish', 'pad'],
    matches: (w) => w.length > 0,
  },
  { text: 'cat dog', positiveTerms: ['cat', 'dog'], matches: (w) => has(w, 'cat') && has(w, 'dog') },
  { text: '"cat dog"', positiveTerms: ['cat', 'dog'], matches: (w) => hasPhrase(w, 'cat', 'dog') },
  { text: 'cat AND NOT bird', positiveTerms: ['cat'], matches: (w) => has(w, 'cat') && !has(w, 'bird') },
  { text: 'NOT cat', positiveTerms: [], matches: (w) => !has(w, 'cat') },
  { text: 'NOT NOT cat', positiveTerms: ['cat'], matches: (w) => has(w, 'cat') },
  { text: 'dog OR NOT cat', positiveTerms: ['dog'], matches: (w) => has(w, 'dog') || !has(w, 'cat') },
  {
    text: 'NOT cat OR (cat AND dog)',
    positiveTerms: ['cat', 'dog'],
    matches: (w) => !has(w, 'cat') || (has(w, 'cat') && has(w, 'dog')),
  },
  { text: 'cta~', positiveTerms: ['cat'], matches: (w) => has(w, 'cat') },
];

function referenceScores(
  docs: readonly (readonly string[])[],
  terms: readonly string[],
  k1: number,
  b: number,
): number[] {
  const documentCount = docs.length;
  const averageLength = docs.reduce((sum, words) => sum + words.length, 0) / documentCount;
  return docs.map((words) => {
    let score = 0;
    for (const term of new Set(terms)) {
      const tf = words.filter((word) => word === term).length;
      if (tf > 0) {
        const df = docs.filter((other) => other.includes(term)).length;
        const idf = Math.log(1 + (documentCount - df + 0.5) / (df + 0.5));
        score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * words.length) / averageLength));
      }
    }
    return score;
  });
}

function toleranceFor(expected: number): number {
  return RELATIVE_TOLERANCE * Math.max(1, Math.abs(expected));
}

describe('Property Ranking', () => {
  test('matches a direct BM25 computation over the document texts for every query shape, topK, k1 and b', () => {
    const wordArb = fc.constantFrom('cat', 'dog', 'bird', 'fish', 'pad');
    const denseDocsArb = fc.array(fc.array(wordArb, { maxLength: 12 }), { minLength: 1, maxLength: 15 });
    const sparseDocsArb = fc.array(
      fc.oneof(
        { arbitrary: fc.constant<string[]>([]), weight: 3 },
        { arbitrary: fc.array(wordArb, { minLength: 1, maxLength: 2 }), weight: 1 },
      ),
      { minLength: 1, maxLength: 15 },
    );

    fc.assert(
      fc.property(
        validK1Arb,
        validBArb,
        fc.oneof(denseDocsArb, sparseDocsArb),
        fc.constantFrom(...REFERENCE_QUERIES),
        fc.integer({ min: 0, max: 16 }),
        (k1, b, docs, query, topK) => {
          const sources = docs.map((_, index) => `doc-${String(index).padStart(2, '0')}.txt`);
          const engine = new SearchEngine({ bm25: { k1, b }, clock: () => 0 });
          engine.indexDocuments(
            docs.map((words, index) => ({ source: sources[index]!, rawText: words.join(' ') })),
          );
          const expectedScores = referenceScores(docs, query.positiveTerms, k1, b);
          const matching = sources.filter((_, index) => query.matches(docs[index]!));

          const result = engine.search(query.text, { topK });

          expect(result.status).toBe('ok');
          expect(result.totalHits).toBe(matching.length);
          expect(result.hits).toHaveLength(Math.min(topK, matching.length));

          for (const hit of result.hits) {
            const expected = expectedScores[sources.indexOf(hit.source)]!;
            expect(matching).toContain(hit.source);
            expect(Math.abs(hit.score - expected)).toBeLessThanOrEqual(toleranceFor(expected));
          }

          const returned = new Set(result.hits.map((hit) => hit.source));
          const lowestReturned = result.hits.at(-1)?.score ?? Number.POSITIVE_INFINITY;
          for (const source of matching.filter((candidate) => !returned.has(candidate))) {
            const expected = expectedScores[sources.indexOf(source)]!;
            expect(expected).toBeLessThanOrEqual(lowestReturned + toleranceFor(lowestReturned));
          }
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });

  test('produces finite non-negative scores in descending score / ascending DocId order across all valid k1 and b', () => {
    const docTextArb = fc.oneof(
      fc.constant(''),
      fc
        .array(fc.constantFrom('cat', 'dog', 'bird', 'pad'), { minLength: 1, maxLength: 12 })
        .map((words) => words.join(' ')),
    );
    const queryArb = fc.constantFrom(
      'cat OR dog',
      'cat OR bird',
      'NOT cat',
      'cat OR (dog AND NOT bird)',
    );

    fc.assert(
      fc.property(
        validK1Arb,
        validBArb,
        fc.array(docTextArb, { minLength: 1, maxLength: 15 }),
        queryArb,
        (k1, b, docTexts, query) => {
          const engine = new SearchEngine({ bm25: { k1, b }, clock: () => 0 });
          engine.indexDocuments(
            docTexts.map((rawText, idx) => ({ source: `doc-${idx}.txt`, rawText })),
          );

          const result = engine.search(query, { topK: docTexts.length });
          expect(result.status).toBe('ok');
          expect(result.hits).toHaveLength(Math.min(docTexts.length, result.totalHits));

          for (let i = 0; i < result.hits.length; i += 1) {
            const hit = result.hits[i]!;
            expect(Number.isFinite(hit.score)).toBe(true);
            expect(Number.isNaN(hit.score)).toBe(false);
            expect(hit.score).toBeGreaterThanOrEqual(0);

            if (i > 0) {
              const prev = result.hits[i - 1]!;
              expect(prev.score).toBeGreaterThanOrEqual(hit.score);
              if (prev.score === hit.score) {
                expect(prev.docId).toBeLessThan(hit.docId);
              }
            }
          }
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });

  test('strictly increases BM25 score when tf increases at fixed document length and k1 > 0', () => {
    const positiveK1Arb = fc
      .double({ min: 0.05, max: 5, noNaN: true, noDefaultInfinity: true })
      .map((v) => (Object.is(v, -0) ? 0.05 : v));

    fc.assert(
      fc.property(
        positiveK1Arb,
        validBArb,
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 5 }),
        (k1, b, tf, padExtra, fillerCount) => {
          const docA = [
            ...Array.from({ length: tf }, () => 'cat'),
            ...Array.from({ length: padExtra + 1 }, () => 'pad'),
          ];
          const docB = [
            ...Array.from({ length: tf + 1 }, () => 'cat'),
            ...Array.from({ length: padExtra }, () => 'pad'),
          ];
          const fillers = Array.from({ length: fillerCount }, () => ['pad', 'pad']);
          const index = buildScoringIndex([docA, docB, ...fillers]);
          const ranker = new Bm25Ranker(index, { k1, b });

          const results = ranker.rank(new Set([toDocId(0), toDocId(1)]), ['cat']);
          const scoreA = results.find((r) => r.docId === toDocId(0))!.score;
          const scoreB = results.find((r) => r.docId === toDocId(1))!.score;

          expect(scoreB).toBeGreaterThan(scoreA);
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });

  test('top-K is an exact prefix of full ranking even with many tied scores and shuffled candidates', () => {
    const tiedTemplateArb = fc.constantFrom(
      ['cat', 'pad'],
      ['cat', 'cat', 'pad'],
      ['dog', 'pad'],
      ['cat', 'dog'],
    );

    fc.assert(
      fc.property(
        fc.array(tiedTemplateArb, { minLength: 10, maxLength: 25 }),
        fc.integer({ min: 0, max: 30 }),
        validK1Arb,
        validBArb,
        (docs, k, k1, b) => {
          const index = buildScoringIndex(docs);
          const ranker = new Bm25Ranker(index, { k1, b });
          const allIds = Array.from({ length: docs.length }, (_, i) => toDocId(i));
          const shuffledIds = [...allIds].reverse();

          const full = ranker.rank(new Set(allIds), ['cat', 'dog']);
          const topK = ranker.rank(new Set(shuffledIds), ['cat', 'dog'], k);

          expect(full).toHaveLength(docs.length);
          expect(topK).toHaveLength(Math.min(k, docs.length));
          expect(topK).toStrictEqual(full.slice(0, k));

          const engine = new SearchEngine({ bm25: { k1, b }, clock: () => 0 });
          engine.indexDocuments(
            docs.map((tokens, idx) => ({ source: `doc-${idx}.txt`, rawText: tokens.join(' ') })),
          );
          const engineFull = engine.search('cat OR dog', { topK: docs.length });
          const engineTopK = engine.search('cat OR dog', { topK: k });

          expect(engineFull.totalHits).toBe(docs.length);
          expect(engineFull.hits).toHaveLength(docs.length);
          expect(engineTopK.totalHits).toBe(docs.length);
          expect(engineTopK.hits).toHaveLength(Math.min(k, docs.length));
          expect(engineTopK.hits).toStrictEqual(engineFull.hits.slice(0, k));
        },
      ),
      FC_ENGINE_PARAMS,
    );
  });
});
