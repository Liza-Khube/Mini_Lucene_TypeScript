import type { AnalyzedQueryNode, ExecutableQueryNode } from '../query-analyzer/public-api.js';
import { findFuzzyMatches } from './fuzzy-search.js';
import type {
  IFuzzyExpansion,
  IFuzzyExpansionIndex,
  IFuzzyExpansionResult,
  IFuzzyMatch,
} from './types.js';

type ExpansionFrame =
  | { readonly kind: 'visit'; readonly node: AnalyzedQueryNode }
  | { readonly kind: 'apply'; readonly operator: 'not' | 'and' | 'or' };

interface IExpansionContext {
  readonly index: IFuzzyExpansionIndex;
  readonly matchesByTerm: Map<string, readonly IFuzzyMatch[]>;
  readonly reportedSurfaces: Set<string>;
  readonly fuzzyExpansions: IFuzzyExpansion[];
}

function popNode(results: ExecutableQueryNode[]): ExecutableQueryNode {
  const value = results.pop();
  // Stryker disable all: unreachable internal invariant
  if (value === undefined) {
    throw new Error('Internal error: fuzzy expansion stack underflow');
  }
  // Stryker restore all
  return value;
}

function termNode(value: string, surface: string): ExecutableQueryNode {
  return { type: 'term', value, surface };
}

function buildOrTree(matches: readonly IFuzzyMatch[]): ExecutableQueryNode {
  let tree = termNode(matches[0]!.term, matches[0]!.term);

  for (let i = 1; i < matches.length; i += 1) {
    const matchTerm = matches[i]!.term;
    tree = { type: 'or', left: tree, right: termNode(matchTerm, matchTerm) };
  }

  return tree;
}

function findMatches(value: string, context: IExpansionContext): readonly IFuzzyMatch[] {
  let matches = context.matchesByTerm.get(value);
  if (matches === undefined) {
    matches = findFuzzyMatches(value, context.index);
    context.matchesByTerm.set(value, matches);
  }
  return matches;
}

function resolveFuzzyNode(
  value: string,
  surface: string,
  context: IExpansionContext,
): ExecutableQueryNode {
  if (context.index.getDocumentFrequency(value) > 0) {
    return termNode(value, surface);
  }

  const matches = findMatches(value, context);
  if (matches.length === 0) {
    return termNode(value, surface);
  }

  if (!context.reportedSurfaces.has(surface)) {
    context.reportedSurfaces.add(surface);
    context.fuzzyExpansions.push({
      term: surface,
      matches: matches.map((match) => match.term),
    });
  }

  return buildOrTree(matches);
}

function visitExpansionNode(
  node: AnalyzedQueryNode,
  stack: ExpansionFrame[],
  results: ExecutableQueryNode[],
  context: IExpansionContext,
): void {
  switch (node.type) {
    case 'term':
      results.push(termNode(node.value, node.surface));
      return;
    case 'fuzzy':
      results.push(resolveFuzzyNode(node.value, node.surface, context));
      return;
    case 'phrase':
      results.push({ type: 'phrase', terms: node.terms });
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
        `Internal error: unknown query node type "${String((unexpectedNode as { readonly type?: unknown }).type)}"`,
      );
    }
    // Stryker restore all
  }
}

function applyExpansionOperator(
  operator: 'not' | 'and' | 'or',
  results: ExecutableQueryNode[],
): void {
  if (operator === 'not') {
    results.push({ type: 'not', operand: popNode(results) });
    return;
  }

  const right = popNode(results);
  const left = popNode(results);
  results.push({ type: operator, left, right });
}

export function expandFuzzyTerms(
  root: AnalyzedQueryNode,
  index: IFuzzyExpansionIndex,
): IFuzzyExpansionResult {
  const context: IExpansionContext = {
    index,
    matchesByTerm: new Map<string, readonly IFuzzyMatch[]>(),
    reportedSurfaces: new Set<string>(),
    fuzzyExpansions: [],
  };
  const stack: ExpansionFrame[] = [{ kind: 'visit', node: root }];
  const results: ExecutableQueryNode[] = [];

  while (stack.length > 0) {
    const frame = stack.pop()!;

    switch (frame.kind) {
      case 'visit':
        visitExpansionNode(frame.node, stack, results, context);
        break;
      case 'apply':
        applyExpansionOperator(frame.operator, results);
        break;
      // Stryker disable all: unreachable internal invariant
      default: {
        const unexpectedFrame: never = frame;
        throw new Error(
          `Internal error: unknown expansion frame "${String((unexpectedFrame as { readonly kind?: unknown }).kind)}"`,
        );
      }
      // Stryker restore all
    }
  }

  // Stryker disable all: unreachable internal invariant
  if (results.length !== 1) {
    throw new Error(`Internal error: expected 1 expansion result, got ${results.length}`);
  }
  // Stryker restore all

  return { node: popNode(results), fuzzyExpansions: context.fuzzyExpansions };
}
