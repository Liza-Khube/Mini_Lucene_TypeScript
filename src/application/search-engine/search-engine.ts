import { performance } from 'node:perf_hooks';
import {
  SegmentedIndex,
  resolveMergePolicy,
  type IIndexDocument,
  type IMergePolicy,
  type SegmentedIndexReader,
} from '../../data/segmented-index/public-api.js';
import {
  analyzeQuery,
  extractPositiveTerms,
  type ExecutableQueryNode,
  type IPositiveTerm,
} from '../../domain/query-analyzer/public-api.js';
import {
  PrunedSearcher,
  resolvePruningOptions,
  type IPrunedResult,
  type IResolvedPruningOptions,
} from '../../domain/dynamic-pruning/public-api.js';
import { expandFuzzyTerms } from '../../domain/fuzzy-search/public-api.js';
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
import { TextAnalyzer, isToken } from '../../domain/text-analyzer/public-api.js';
import {
  CorruptedIndexError,
  deserializeSegmentedIndex,
  serializeSegmentedIndex,
} from '../../infrastructure/serialization/public-api.js';
import {
  compareUtf16CodeUnits,
  loadDocumentsFromDirectory,
  loadDocumentsFromPath,
} from './document-loader.js';
import { IndexFileError, IndexNotInitializedError } from './errors.js';
import { readIndexFile, writeIndexFile } from './index-file.js';
import { collectTermMatches } from './term-matches.js';
import type {
  IAddResult,
  IAddSummary,
  IDocumentInput,
  IIndexLoadResult,
  IIndexResult,
  IIndexSaveResult,
  IIndexStats,
  IIndexSummary,
  IMergeResult,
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
  readonly index: SegmentedIndex;
  readonly reader: SegmentedIndexReader;
  readonly executor: QueryExecutor;
  readonly ranker: Bm25Ranker;
  readonly prunedSearcher: PrunedSearcher;
  serializedSize: number | null;
}

function elapsedMs(startTime: number, clock: () => number): number {
  return Math.max(0, clock() - startTime);
}

function sortBySource(documents: readonly IDocumentInput[]): IDocumentInput[] {
  return [...documents].sort((a, b) => compareUtf16CodeUnits(a.source, b.source));
}

function assertWellFormedSources(documents: readonly IDocumentInput[]): void {
  for (const { source } of documents) {
    if (!source.isWellFormed()) {
      throw new RangeError(`Document source "${source}" is not well-formed Unicode`);
    }
  }
}

function assertTermsAreTokens(index: SegmentedIndex): void {
  for (const { segment } of index.segments) {
    for (const term of segment.terms()) {
      if (!isToken(term)) {
        throw new CorruptedIndexError(`term "${term}" cannot be produced by the text analyzer`);
      }
    }
  }
}

