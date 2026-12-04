export type { DocId } from '../../data/inverted-index/public-api.js';
export type { IMergePolicyOptions } from '../../data/segmented-index/public-api.js';
export type { IPruningOptions, PruningStrategy } from '../../domain/dynamic-pruning/public-api.js';
export type { IFuzzyExpansion } from '../../domain/fuzzy-search/public-api.js';
export type { IBm25Options } from '../../domain/ranking/public-api.js';
export type {
  IAddResult,
  IAddSummary,
  IDocumentInput,
  IIndexCounts,
  IIndexLoadResult,
  IIndexResult,
  IIndexSaveResult,
  IIndexStats,
  IIndexSummary,
  IMergeResult,
  ISearchEngine,
  ISearchEngineOptions,
  ISearchHit,
  ISearchOptions,
  ISkippedFile,
  ITermMatch,
  SearchResult,
} from './types.js';
export { DuplicateSourceError } from '../../data/inverted-index/public-api.js';
export { ParseError } from '../../domain/query-parser/public-api.js';
export { CorruptedIndexError } from '../../infrastructure/serialization/public-api.js';
export { IndexDirectoryError, IndexFileError, IndexNotInitializedError } from './errors.js';
export { DEFAULT_TOP_K, SearchEngine } from './search-engine.js';
