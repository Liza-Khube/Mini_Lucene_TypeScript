import { toDocId, type DocId, type IDocumentInfo } from './types.js';

export class DocumentTable {
  private readonly documents: IDocumentInfo[] = [];
  private readonly sources = new Set<string>();
  private totalTokens = 0;

  hasSource(source: string): boolean {
    return this.sources.has(source);
  }

  add(source: string, length: number): DocId {
    const docId = toDocId(this.documents.length);
    this.sources.add(source);
    this.documents.push(Object.freeze({ docId, source, length }));
    this.totalTokens += length;

    return docId;
  }

  get(docId: DocId): IDocumentInfo | undefined {
    return this.documents[docId];
  }

  get count(): number {
    return this.documents.length;
  }

  get averageLength(): number {
    return this.documents.length === 0 ? 0 : this.totalTokens / this.documents.length;
  }
}
