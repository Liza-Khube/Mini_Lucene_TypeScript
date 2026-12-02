export interface IPhraseTerm {
  readonly value: string;
  readonly offset: number;
  readonly surface: string;
}

export interface IPositiveTerm {
  readonly indexedTerm: string;
  readonly surface: string;
}

export type ExecutableQueryNode =
  | { readonly type: 'term'; readonly value: string; readonly surface: string }
  | { readonly type: 'phrase'; readonly terms: readonly IPhraseTerm[] }
  | { readonly type: 'and'; readonly left: ExecutableQueryNode; readonly right: ExecutableQueryNode }
  | { readonly type: 'or'; readonly left: ExecutableQueryNode; readonly right: ExecutableQueryNode }
  | { readonly type: 'not'; readonly operand: ExecutableQueryNode };

export type AnalyzedQuery =
  | { readonly kind: 'stop-words-only' }
  | { readonly kind: 'query'; readonly node: ExecutableQueryNode };
