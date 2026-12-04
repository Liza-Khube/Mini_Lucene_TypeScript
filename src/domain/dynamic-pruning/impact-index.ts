import { MissingDocumentError } from '../ranking/public-api.js';
import { buildTermImpacts } from './impacts.js';
import type { IImpactPosting, IPruningIndex, ITermImpacts } from './types.js';

export class ImpactIndex {
  private readonly cache = new Map<string, ITermImpacts>();

  constructor(
    private readonly index: IPruningIndex,
    private readonly blockSize: number,
  ) {}

  getTermImpacts(term: string): ITermImpacts {
    let impacts = this.cache.get(term);
    if (impacts === undefined) {
      impacts = buildTermImpacts(this.readPostings(term), this.blockSize);
      this.cache.set(term, impacts);
    }
    return impacts;
  }

  private readPostings(term: string): IImpactPosting[] {
    const postings: IImpactPosting[] = [];

    for (const { docId, positions } of this.index.getPostings(term)) {
      const document = this.index.getDocument(docId);
      if (document === undefined) {
        throw new MissingDocumentError(docId);
      }
      postings.push({ docId, termFrequency: positions.length, documentLength: document.length });
    }

    return postings;
  }
}
