import type {
  DocId,
  ICursor,
  IDocumentInfo,
  IPosting,
} from '../../data/inverted-index/public-api.js';
import type { IBm25Options, IScoredDocument } from '../ranking/public-api.js';

export interface IPruningIndex {
  readonly documentCount: number;
  readonly averageDocumentLength: number;
  getDocument(docId: DocId): IDocumentInfo | undefined;
  getDocumentFrequency(term: string): number;
  getPostings(term: string): ICursor<IPosting>;
}

export interface IImpact {
  readonly termFrequency: number;
  readonly documentLength: number;
}

export interface IImpactPosting extends IImpact {
  readonly docId: DocId;
}

export interface IImpactBlock {
  readonly lastDocId: DocId;
  readonly impacts: readonly IImpact[];
}

export interface ITermImpacts {
  readonly docIds: readonly DocId[];
  readonly termFrequencies: readonly number[];
  readonly blockSize: number;
  readonly blocks: readonly IImpactBlock[];
  readonly impacts: readonly IImpact[];
}

export interface IPrunedResult {
  readonly documents: readonly IScoredDocument[];
  readonly totalHits: number;
  readonly scoredDocuments: number;
}

export type PruningAlgorithm = 'block-max-wand' | 'max-score';

export type PruningStrategy = 'auto' | PruningAlgorithm | 'exhaustive';

export interface IPruningOptions {
  readonly strategy?: PruningStrategy;
  readonly blockSize?: number;
}

export interface IResolvedPruningOptions {
  readonly strategy: PruningStrategy;
  readonly blockSize: number;
}

export interface IPrunedSearcherOptions extends IBm25Options, IPruningOptions {}
