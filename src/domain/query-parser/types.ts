export type QueryNode =
  | { readonly type: 'term'; readonly value: string }
  | { readonly type: 'fuzzy'; readonly value: string }
  | { readonly type: 'phrase'; readonly terms: readonly string[] }
  | { readonly type: 'and'; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly type: 'or'; readonly left: QueryNode; readonly right: QueryNode }
  | { readonly type: 'not'; readonly operand: QueryNode };

export type ParsedQuery =
  | { readonly kind: 'empty' }
  | { readonly kind: 'query'; readonly ast: QueryNode };
