import type { DocId } from '../../data/inverted-index/public-api.js';
import type { IMergePolicyOptions } from '../../data/segmented-index/public-api.js';
import type { IPruningOptions } from '../../domain/dynamic-pruning/public-api.js';
import type { IBm25Options } from '../../domain/ranking/public-api.js';

export interface IDocumentInput {
  readonly source: string;
  readonly rawText: string;
}

export interface ISkippedFile {
  readonly path: string;
  readonly reason: string;
}

export interface IIndexCounts {
  readonly documentCount: number;
  readonly termCount: number;
}

export interface IIndexStats extends IIndexCounts {
  readonly indexSizeBytes: number;
  readonly segmentCount: number;
  readonly deletedCount: number;
}

export interface IIndexSummary extends IIndexCounts {
  readonly durationMs: number;
}

export interface IIndexResult extends IIndexSummary {
  readonly skippedFiles: readonly ISkippedFile[];
}

export interface IAddSummary extends IIndexSummary {
  readonly addedCount: number;
}

export interface IAddResult extends IAddSummary {
  readonly skippedFiles: readonly ISkippedFile[];
}

export interface IMergeResult extends IIndexSummary {
  readonly segmentCount: number;
}

export interface IIndexSaveResult {
  readonly byteLength: number;
  readonly durationMs: number;
}

export interface IIndexLoadResult extends IIndexSummary {
  readonly byteLength: number;
}

export interface ITermMatch {
  readonly term: string;
  readonly indexedTerm: string;
  readonly positions: readonly number[];
}

export interface ISearchHit {
  readonly rank: number;
  readonly docId: DocId;
  readonly source: string;
  readonly score: number;
  readonly matches: readonly ITermMatch[];
}

export interface IFuzzyExpansion {
  readonly term: string;
  readonly matches: readonly string[];
}

export type SearchResult = {
  readonly query: string;
  readonly totalHits: number;
  readonly hits: readonly ISearchHit[];
  readonly durationMs: number;
} & (
  | {
      readonly status: 'ok';
      readonly fuzzyExpansions: readonly IFuzzyExpansion[];
      readonly scoredDocuments: number;
    }
  | { readonly status: 'empty-query' | 'stop-words-only'; readonly message: string }
);

export interface ISearchOptions {
  readonly topK?: number;
}

export interface ISearchEngineOptions {
  readonly defaultTopK?: number;
  readonly bm25?: IBm25Options;
  readonly pruning?: IPruningOptions;
  readonly mergePolicy?: IMergePolicyOptions;
  readonly clock?: () => number;
}

export interface ISearchEngine {
  readonly isIndexed: boolean;
  index(directoryPath: string): Promise<IIndexResult>;
  indexDocuments(documents: readonly IDocumentInput[]): IIndexSummary;
  add(path: string): Promise<IAddResult>;
  addDocuments(documents: readonly IDocumentInput[]): IAddSummary;
  delete(source: string): boolean;
  merge(): IMergeResult;
  search(query: string, options?: ISearchOptions): SearchResult;
  save(filePath: string): Promise<IIndexSaveResult>;
  load(filePath: string): Promise<IIndexLoadResult>;
  stats(): IIndexStats;
}
