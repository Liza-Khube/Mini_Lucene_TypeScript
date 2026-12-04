import { describe, expect, test } from 'vitest';

import { isTermDisjunction } from '../../../../src/domain/dynamic-pruning/public-api.js';
import type { ExecutableQueryNode } from '../../../../src/domain/query-analyzer/public-api.js';

const term = (value: string): ExecutableQueryNode => ({ type: 'term', value, surface: value });
const or = (left: ExecutableQueryNode, right: ExecutableQueryNode): ExecutableQueryNode => ({
  type: 'or',
  left,
  right,
});
const and = (left: ExecutableQueryNode, right: ExecutableQueryNode): ExecutableQueryNode => ({
  type: 'and',
  left,
  right,
});
const not = (operand: ExecutableQueryNode): ExecutableQueryNode => ({ type: 'not', operand });
const phrase = (...values: string[]): ExecutableQueryNode => ({
  type: 'phrase',
  terms: values.map((value, offset) => ({ value, offset, surface: value })),
});

function leftLeaningOrChain(length: number, first: ExecutableQueryNode): ExecutableQueryNode {
  let node = first;
  for (let i = 1; i < length; i += 1) {
    node = or(node, term(`t${i}`));
  }
  return node;
}

describe('Domain Dynamic Pruning query shape', () => {
  describe(isTermDisjunction.name, () => {
    test.each([
      { name: 'a single term', node: term('cat'), expected: true },
      { name: 'an OR of two terms', node: or(term('cat'), term('dog')), expected: true },
      { name: 'nested ORs of terms', node: or(or(term('a'), term('b')), or(term('c'), term('d'))), expected: true },
      { name: 'an OR of a term with itself', node: or(term('cat'), term('cat')), expected: true },
      { name: 'an AND of two terms', node: and(term('cat'), term('dog')), expected: false },
      { name: 'a NOT of a term', node: not(term('cat')), expected: false },
      { name: 'a phrase', node: phrase('brown', 'pillow'), expected: false },
      { name: 'a one-word phrase', node: phrase('cat'), expected: false },
      { name: 'an OR with an AND on the left', node: or(and(term('a'), term('b')), term('c')), expected: false },
      { name: 'an OR with an AND on the right', node: or(term('a'), and(term('b'), term('c'))), expected: false },
      { name: 'an OR with a NOT on the right', node: or(term('a'), not(term('b'))), expected: false },
      { name: 'an OR with a phrase deep on the right', node: or(term('a'), or(term('b'), phrase('c', 'd'))), expected: false },
      { name: 'an AND of two ORs', node: and(or(term('a'), term('b')), or(term('c'), term('d'))), expected: false },
    ])('should return $expected for $name', ({ node, expected }) => {
      expect(isTermDisjunction(node)).toBe(expected);
    });

    test('should accept a deep left-leaning OR chain of terms without recursion', () => {
      expect(isTermDisjunction(leftLeaningOrChain(100_000, term('t0')))).toBe(true);
    });

    test('should reject a deep left-leaning OR chain whose first operand is a phrase', () => {
      expect(isTermDisjunction(leftLeaningOrChain(100_000, phrase('a', 'b')))).toBe(false);
    });

    test('should reject a deep OR chain whose last operand is an AND', () => {
      const chain = or(leftLeaningOrChain(1_000, term('t0')), and(term('x'), term('y')));

      expect(isTermDisjunction(chain)).toBe(false);
    });
  });
});
