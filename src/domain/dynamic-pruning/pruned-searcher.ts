import type { ExecutableQueryNode } from '../query-analyzer/public-api.js';
import {
  DEFAULT_B,
  DEFAULT_K1,
  TermScorer,
  TopKCollector,
  validateBm25Parameters,
} from '../ranking/public-api.js';
import { runBlockMaxWand } from './block-max-wand.js';
import { CandidateScorer } from './candidate-scorer.js';
import { ImpactIndex } from './impact-index.js';
import { maxImpactScore } from './impacts.js';
import { countMatchingDocuments } from './match-counter.js';
import { runMaxScore } from './max-score.js';
import { isTermDisjunction } from './query-shape.js';
import { TermCursor } from './term-cursor.js';
import type {
  IPrunedResult,
  IPrunedSearcherOptions,
  IPruningIndex,
  IPruningOptions,
  IResolvedPruningOptions,
  ITermImpacts,
  PruningAlgorithm,
  PruningStrategy,
} from './types.js';

export const DEFAULT_PRUNING_STRATEGY: PruningStrategy = 'auto';
export const DEFAULT_BLOCK_SIZE = 128;
export const MAX_BLOCK_MAX_WAND_TERMS = 4;

const PRUNING_STRATEGIES: readonly PruningStrategy[] = [
  'auto',
  'block-max-wand',
  'max-score',
  'exhaustive',
];

export function resolvePruningOptions(options: IPruningOptions = {}): IResolvedPruningOptions {
  const strategy = options.strategy ?? DEFAULT_PRUNING_STRATEGY;
  const blockSize = options.blockSize ?? DEFAULT_BLOCK_SIZE;

  if (!PRUNING_STRATEGIES.includes(strategy)) {
    throw new RangeError(
      `pruning strategy must be one of ${PRUNING_STRATEGIES.join(', ')}, got ${String(strategy)}`,
    );
  }
  if (!Number.isInteger(blockSize) || blockSize < 1) {
    throw new RangeError(`blockSize must be a positive integer, got ${blockSize}`);
  }

  return { strategy, blockSize };
}

export function selectPruningAlgorithm(
  strategy: PruningStrategy,
  termCount: number,
): PruningAlgorithm {
  if (strategy === 'block-max-wand' || strategy === 'max-score') {
    return strategy;
  }
  return termCount <= MAX_BLOCK_MAX_WAND_TERMS ? 'block-max-wand' : 'max-score';
}

export class PrunedSearcher {
  private readonly k1: number;
  private readonly b: number;
  private readonly strategy: PruningStrategy;
  private readonly impactIndex: ImpactIndex;

  constructor(
    private readonly index: IPruningIndex,
    options: IPrunedSearcherOptions = {},
  ) {
    const k1 = options.k1 ?? DEFAULT_K1;
    const b = options.b ?? DEFAULT_B;
    validateBm25Parameters(k1, b);
    const { strategy, blockSize } = resolvePruningOptions(options);

    this.k1 = k1;
    this.b = b;
    this.strategy = strategy;
    this.impactIndex = new ImpactIndex(index, blockSize);
  }

  shouldPrune(node: ExecutableQueryNode): boolean {
    return this.strategy !== 'exhaustive' && isTermDisjunction(node);
  }

  search(queryTerms: readonly string[], topK: number): IPrunedResult {
    const termScorer = new TermScorer(this.index, queryTerms, this.k1, this.b);
    const termImpacts = termScorer.termWeights.map(({ term }) =>
      this.impactIndex.getTermImpacts(term),
    );
    const totalHits = countMatchingDocuments(
      termImpacts.map((impacts) => impacts.docIds),
      this.index.documentCount,
    );

    const cursors = termImpacts.map((impacts, termIndex) =>
      createCursor(termScorer, termIndex, impacts),
    );
    const collector = new TopKCollector(topK);
    const scorer = new CandidateScorer(this.index, termScorer);
    const algorithm = selectPruningAlgorithm(this.strategy, cursors.length);
    const scoredDocuments =
      algorithm === 'block-max-wand'
        ? runBlockMaxWand(cursors, collector, scorer)
        : runMaxScore(cursors, collector, scorer);

    return { documents: collector.results(), totalHits, scoredDocuments };
  }
}

function createCursor(termScorer: TermScorer, termIndex: number, impacts: ITermImpacts): TermCursor {
  const scoreOf = (termFrequency: number, documentLength: number): number =>
    termScorer.termScore(termIndex, termFrequency, termScorer.lengthNorm(documentLength));
  const blockBounds = impacts.blocks.map((block) => maxImpactScore(block.impacts, scoreOf));
  return new TermCursor(termIndex, impacts, blockBounds, maxImpactScore(impacts.impacts, scoreOf));
}
