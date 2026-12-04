import type { DocId } from '../../data/inverted-index/public-api.js';
import { DEFAULT_B, DEFAULT_K1, validateBm25Parameters } from './bm25.js';
import { MissingDocumentError } from './errors.js';
import { TermScorer } from './term-scorer.js';
import { selectTopK } from './top-k.js';
import type { IBm25Options, IScoredDocument, IScoringIndex } from './types.js';

export class Bm25Ranker {
  private readonly k1: number;
  private readonly b: number;

  constructor(
    private readonly index: IScoringIndex,
    options: IBm25Options = {},
  ) {
    const k1 = options.k1 ?? DEFAULT_K1;
    const b = options.b ?? DEFAULT_B;

    validateBm25Parameters(k1, b);

    this.k1 = k1;
    this.b = b;
  }

  rank(
    candidates: ReadonlySet<DocId>,
    queryTerms: readonly string[],
    topK?: number,
  ): IScoredDocument[] {
    if (candidates.size === 0 || topK === 0) {
      return [];
    }

    const scorer = new TermScorer(this.index, queryTerms, this.k1, this.b);
    const scored: IScoredDocument[] = [];

    for (const docId of candidates) {
      scored.push(this.scoreDocument(docId, scorer));
    }

    return selectTopK(scored, topK);
  }

  private scoreDocument(docId: DocId, scorer: TermScorer): IScoredDocument {
    const document = this.index.getDocument(docId);
    if (document === undefined) {
      throw new MissingDocumentError(docId);
    }

    if (scorer.termWeights.length === 0) {
      return { docId, score: 0, document };
    }

    const termFrequencies = scorer.termWeights.map(({ term }) =>
      this.index.getTermFrequency(term, docId),
    );
    const score = scorer.documentScore(termFrequencies, scorer.lengthNorm(document.length));
    return { docId, score, document };
  }
}
