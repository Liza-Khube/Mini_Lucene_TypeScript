import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  ParseError,
  parseQuery,
  type QueryNode,
} from '../../src/domain/query-parser/public-api.js';
import { FC_PARAMS, lowercaseTokenArb } from './arbitraries.js';

const tokenSoupArb: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      lowercaseTokenArb,
      fc.constantFrom('AND', 'OR', 'NOT', '(', ')', '"', '~', '()', '""', ' ', '   ', '-'),
    ),
    { minLength: 0, maxLength: 30 },
  )
  .map((parts) => parts.join(' '));

const deepParensArb: fc.Arbitrary<string> = fc
  .tuple(fc.integer({ min: 1, max: 80 }), fc.integer({ min: 0, max: 80 }), lowercaseTokenArb)
  .map(([open, close, word]) => `${'('.repeat(open)}${word}${')'.repeat(close)}`);

const leafQueryNodeArb: fc.Arbitrary<QueryNode> = fc.oneof(
  lowercaseTokenArb.map((value): QueryNode => ({ type: 'term', value })),
  lowercaseTokenArb.map((value): QueryNode => ({ type: 'fuzzy', value })),
  fc
    .array(lowercaseTokenArb, { minLength: 1, maxLength: 4 })
    .map((terms): QueryNode => ({ type: 'phrase', terms })),
);

function buildQueryNodeArb(maxDepth: number): fc.Arbitrary<QueryNode> {
  if (maxDepth <= 0) {
    return leafQueryNodeArb;
  }
  const child = buildQueryNodeArb(maxDepth - 1);
  return fc.oneof(
    { weight: 2, arbitrary: leafQueryNodeArb },
    { weight: 1, arbitrary: child.map((operand): QueryNode => ({ type: 'not', operand })) },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): QueryNode => ({ type: 'and', left, right })),
    },
    {
      weight: 2,
      arbitrary: fc
        .tuple(child, child)
        .map(([left, right]): QueryNode => ({ type: 'or', left, right })),
    },
  );
}

const queryNodeArb: fc.Arbitrary<QueryNode> = buildQueryNodeArb(3);

function renderParenthesized(node: QueryNode): string {
  switch (node.type) {
    case 'term':
      return node.value;
    case 'fuzzy':
      return `${node.value}~`;
    case 'phrase':
      return `"${node.terms.join(' ')}"`;
    case 'not':
      return `(NOT ${renderParenthesized(node.operand)})`;
    case 'and':
      return `(${renderParenthesized(node.left)} AND ${renderParenthesized(node.right)})`;
    case 'or':
      return `(${renderParenthesized(node.left)} OR ${renderParenthesized(node.right)})`;
  }
}

describe('Property QueryParser', () => {
  test('never throws anything other than ParseError on arbitrary Unicode and malformed token soup', () => {
    const anyInputArb = fc.oneof(
      tokenSoupArb,
      deepParensArb,
      fc.string({ unit: 'binary', maxLength: 120 }),
    );

    fc.assert(
      fc.property(anyInputArb, (input) => {
        try {
          const result = parseQuery(input);
          expect(['empty', 'query']).toContain(result.kind);
        } catch (error: unknown) {
          expect(error).toBeInstanceOf(ParseError);
          if (error instanceof ParseError) {
            expect(error.message.trim().length).toBeGreaterThan(0);
          }
        }
      }),
      FC_PARAMS,
    );
  });

  test('round-trips parenthesized ASTs and ignores redundant outer parentheses', () => {
    fc.assert(
      fc.property(queryNodeArb, fc.integer({ min: 1, max: 10 }), (ast, extraParens) => {
        const rendered = renderParenthesized(ast);
        const wrapped = `${'('.repeat(extraParens)}${rendered}${')'.repeat(extraParens)}`;

        expect(parseQuery(rendered)).toStrictEqual({ kind: 'query', ast });
        expect(parseQuery(wrapped)).toStrictEqual({ kind: 'query', ast });
      }),
      FC_PARAMS,
    );
  });

  test('satisfies operator precedence laws (NOT > AND / implicit AND > OR)', () => {
    fc.assert(
      fc.property(lowercaseTokenArb, lowercaseTokenArb, lowercaseTokenArb, (a, b, c) => {
        expect(parseQuery(`${a} OR ${b} AND ${c}`)).toStrictEqual(
          parseQuery(`${a} OR (${b} AND ${c})`),
        );
        expect(parseQuery(`${a} ${b} OR ${c}`)).toStrictEqual(
          parseQuery(`(${a} AND ${b}) OR ${c}`),
        );
        expect(parseQuery(`NOT ${a} ${b}`)).toStrictEqual(parseQuery(`(NOT ${a}) AND ${b}`));
      }),
      FC_PARAMS,
    );
  });
});
