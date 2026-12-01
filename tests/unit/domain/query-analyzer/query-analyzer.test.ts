import { describe, expect, test } from 'vitest';

import {
  analyzeQuery,
  type AnalyzedQuery,
} from '../../../../src/domain/query-analyzer/public-api.js';
import { parseQuery } from '../../../../src/domain/query-parser/public-api.js';

function analyze(query: string): AnalyzedQuery {
  const parsed = parseQuery(query);
  if (parsed.kind === 'empty') {
    throw new Error(`Expected non-empty query for ${JSON.stringify(query)}`);
  }
  return analyzeQuery(parsed.ast);
}

describe('Domain QueryAnalyzer', () => {
  describe(analyzeQuery.name, () => {
    describe('terms', () => {
      test.each([
        { raw: 'pillows', expected: 'pillow' },
        { raw: 'people', expected: 'peopl' },
        { raw: 'running', expected: 'run' },
        { raw: 'cats', expected: 'cat' },
      ])('should normalize and stem "$raw" to "$expected"', ({ raw, expected }) => {
        expect(analyzeQuery({ type: 'term', value: raw })).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: expected,
            surface: raw,
          },
        });
      });

      test.each(['the', 'and', 'or', 'not', 'of', 'in'])(
        'should drop stop-word term %j by returning stop-words-only',
        (raw) => {
          expect(analyzeQuery({ type: 'term', value: raw })).toStrictEqual({
            kind: 'stop-words-only',
          });
        },
      );
    });

    describe('phrases', () => {
      test('should stem terms and assign zero-based offsets when no stop words are present', () => {
        expect(analyze('"brown pillows"')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'phrase',
            terms: [
              { value: 'brown', offset: 0, surface: 'brown' },
              { value: 'pillow', offset: 1, surface: 'pillows' },
            ],
          },
        });
      });

      test('should omit leading, middle, and trailing stop words while preserving offsets', () => {
        expect(analyze('"the brown of pillows in"')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'phrase',
            terms: [
              { value: 'brown', offset: 1, surface: 'brown' },
              { value: 'pillow', offset: 3, surface: 'pillows' },
            ],
          },
        });
      });

      test('should return stop-words-only for a phrase containing only stop words', () => {
        expect(analyze('"the and of"')).toStrictEqual({ kind: 'stop-words-only' });
      });
    });

    describe('boolean pruning', () => {
      test('should drop stop-word operands from implicit and explicit AND', () => {
        expect(analyze('people and soup')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'and',
            left: { type: 'term', value: 'peopl', surface: 'people' },
            right: { type: 'term', value: 'soup', surface: 'soup' },
          },
        });
        expect(analyze('the AND cats')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: 'cat',
            surface: 'cats',
          },
        });
        expect(analyze('cats AND of')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: 'cat',
            surface: 'cats',
          },
        });
      });

      test('should drop stop-word operands from OR', () => {
        expect(analyze('the OR dogs')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: 'dog',
            surface: 'dogs',
          },
        });
        expect(analyze('dogs OR in')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: 'dog',
            surface: 'dogs',
          },
        });
      });

      test('should return stop-words-only when all operands in AND or OR are stop words', () => {
        expect(analyze('the AND of')).toStrictEqual({ kind: 'stop-words-only' });
        expect(analyze('the OR of')).toStrictEqual({ kind: 'stop-words-only' });
      });

      test('should return stop-words-only for NOT when its operand vanishes, and preserve NOT otherwise', () => {
        expect(analyze('NOT the')).toStrictEqual({ kind: 'stop-words-only' });
        expect(analyze('NOT "the and of"')).toStrictEqual({ kind: 'stop-words-only' });
        expect(analyze('NOT cats')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'not',
            operand: { type: 'term', value: 'cat', surface: 'cats' },
          },
        });
      });

      test('should collapse nested expressions where entire subtrees are stop words', () => {
        expect(analyze('(the AND of) OR (cats AND NOT in)')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'term',
            value: 'cat',
            surface: 'cats',
          },
        });
      });
    });
  });
});
