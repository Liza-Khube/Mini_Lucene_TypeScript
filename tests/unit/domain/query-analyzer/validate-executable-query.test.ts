import { describe, expect, test } from 'vitest';
import {
  assertValidExecutableQuery,
  type AnalyzedQueryNode,
} from '../../../../src/domain/query-analyzer/public-api.js';

const validTerm = (value = 'cat', surface = 'cats'): AnalyzedQueryNode => ({
  type: 'term',
  value,
  surface,
});

describe('Domain QueryAnalyzer assertValidExecutableQuery', () => {
  test('should accept a valid executable query tree', () => {
    const valid: AnalyzedQueryNode = {
      type: 'and',
      left: validTerm(),
      right: {
        type: 'or',
        left: { type: 'fuzzy', value: 'catt', surface: 'catt' },
        right: {
          type: 'not',
          operand: {
            type: 'phrase',
            terms: [
              { value: 'brown', offset: 1, surface: 'brown' },
              { value: 'pillow', offset: 3, surface: 'pillows' },
            ],
          },
        },
      },
    };

    expect(() => assertValidExecutableQuery(valid)).not.toThrow();
  });

  test.each<{ name: string; node: AnalyzedQueryNode; expectedMessage: string }>([
    {
      name: 'term with stop-word surface',
      node: { type: 'term', value: 'the', surface: 'the' },
      expectedMessage: 'Invalid executable query: stop word "the" left in term',
    },
    {
      name: 'term with empty value',
      node: { type: 'term', value: '', surface: 'x' },
      expectedMessage: 'Invalid executable query: term value must be non-empty',
    },
    {
      name: 'fuzzy term with stop-word surface',
      node: { type: 'fuzzy', value: 'the', surface: 'the' },
      expectedMessage: 'Invalid executable query: stop word "the" left in term',
    },
    {
      name: 'fuzzy term with empty value',
      node: { type: 'fuzzy', value: '', surface: 'x' },
      expectedMessage: 'Invalid executable query: term value must be non-empty',
    },
    {
      name: 'empty phrase',
      node: { type: 'phrase', terms: [] },
      expectedMessage: 'Invalid executable query: phrase must contain at least one term',
    },
    {
      name: 'phrase term with empty value',
      node: {
        type: 'phrase',
        terms: [{ value: '', offset: 0, surface: 'x' }],
      },
      expectedMessage: 'Invalid executable query: phrase term value must be non-empty',
    },
    {
      name: 'phrase term with stop-word surface',
      node: {
        type: 'phrase',
        terms: [{ value: 'the', offset: 0, surface: 'the' }],
      },
      expectedMessage: 'Invalid executable query: stop word "the" left in phrase',
    },
    {
      name: 'negative phrase offset',
      node: {
        type: 'phrase',
        terms: [{ value: 'brown', offset: -1, surface: 'brown' }],
      },
      expectedMessage: 'Invalid executable query: non-increasing or negative phrase offset -1',
    },
    {
      name: 'non-integer phrase offset',
      node: {
        type: 'phrase',
        terms: [{ value: 'brown', offset: 1.5, surface: 'brown' }],
      },
      expectedMessage: 'Invalid executable query: non-increasing or negative phrase offset 1.5',
    },
    {
      name: 'equal phrase offsets',
      node: {
        type: 'phrase',
        terms: [
          { value: 'brown', offset: 1, surface: 'brown' },
          { value: 'pillow', offset: 1, surface: 'pillow' },
        ],
      },
      expectedMessage: 'Invalid executable query: non-increasing or negative phrase offset 1',
    },
    {
      name: 'decreasing phrase offsets',
      node: {
        type: 'phrase',
        terms: [
          { value: 'brown', offset: 2, surface: 'brown' },
          { value: 'pillow', offset: 1, surface: 'pillow' },
        ],
      },
      expectedMessage: 'Invalid executable query: non-increasing or negative phrase offset 1',
    },
    {
      name: 'invalid node nested under NOT',
      node: {
        type: 'not',
        operand: { type: 'term', value: '', surface: 'x' },
      },
      expectedMessage: 'Invalid executable query: term value must be non-empty',
    },
    {
      name: 'invalid node nested under AND right side',
      node: {
        type: 'and',
        left: validTerm(),
        right: { type: 'term', value: 'and', surface: 'and' },
      },
      expectedMessage: 'Invalid executable query: stop word "and" left in term',
    },
    {
      name: 'invalid node nested under OR left side',
      node: {
        type: 'or',
        left: { type: 'phrase', terms: [] },
        right: validTerm(),
      },
      expectedMessage: 'Invalid executable query: phrase must contain at least one term',
    },
  ])('should throw for $name', ({ node, expectedMessage }) => {
    expect(() => assertValidExecutableQuery(node)).toThrow(expectedMessage);
  });
});
