import type { ExecutableQueryNode } from '../query-analyzer/public-api.js';

export function isTermDisjunction(root: ExecutableQueryNode): boolean {
  const stack: ExecutableQueryNode[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;
    switch (node.type) {
      case 'term':
        break;
      case 'or':
        stack.push(node.right, node.left);
        break;
      default:
        return false;
    }
  }

  return true;
}
