import { performance } from 'node:perf_hooks';
import { InvertedIndex, assertIndexConsistent } from '../../data/inverted-index/public-api.js';
import { invariantChecksEnabled } from '../../shared/invariants.js';
import {
  analyzeQuery,
  extractPositiveTerms,
  type IPositiveTerm,
} from '../../domain/query-analyzer/public-api.js';
import { QueryExecutor } from '../../domain/query-executor/public-api.js';
import { parseQuery } from '../../domain/query-parser/public-api.js';
import {
  Bm25Ranker,
  DEFAULT_B,
  DEFAULT_K1,
  validateBm25Parameters,
  validateTopK,
  type IBm25Options,
  type IScoredDocument,
} from '../../domain/ranking/public-api.js';
import { TextAnalyzer } from '../../domain/text-analyzer/public-api.js';
import {
  CorruptedIndexError,
  deserializeIndex,
  serializeIndex,
} from '../../infrastructure/serialization/public-api.js';
import { compareUtf16CodeUnits, loadDocumentsFromDirectory } from './document-loader.js';
import { IndexFileError, IndexNotInitializedError } from './errors.js';
import { expandFuzzyTerms } from './fuzzy-expansion.js';
import { readIndexFile, writeIndexFile } from './index-file.js';
import { collectTermMatches } from './term-matches.js';
import type {
  IDocumentInput,
  IIndexLoadResult,
  IIndexResult,
  IIndexSaveResult,
  IIndexStats,
  IIndexSummary,
  ISearchEngine,
  ISearchEngineOptions,
  ISearchHit,
  ISearchOptions,
  SearchResult,
} from './types.js';

export const DEFAULT_TOP_K = 10;

const EMPTY_QUERY_MESSAGE = 'Query is empty';
const STOP_WORDS_ONLY_MESSAGE = 'Query contains only stop words';

interface IEngineState {
  readonly index: InvertedIndex;
  readonly executor: QueryExecutor;
  readonly ranker: Bm25Ranker;
  serializedSize: number | null;
}

function elapsedMs(startTime: number, clock: () => number): number {
  return Math.max(0, clock() - startTime);
}

export class SearchEngine implements ISearchEngine {
  private readonly textAnalyzer = new TextAnalyzer();
  private readonly defaultTopK: number;
  private readonly bm25Options: IBm25Options;
  private readonly clock: () => number;
  private state: IEngineState | null = null;

  constructor(options: ISearchEngineOptions = {}) {
    const defaultTopK = options.defaultTopK ?? DEFAULT_TOP_K;
    validateTopK(defaultTopK);

    const k1 = options.bm25?.k1 ?? DEFAULT_K1;
    const b = options.bm25?.b ?? DEFAULT_B;
    validateBm25Parameters(k1, b);

    this.defaultTopK = defaultTopK;
    this.bm25Options = { k1, b };
    this.clock = options.clock ?? (() => performance.now());
  }

  get isIndexed(): boolean {
    return this.state !== null;
  }

  async index(directoryPath: string): Promise<IIndexResult> {
    const startTime = this.clock();
    const { documents, skippedFiles } = await loadDocumentsFromDirectory(directoryPath);
    const nextState = this.buildState(documents);
    this.state = nextState;

    return {
      documentCount: nextState.index.documentCount,
      termCount: nextState.index.termCount,
      durationMs: elapsedMs(startTime, this.clock),
      skippedFiles,
    };
  }

