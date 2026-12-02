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

    describe('fuzzy terms', () => {
      test.each([
        { raw: 'pillows', expected: 'pillow' },
        { raw: 'humann', expected: 'humann' },
        { raw: 'cats', expected: 'cat' },
      ])('should normalize and stem fuzzy term "$raw" to "$expected"', ({ raw, expected }) => {
        expect(analyzeQuery({ type: 'fuzzy', value: raw })).toStrictEqual({
          kind: 'query',
          node: {
            type: 'fuzzy',
            value: expected,
            surface: raw,
          },
        });
      });

      test('should drop stop-word fuzzy term and prune it from boolean expressions', () => {
        expect(analyze('the~')).toStrictEqual({ kind: 'stop-words-only' });
        expect(analyze('the~ AND cats')).toStrictEqual({
          kind: 'query',
          node: { type: 'term', value: 'cat', surface: 'cats' },
        });
      });

      test('should preserve fuzzy nodes inside complex boolean queries', () => {
        expect(analyze('(people OR humann~) AND NOT "brown pillow"')).toStrictEqual({
          kind: 'query',
          node: {
            type: 'and',
            left: {
              type: 'or',
              left: { type: 'term', value: 'peopl', surface: 'people' },
              right: { type: 'fuzzy', value: 'humann', surface: 'humann' },
            },
            right: {
              type: 'not',
              operand: {
                type: 'phrase',
                terms: [
                  { value: 'brown', offset: 0, surface: 'brown' },
                  { value: 'pillow', offset: 1, surface: 'pillow' },
                ],
              },
            },
          },
        });
      });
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
      test.each([
        {
          query: 'people and soup',
          expected: {
            kind: 'query' as const,
            node: {
              type: 'and' as const,
              left: { type: 'term' as const, value: 'peopl', surface: 'people' },
              right: { type: 'term' as const, value: 'soup', surface: 'soup' },
            },
          },
        },
        {
          query: 'the AND cats',
          expected: {
            kind: 'query' as const,
            node: { type: 'term' as const, value: 'cat', surface: 'cats' },
          },
        },
        {
          query: 'cats AND of',
          expected: {
            kind: 'query' as const,
            node: { type: 'term' as const, value: 'cat', surface: 'cats' },
          },
        },
        {
          query: 'the OR dogs',
          expected: {
            kind: 'query' as const,
            node: { type: 'term' as const, value: 'dog', surface: 'dogs' },
          },
        },
        {
          query: 'dogs OR in',
          expected: {
            kind: 'query' as const,
            node: { type: 'term' as const, value: 'dog', surface: 'dogs' },
          },
        },
        {
          query: 'NOT cats',
          expected: {
            kind: 'query' as const,
            node: {
              type: 'not' as const,
              operand: { type: 'term' as const, value: 'cat', surface: 'cats' },
            },
          },
        },
        {
          query: '(the AND of) OR (cats AND NOT in)',
          expected: {
            kind: 'query' as const,
            node: { type: 'term' as const, value: 'cat', surface: 'cats' },
          },
        },
      ])('should prune stop-word operands in "$query"', ({ query, expected }) => {
        expect(analyze(query)).toStrictEqual(expected);
      });

      test.each(['the AND of', 'the OR of', 'NOT the', 'NOT "the and of"'])(
        'should return stop-words-only when all operands vanish in %j',
        (query) => {
          expect(analyze(query)).toStrictEqual({ kind: 'stop-words-only' });
        },
      );
    });
  });
});
