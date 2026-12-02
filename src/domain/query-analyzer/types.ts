export interface IPhraseTerm {
  readonly value: string;
  readonly offset: number;
  readonly surface: string;
}

export interface IPositiveTerm {
  readonly indexedTerm: string;
  readonly surface: string;
}

export type AnalyzedQueryNode =
  | { readonly type: 'term'; readonly value: string; readonly surface: string }
  | { readonly type: 'fuzzy'; readonly value: string; readonly surface: string }
  | { readonly type: 'phrase'; readonly terms: readonly IPhraseTerm[] }
  | { readonly type: 'and'; readonly left: AnalyzedQueryNode; readonly right: AnalyzedQueryNode }
  | { readonly type: 'or'; readonly left: AnalyzedQueryNode; readonly right: AnalyzedQueryNode }
  | { readonly type: 'not'; readonly operand: AnalyzedQueryNode };

export type ExecutableQueryNode =
  | { readonly type: 'term'; readonly value: string; readonly surface: string }
  | { readonly type: 'phrase'; readonly terms: readonly IPhraseTerm[] }
  | { readonly type: 'and'; readonly left: ExecutableQueryNode; readonly right: ExecutableQueryNode }
  | { readonly type: 'or'; readonly left: ExecutableQueryNode; readonly right: ExecutableQueryNode }
  | { readonly type: 'not'; readonly operand: ExecutableQueryNode };

export type AnalyzedQuery =
  | { readonly kind: 'stop-words-only' }
  | { readonly kind: 'query'; readonly node: AnalyzedQueryNode };
