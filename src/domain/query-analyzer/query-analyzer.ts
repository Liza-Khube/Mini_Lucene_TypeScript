import { invariantChecksEnabled } from '../../shared/invariants.js';
import type { QueryNode } from '../query-parser/public-api.js';
import { isStopWord, stem } from '../text-analyzer/public-api.js';
import type { AnalyzedQuery, AnalyzedQueryNode, IPhraseTerm } from './types.js';
import { assertValidExecutableQuery } from './validate-executable-query.js';

const VANISHED: unique symbol = Symbol('vanished');
type AnalysisResult = AnalyzedQueryNode | typeof VANISHED;

type AnalysisFrame =
  | { readonly kind: 'visit'; readonly node: QueryNode }
  | { readonly kind: 'apply'; readonly operator: 'not' | 'and' | 'or' };

function popResult(results: AnalysisResult[]): AnalysisResult {
  const value = results.pop();
  // Stryker disable all: unreachable internal invariant
  if (value === undefined) {
    throw new Error('Internal error: analyzer result stack underflow');
  }
  // Stryker restore all
  return value;
}

function analyzeTerm(type: 'term' | 'fuzzy', rawTerm: string): AnalysisResult {
  if (isStopWord(rawTerm)) {
    return VANISHED;
  }
  return { type, value: stem(rawTerm), surface: rawTerm };
}

function analyzePhrase(rawTerms: readonly string[]): AnalysisResult {
  const terms: IPhraseTerm[] = [];

  for (let offset = 0; offset < rawTerms.length; offset += 1) {
    const rawTerm = rawTerms[offset]!;
    if (!isStopWord(rawTerm)) {
      terms.push({ value: stem(rawTerm), offset, surface: rawTerm });
    }
  }

  return terms.length === 0 ? VANISHED : { type: 'phrase', terms };
}

function combineBinary(
  operator: 'and' | 'or',
  left: AnalysisResult,
  right: AnalysisResult,
): AnalysisResult {
  if (left === VANISHED) return right;
  if (right === VANISHED) return left;
  return { type: operator, left, right };
}

function visitAnalyzeNode(
  node: QueryNode,
  stack: AnalysisFrame[],
  results: AnalysisResult[],
): void {
  switch (node.type) {
    case 'term':
    case 'fuzzy':
      results.push(analyzeTerm(node.type, node.value));
      return;
    case 'phrase':
      results.push(analyzePhrase(node.terms));
      return;
    case 'not':
      stack.push({ kind: 'apply', operator: 'not' });
      stack.push({ kind: 'visit', node: node.operand });
      return;
    case 'and':
    case 'or':
      stack.push({ kind: 'apply', operator: node.type });
      stack.push({ kind: 'visit', node: node.right });
      stack.push({ kind: 'visit', node: node.left });
      return;
    // Stryker disable all: unreachable internal invariant
    default: {
      const unexpectedNode: never = node;
      throw new Error(
        `Unknown query node type: "${String((unexpectedNode as { readonly type?: unknown }).type)}"`,
      );
    }
    // Stryker restore all
  }
}

export function analyzeQuery(ast: QueryNode): AnalyzedQuery {
  const stack: AnalysisFrame[] = [{ kind: 'visit', node: ast }];
  const results: AnalysisResult[] = [];

  while (stack.length > 0) {
    const frame = stack.pop()!;

    switch (frame.kind) {
      case 'visit':
        visitAnalyzeNode(frame.node, stack, results);
        break;
      case 'apply':
        if (frame.operator === 'not') {
          const operand = popResult(results);
          results.push(operand === VANISHED ? VANISHED : { type: 'not', operand });
        } else {
          const right = popResult(results);
          const left = popResult(results);
          results.push(combineBinary(frame.operator, left, right));
        }
        break;
      // Stryker disable all: unreachable internal invariant
      default: {
        const unexpectedFrame: never = frame;
        throw new Error(`Internal error: unknown analysis frame "${String(unexpectedFrame)}"`);
      }
      // Stryker restore all
    }
  }

  // Stryker disable all: unreachable internal invariant
  if (results.length !== 1) {
    throw new Error(`Internal error: expected 1 analyzer result, got ${results.length}`);
  }
  // Stryker restore all

  const root = popResult(results);
  if (root === VANISHED) {
    return { kind: 'stop-words-only' };
  }

  // Stryker disable all: test-only invariant check hook
  if (invariantChecksEnabled()) {
    assertValidExecutableQuery(root);
  }
  // Stryker restore all

  return { kind: 'query', node: root };
}
