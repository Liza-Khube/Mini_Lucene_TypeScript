import { isStopWord } from '../text-analyzer/public-api.js';
import type { AnalyzedQueryNode } from './types.js';

export function assertValidExecutableQuery(root: AnalyzedQueryNode): void {
  const stack: AnalyzedQueryNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;

    switch (node.type) {
      case 'term':
      case 'fuzzy':
        if (node.value === '') {
          throw new Error('Invalid executable query: term value must be non-empty');
        }
        if (isStopWord(node.surface)) {
          throw new Error(`Invalid executable query: stop word "${node.surface}" left in term`);
        }
        break;
      case 'phrase': {
        if (node.terms.length === 0) {
          throw new Error('Invalid executable query: phrase must contain at least one term');
        }
        let prevOffset = -1;
        for (const phraseTerm of node.terms) {
          if (phraseTerm.value === '') {
            throw new Error('Invalid executable query: phrase term value must be non-empty');
          }
          if (isStopWord(phraseTerm.surface)) {
            throw new Error(
              `Invalid executable query: stop word "${phraseTerm.surface}" left in phrase`,
            );
          }
          if (
            !Number.isInteger(phraseTerm.offset) ||
            phraseTerm.offset < 0 ||
            phraseTerm.offset <= prevOffset
          ) {
            throw new Error(
              `Invalid executable query: non-increasing or negative phrase offset ${phraseTerm.offset}`,
            );
          }
          prevOffset = phraseTerm.offset;
        }
        break;
      }
      case 'not':
        stack.push(node.operand);
        break;
      case 'and':
      case 'or':
        stack.push(node.right);
        stack.push(node.left);
        break;
      // Stryker disable all: unreachable internal invariant
      default: {
        const unexpectedNode: never = node;
        throw new Error(
          `Invalid executable query: unknown node type "${String((unexpectedNode as { readonly type?: unknown }).type)}"`,
        );
      }
      // Stryker restore all
    }
  }
}