export class SearchEngine implements ISearchEngine {
  private readonly textAnalyzer = new TextAnalyzer();
  private readonly defaultTopK: number;
  private readonly bm25Options: IBm25Options;
  private readonly pruningOptions: IResolvedPruningOptions;
  private readonly mergePolicy: IMergePolicy;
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
    this.pruningOptions = resolvePruningOptions(options.pruning);
    this.mergePolicy = resolveMergePolicy(options.mergePolicy);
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
      documentCount: nextState.reader.documentCount,
      termCount: nextState.reader.termCount,
      durationMs: elapsedMs(startTime, this.clock),
      skippedFiles,
    };
  }

  indexDocuments(documents: readonly IDocumentInput[]): IIndexSummary {
    const startTime = this.clock();
    const nextState = this.buildState(sortBySource(documents));
    this.state = nextState;

    return {
      documentCount: nextState.reader.documentCount,
      termCount: nextState.reader.termCount,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  async add(path: string): Promise<IAddResult> {
    this.requireState();
    const startTime = this.clock();
    const { documents, skippedFiles } = await loadDocumentsFromPath(path);
    return { ...this.appendDocuments(documents, startTime), skippedFiles };
  }

  addDocuments(documents: readonly IDocumentInput[]): IAddSummary {
    return this.appendDocuments(sortBySource(documents), this.clock());
  }

  delete(source: string): boolean {
    const state = this.requireState();
    const deleted = state.index.delete(source);
    if (deleted) {
      this.state = this.createState(state.index, null);
    }
    return deleted;
  }

  merge(): IMergeResult {
    const state = this.requireState();
    const startTime = this.clock();
    state.index.forceMerge();
    const nextState = this.createState(state.index, null);
    this.state = nextState;

    return {
      segmentCount: nextState.index.segmentCount,
      documentCount: nextState.reader.documentCount,
      termCount: nextState.reader.termCount,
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

    const { node: executableNode, fuzzyExpansions } = expandFuzzyTerms(analyzed.node, state.reader);
    const positiveTerms = extractPositiveTerms(executableNode);
    const ranked = this.rankQuery(
      state,
      executableNode,
      positiveTerms.map((term) => term.indexedTerm),
      topK,
    );
    const hits = this.buildHits(state.reader, ranked.documents, positiveTerms);

    return {
      query,
      status: 'ok',
      fuzzyExpansions,
      totalHits: ranked.totalHits,
      scoredDocuments: ranked.scoredDocuments,
      hits,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  async save(filePath: string): Promise<IIndexSaveResult> {
    const state = this.requireState();
    const startTime = this.clock();
    const bytes = serializeSegmentedIndex(state.index);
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

    let index: SegmentedIndex;
    try {
      index = deserializeSegmentedIndex(bytes, this.mergePolicy);
      assertTermsAreTokens(index);
    } catch (error: unknown) {
      if (error instanceof CorruptedIndexError) {
        throw new IndexFileError(filePath, `Cannot load index file "${filePath}": ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }

    const nextState = this.createState(index, null);
    this.state = nextState;

    return {
      documentCount: nextState.reader.documentCount,
      termCount: nextState.reader.termCount,
      byteLength: bytes.length,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  stats(): IIndexStats {
    const state = this.requireState();
    state.serializedSize ??= serializeSegmentedIndex(state.index).length;
    return {
      documentCount: state.reader.documentCount,
      termCount: state.reader.termCount,
      indexSizeBytes: state.serializedSize,
      segmentCount: state.index.segmentCount,
      deletedCount: state.index.deletedCount,
    };
  }

  private rankQuery(
    state: IEngineState,
    node: ExecutableQueryNode,
    queryTerms: readonly string[],
    topK: number,
  ): IPrunedResult {
    if (state.prunedSearcher.shouldPrune(node)) {
      return state.prunedSearcher.search(queryTerms, topK);
    }

    const candidates = state.executor.execute(node);
    return {
      documents: state.ranker.rank(candidates, queryTerms, topK),
      totalHits: candidates.size,
      scoredDocuments: topK === 0 ? 0 : candidates.size,
    };
  }

  private requireState(): IEngineState {
    if (this.state === null) {
      throw new IndexNotInitializedError();
    }
    return this.state;
  }

  private analyze(documents: readonly IDocumentInput[]): IIndexDocument[] {
    assertWellFormedSources(documents);
    return documents.map((doc) => ({
      source: doc.source,
      tokens: this.textAnalyzer.analyze(doc.rawText),
    }));
  }

  private buildState(documents: readonly IDocumentInput[]): IEngineState {
    const index = new SegmentedIndex(this.mergePolicy);
    index.addBatch(this.analyze(documents));
    return this.createState(index, null);
  }

  private appendDocuments(documents: readonly IDocumentInput[], startTime: number): IAddSummary {
    const state = this.requireState();
    state.index.addBatch(this.analyze(documents));
    const nextState = this.createState(state.index, null);
    this.state = nextState;

    return {
      addedCount: documents.length,
      documentCount: nextState.reader.documentCount,
      termCount: nextState.reader.termCount,
      durationMs: elapsedMs(startTime, this.clock),
    };
  }

  private createState(index: SegmentedIndex, serializedSize: number | null): IEngineState {
    const reader = index.reader;
    return {
      index,
      reader,
      executor: new QueryExecutor(reader),
      ranker: new Bm25Ranker(reader, this.bm25Options),
      prunedSearcher: new PrunedSearcher(reader, { ...this.bm25Options, ...this.pruningOptions }),
      serializedSize,
    };
  }

  private buildHits(
    index: SegmentedIndexReader,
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
