export type {
  IImpact,
  IImpactBlock,
  IImpactPosting,
  IPrunedResult,
  IPrunedSearcherOptions,
  IPruningIndex,
  IPruningOptions,
  IResolvedPruningOptions,
  ITermImpacts,
  PruningAlgorithm,
  PruningStrategy,
} from './types.js';
export { buildTermImpacts, maxImpactScore, selectCompetitiveImpacts } from './impacts.js';
export { ImpactIndex } from './impact-index.js';
export { NO_MORE_DOCS, TermCursor } from './term-cursor.js';
export { COMPETITIVE_SLACK, isCompetitive } from './competitive.js';
export { countMatchingDocuments } from './match-counter.js';
export { isTermDisjunction } from './query-shape.js';
export {
  DEFAULT_BLOCK_SIZE,
  DEFAULT_PRUNING_STRATEGY,
  MAX_BLOCK_MAX_WAND_TERMS,
  PrunedSearcher,
  resolvePruningOptions,
  selectPruningAlgorithm,
} from './pruned-searcher.js';
