import { toDocId, type DocId } from '../../../../src/data/inverted-index/public-api.js';
import {
  Bm25Ranker,
  type IBm25Options,
  type IScoredDocument,
  type IScoringIndex,
} from '../../../../src/domain/ranking/public-api.js';

interface InvalidBm25OptionsCase {
  readonly name: string;
  readonly options: IBm25Options;
  readonly expectedMessage: string;
}

export const INVALID_BM25_OPTIONS_CASES: readonly InvalidBm25OptionsCase[] = [
  {
    name: 'negative k1',
    options: { k1: -1 },
    expectedMessage: 'k1 must be a non-negative finite number, got -1',
  },
  {
    name: 'NaN k1',
    options: { k1: Number.NaN },
    expectedMessage: 'k1 must be a non-negative finite number, got NaN',
  },
  {
    name: 'Infinity k1',
    options: { k1: Number.POSITIVE_INFINITY },
    expectedMessage: 'k1 must be a non-negative finite number, got Infinity',
  },
  {
    name: 'b below 0',
    options: { b: -0.5 },
    expectedMessage: 'b must be a finite number between 0 and 1, got -0.5',
  },
  {
    name: 'b above 1',
    options: { b: 2 },
    expectedMessage: 'b must be a finite number between 0 and 1, got 2',
  },
  {
    name: 'NaN b',
    options: { b: Number.NaN },
    expectedMessage: 'b must be a finite number between 0 and 1, got NaN',
  },
  {
    name: 'Infinity b',
    options: { b: Number.POSITIVE_INFINITY },
    expectedMessage: 'b must be a finite number between 0 and 1, got Infinity',
  },
];

const words = (text: string): string[] => {
  const trimmed = text.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
};

export const repeat = (term: string, times: number): string[] => Array<string>(times).fill(term);

export function buildIndex(docs: readonly (string | readonly string[])[]): IScoringIndex {
  const tokenized = docs.map((doc) => (typeof doc === 'string' ? words(doc) : doc));
  const totalLength = tokenized.reduce((sum, doc) => sum + doc.length, 0);

  return {
    documentCount: tokenized.length,
    averageDocumentLength: tokenized.length === 0 ? 0 : totalLength / tokenized.length,
    getDocument: (docId: DocId) => {
      const doc = tokenized[docId];
      return doc === undefined
        ? undefined
        : { docId, source: `doc${docId}.txt`, length: doc.length };
    },
    getDocumentFrequency: (term: string) => tokenized.filter((doc) => doc.includes(term)).length,
    getTermFrequency: (term: string, docId: DocId) =>
      tokenized[docId]?.filter((token) => token === term).length ?? 0,
  };
}

export const allDocs = (count: number): Set<DocId> =>
  new Set(Array.from({ length: count }, (_, i) => toDocId(i)));

export const ids = (results: readonly IScoredDocument[]): DocId[] => results.map((r) => r.docId);

export function scoreOf(results: readonly IScoredDocument[], docId: number): number {
  const target = toDocId(docId);
  const hit = results.find((r) => r.docId === target);
  if (hit === undefined) {
    throw new Error(`document ${docId} is missing from the results`);
  }
  return hit.score;
}

export const run = (
  index: IScoringIndex,
  candidates: ReadonlySet<DocId>,
  terms: readonly string[],
  options?: IBm25Options,
  topK?: number,
): IScoredDocument[] => new Bm25Ranker(index, options).rank(candidates, terms, topK);
