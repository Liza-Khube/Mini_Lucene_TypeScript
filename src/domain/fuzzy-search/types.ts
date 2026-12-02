export interface IFuzzyDictionary {
  terms(): Iterable<string>;
}

export interface IFuzzyMatch {
  readonly term: string;
  readonly distance: number;
}
