import type { ExecutableQueryNode } from '../query-analyzer/public-api.js';

export interface IFuzzyDictionary {
  terms(): Iterable<string>;
}

export interface IFuzzyMatch {
  readonly term: string;
  readonly distance: number;
}

export interface IFuzzyExpansionIndex extends IFuzzyDictionary {
  getDocumentFrequency(term: string): number;
}

export interface IFuzzyExpansion {
  readonly term: string;
  readonly matches: readonly string[];
}

export interface IFuzzyExpansionResult {
  readonly node: ExecutableQueryNode;
  readonly fuzzyExpansions: readonly IFuzzyExpansion[];
}
