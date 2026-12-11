import { toDocId, type DocId, type IDocumentInfo } from '../../data/inverted-index/public-api.js';
import { MissingDocumentError, type IScoredDocument, type TermScorer } from '../ranking/public-api.js';
import type { IPruningIndex } from './types.js';

export class CandidateScore {
  private readonly termFrequencies: number[];
  private readonly lengthNorm: number;

  constructor(
    private readonly docId: DocId,
    private readonly document: IDocumentInfo,
    private readonly termScorer: TermScorer,
  ) {
    this.termFrequencies = Array<number>(termScorer.termWeights.length).fill(0);
    this.lengthNorm = termScorer.lengthNorm(document.length);
  }

  add(termIndex: number, termFrequency: number): number {
    this.termFrequencies[termIndex] = termFrequency;
    return this.termScorer.termScore(termIndex, termFrequency, this.lengthNorm);
  }

  finish(): IScoredDocument {
    return {
      docId: this.docId,
      score: this.termScorer.documentScore(this.termFrequencies, this.lengthNorm),
      document: this.document,
    };
  }
}

export class CandidateScorer {
  constructor(
    private readonly index: Pick<IPruningIndex, 'getDocument'>,
    private readonly termScorer: TermScorer,
  ) {}

  begin(docId: number): CandidateScore {
    const id = toDocId(docId);
    const document = this.index.getDocument(id);
    if (document === undefined) {
      throw new MissingDocumentError(id);
    }
    return new CandidateScore(id, document, this.termScorer);
  }
}
