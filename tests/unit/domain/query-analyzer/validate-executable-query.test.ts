import { describe, expect, test } from 'vitest';
import {
  assertValidExecutableQuery,
  type ExecutableQueryNode,
} from '../../../../src/domain/query-analyzer/public-api.js';

describe('Domain QueryAnalyzer assertValidExecutableQuery', () => {
  test('should accept a valid executable query tree', () => {
    const valid: ExecutableQueryNode = {
      type: 'and',
      left: { type: 'term', value: 'cat', surface: 'cats' },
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
    };

    expect(() => assertValidExecutableQuery(valid)).not.toThrow();
  });

  test('should throw when a term has a stop-word surface', () => {
    const withStopWord: ExecutableQueryNode = {
      type: 'term',
      value: 'the',
      surface: 'the',
    };

    expect(() => assertValidExecutableQuery(withStopWord)).toThrow(
      'Invalid executable query: stop word "the" left in term',
    );
  });

  test('should throw when a term has an empty value', () => {
    const emptyTerm: ExecutableQueryNode = {
      type: 'term',
      value: '',
      surface: 'x',
    };

    expect(() => assertValidExecutableQuery(emptyTerm)).toThrow(
      'Invalid executable query: term value must be non-empty',
    );
  });

  test('should throw when a phrase is empty', () => {
    const emptyPhrase: ExecutableQueryNode = {
      type: 'phrase',
      terms: [],
    };

    expect(() => assertValidExecutableQuery(emptyPhrase)).toThrow(
      'Invalid executable query: phrase must contain at least one term',
    );
  });

  test('should throw when phrase offsets are decreasing', () => {
    const badOffsets: ExecutableQueryNode = {
      type: 'phrase',
      terms: [
        { value: 'brown', offset: 2, surface: 'brown' },
        { value: 'pillow', offset: 1, surface: 'pillow' },
      ],
    };

    expect(() => assertValidExecutableQuery(badOffsets)).toThrow(
      'Invalid executable query: non-increasing or negative phrase offset 1',
    );
  });
});
