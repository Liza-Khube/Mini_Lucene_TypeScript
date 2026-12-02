import type { AnalyzedQueryNode, IPositiveTerm } from './types.js';

interface ITraversalFrame {
  readonly node: AnalyzedQueryNode;
  readonly negated: boolean;
}

function recordPositiveTerm(
  byIndexedTerm: Map<string, IPositiveTerm>,
  indexedTerm: string,
  surface: string,
): void {
  if (!byIndexedTerm.has(indexedTerm)) {
    byIndexedTerm.set(indexedTerm, { indexedTerm, surface });
  }
}

export function extractPositiveTerms(ast: AnalyzedQueryNode): IPositiveTerm[] {
  const stack: ITraversalFrame[] = [{ node: ast, negated: false }];
  const byIndexedTerm = new Map<string, IPositiveTerm>();

  while (stack.length > 0) {
    const { node, negated } = stack.pop()!;

    switch (node.type) {
      case 'term':
      case 'fuzzy':
        if (!negated) {
          recordPositiveTerm(byIndexedTerm, node.value, node.surface);
        }
        break;
      case 'phrase':
        if (!negated) {
          for (const phraseTerm of node.terms) {
            recordPositiveTerm(byIndexedTerm, phraseTerm.value, phraseTerm.surface);
          }
        }
        break;
      case 'not':
        stack.push({ node: node.operand, negated: !negated });
        break;
      case 'and':
      case 'or':
        stack.push({ node: node.right, negated });
        stack.push({ node: node.left, negated });
        break;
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

  return [...byIndexedTerm.values()];
}
