import {
  findFuzzyMatches,
  type IFuzzyDictionary,
  type IFuzzyMatch,
} from '../../domain/fuzzy-search/public-api.js';
import type {
  AnalyzedQueryNode,
  ExecutableQueryNode,
} from '../../domain/query-analyzer/public-api.js';
import type { IFuzzyExpansion } from './types.js';

type ExpansionFrame =
  | { readonly kind: 'visit'; readonly node: AnalyzedQueryNode }
  | { readonly kind: 'apply'; readonly operator: 'not' | 'and' | 'or' };

export interface IFuzzyExpansionIndex extends IFuzzyDictionary {
  getDocumentFrequency(term: string): number;
}

export interface IFuzzyExpansionResult {
  readonly node: ExecutableQueryNode;
  readonly fuzzyExpansions: IFuzzyExpansion[];
}

function popNode(results: ExecutableQueryNode[]): ExecutableQueryNode {
  const value = results.pop();
  if (value === undefined) {
    throw new Error('Internal error: fuzzy expansion stack underflow');
  }
  return value;
}

function buildOrTree(matches: readonly IFuzzyMatch[]): ExecutableQueryNode {
  let tree: ExecutableQueryNode = {
    type: 'term',
    value: matches[0]!.term,
    surface: matches[0]!.term,
  };

  for (let i = 1; i < matches.length; i += 1) {
    const matchTerm = matches[i]!.term;
    tree = {
      type: 'or',
      left: tree,
      right: { type: 'term', value: matchTerm, surface: matchTerm },
    };
  }

  return tree;
}

function resolveFuzzyNode(
  value: string,
  surface: string,
  index: IFuzzyExpansionIndex,
  cache: Map<string, readonly IFuzzyMatch[]>,
  seenSurfaces: Set<string>,
  fuzzyExpansions: IFuzzyExpansion[],
): ExecutableQueryNode {
  if (index.getDocumentFrequency(value) > 0) {
    return { type: 'term', value, surface };
  }

  let matches = cache.get(value);
  if (matches === undefined) {
    matches = findFuzzyMatches(value, index);
    cache.set(value, matches);
  }

  if (matches.length === 0) {
    return { type: 'term', value, surface };
  }

  if (!seenSurfaces.has(surface)) {
    seenSurfaces.add(surface);
    fuzzyExpansions.push({
      term: surface,
      matches: matches.map((match) => match.term),
    });
  }

  return buildOrTree(matches);
}

export function expandFuzzyTerms(
  root: AnalyzedQueryNode,
  index: IFuzzyExpansionIndex,
): IFuzzyExpansionResult {
  const stack: ExpansionFrame[] = [{ kind: 'visit', node: root }];
  const results: ExecutableQueryNode[] = [];
  const cache = new Map<string, readonly IFuzzyMatch[]>();
  const seenSurfaces = new Set<string>();
  const fuzzyExpansions: IFuzzyExpansion[] = [];

  while (stack.length > 0) {
    const frame = stack.pop()!;

    if (frame.kind === 'apply') {
      if (frame.operator === 'not') {
        results.push({ type: 'not', operand: popNode(results) });
      } else {
        const right = popNode(results);
        const left = popNode(results);
        results.push({ type: frame.operator, left, right });
      }
      continue;
    }

    const { node } = frame;
    switch (node.type) {
      case 'term':
        results.push({ type: 'term', value: node.value, surface: node.surface });
        break;
      case 'fuzzy':
        results.push(
          resolveFuzzyNode(node.value, node.surface, index, cache, seenSurfaces, fuzzyExpansions),
        );
        break;
      case 'phrase':
        results.push({ type: 'phrase', terms: node.terms });
        break;
      case 'not':
        stack.push({ kind: 'apply', operator: 'not' });
        stack.push({ kind: 'visit', node: node.operand });
        break;
      case 'and':
      case 'or':
        stack.push({ kind: 'apply', operator: node.type });
        stack.push({ kind: 'visit', node: node.right });
        stack.push({ kind: 'visit', node: node.left });
        break;
    }
  }

  if (results.length !== 1) {
    throw new Error(`Internal error: expected 1 expansion result, got ${results.length}`);
  }

  return { node: popNode(results), fuzzyExpansions };
}
