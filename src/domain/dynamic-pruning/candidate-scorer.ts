import type { DocId, IDocumentInfo } from '../../data/inverted-index/public-api.js';
import type { IScoredDocument, TermScorer } from '../ranking/public-api.js';
import type { IPruningIndex } from './types.js';

export class CandidateScorer {
  private readonly termFrequencies: number[];
  private docId = 0 as DocId;
  private document: IDocumentInfo | undefined;
  private lengthNorm = 0;

  constructor(
    private readonly index: Pick<IPruningIndex, 'getDocument'>,
    private readonly termScorer: TermScorer,
  ) {
    this.termFrequencies = Array<number>(termScorer.termWeights.length).fill(0);
  }

  begin(docId: number): void {
    const document = this.index.getDocument(docId as DocId)!;
    this.docId = docId as DocId;
    this.document = document;
    this.lengthNorm = this.termScorer.lengthNorm(document.length);
    this.termFrequencies.fill(0);
  }

  add(termIndex: number, termFrequency: number): number {
    this.termFrequencies[termIndex] = termFrequency;
    return this.termScorer.termScore(termIndex, termFrequency, this.lengthNorm);
  }

  finish(): IScoredDocument {
    return {
      docId: this.docId,
      score: this.termScorer.documentScore(this.termFrequencies, this.lengthNorm),
      document: this.document!,
    };
  }
}