  indexDocuments(documents: readonly IDocumentInput[]): IIndexSummary {
    const startTime = this.clock();
    const sortedDocuments = [...documents].sort((a, b) =>
      compareUtf16CodeUnits(a.source, b.source),
    );
    const nextState = this.buildState(sortedDocuments);
    this.state = nextState;

    return {
      documentCount: nextState.index.documentCount,
      termCount: nextState.index.termCount,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  search(query: string, options: ISearchOptions = {}): SearchResult {
    const state = this.requireState();
    const topK = options.topK ?? this.defaultTopK;
    validateTopK(topK);

    const startTime = this.clock();
    const parsed = parseQuery(query);
    switch (parsed.kind) {
      case 'empty':
        return {
          query,
          status: 'empty-query',
          message: EMPTY_QUERY_MESSAGE,
          totalHits: 0,
          hits: [],
          durationMs: elapsedMs(startTime, this.clock),
        };
      case 'query':
        break;
    }

    const analyzed = analyzeQuery(parsed.ast);
    switch (analyzed.kind) {
      case 'stop-words-only':
        return {
          query,
          status: 'stop-words-only',
          message: STOP_WORDS_ONLY_MESSAGE,
          totalHits: 0,
          hits: [],
          durationMs: elapsedMs(startTime, this.clock),
        };
      case 'query':
        break;
    }

    const { node: executableNode, fuzzyExpansions } = expandFuzzyTerms(analyzed.node, state.index);
    const candidates = state.executor.execute(executableNode);
    const positiveTerms = extractPositiveTerms(executableNode);
    const scored = state.ranker.rank(
      candidates,
      positiveTerms.map((term) => term.indexedTerm),
      topK,
    );
    const hits = this.buildHits(state.index, scored, positiveTerms);

    return {
      query,
      status: 'ok',
      fuzzyExpansions,
      totalHits: candidates.size,
      hits,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  async save(filePath: string): Promise<IIndexSaveResult> {
    const state = this.requireState();
    const startTime = this.clock();
    const bytes = serializeIndex(state.index);
    state.serializedSize = bytes.length;
    await writeIndexFile(filePath, bytes);

    return {
      byteLength: bytes.length,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  async load(filePath: string): Promise<IIndexLoadResult> {
    const startTime = this.clock();
    const bytes = await readIndexFile(filePath);

    let index: InvertedIndex;
    try {
      index = deserializeIndex(bytes);
    } catch (error: unknown) {
      if (error instanceof CorruptedIndexError) {
        throw new IndexFileError(filePath, `Cannot load index file "${filePath}": ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }

    const nextState = this.createState(index, bytes.length);
    this.state = nextState;

    return {
      documentCount: index.documentCount,
      termCount: index.termCount,
      byteLength: bytes.length,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  stats(): IIndexStats {
    const state = this.requireState();
    state.serializedSize ??= serializeIndex(state.index).length;
    return {
      documentCount: state.index.documentCount,
      termCount: state.index.termCount,
      indexSizeBytes: state.serializedSize,
    };
  }

  private requireState(): IEngineState {
    if (this.state === null) {
      throw new IndexNotInitializedError();
    }
    return this.state;
  }

  private buildState(documents: readonly IDocumentInput[]): IEngineState {
    const index = new InvertedIndex();
    for (const doc of documents) {
      const tokens = this.textAnalyzer.analyze(doc.rawText);
      index.addDocument(doc.source, tokens);
    }

    return this.createState(index, null);
  }

  private createState(index: InvertedIndex, serializedSize: number | null): IEngineState {
    if (invariantChecksEnabled()) {
      assertIndexConsistent(index);
    }

    return {
      index,
      executor: new QueryExecutor(index),
      ranker: new Bm25Ranker(index, this.bm25Options),
      serializedSize,
    };
  }

  private buildHits(
    index: InvertedIndex,
    scored: readonly IScoredDocument[],
    positiveTerms: readonly IPositiveTerm[],
  ): ISearchHit[] {
    const hits: ISearchHit[] = [];

    for (let i = 0; i < scored.length; i += 1) {
      const scoredDoc = scored[i]!;
      hits.push({
        rank: i + 1,
        docId: scoredDoc.docId,
        source: scoredDoc.document.source,
        score: scoredDoc.score,
        matches: collectTermMatches(index, scoredDoc.docId, positiveTerms),
      });
    }

    return hits;
  }
}
