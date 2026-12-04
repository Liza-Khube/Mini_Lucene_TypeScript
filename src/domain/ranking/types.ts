import type { DocId, IDocumentInfo } from '../../data/inverted-index/public-api.js';

export interface ITermStatistics {
  readonly documentCount: number;
  readonly averageDocumentLength: number;
  getDocumentFrequency(term: string): number;
}

export interface IScoringIndex extends ITermStatistics {
  getDocument(docId: DocId): IDocumentInfo | undefined;
  getTermFrequency(term: string, docId: DocId): number;
}

export interface ITermWeight {
  readonly term: string;
  readonly idf: number;
}

export interface IScoredDocument {
  readonly docId: DocId;
  readonly score: number;
  readonly document: IDocumentInfo;
}

export interface IBm25Options {
  readonly k1?: number;
  readonly b?: number;
}
