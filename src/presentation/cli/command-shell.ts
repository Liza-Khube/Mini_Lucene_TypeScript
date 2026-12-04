import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import type { Readable, Writable } from 'node:stream';

import type {
  IAddResult,
  IIndexLoadResult,
  IIndexResult,
  IIndexStats,
  IMergeResult,
  ISearchEngine,
  SearchResult,
} from '../../application/search-engine/public-api.js';
import { isCommandTakeArgs, formatHelpOutput, getCommandUsage } from './commands.js';
import { parseCommandInput, type ParsedCommandInput } from './command-input-parser.js';

export class CommandShell {
  private readonly engine: ISearchEngine;
  private readonly readline;
  private readonly output: Writable;

  constructor(engine: ISearchEngine, output: Writable = stdout, input: Readable = stdin) {
    this.engine = engine;
    this.output = output;
    this.readline = createInterface({ input, output });
  }

  async run(): Promise<void> {
    let isClosed = false;
    this.readline.once('close', () => {
      isClosed = true;
    });

    this.print('Mini-Lucene Search Engine');
    this.readline.setPrompt('> ');
    this.readline.prompt();

    for await (const userInput of this.readline) {
      try {
        const shouldContinue = await this.execute(parseCommandInput(userInput));
        if (!shouldContinue) break;
      } catch (error: unknown) {
        this.print(`Error: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!isClosed) {
        this.readline.prompt();
      }
    }

    this.readline.close();
    this.print('\nExiting...');
  }

  private async execute(parsedInput: ParsedCommandInput): Promise<boolean> {
    if (parsedInput.type === 'empty') return true;

    if (parsedInput.type === 'unknown') {
      this.print(`Unknown command: ${parsedInput.name}\nType "help"`);
      return true;
    }

    const { name, args } = parsedInput;
    if (isCommandTakeArgs(name) !== (args !== '')) {
      this.print(`Usage: ${getCommandUsage(name)}`);
      return true;
    }

    switch (name) {
      case 'index':
        this.print(this.formatIndexResult(await this.engine.index(args)));
        break;
      case 'add':
        this.print(this.formatAddResult(await this.engine.add(args)));
        break;
      case 'delete':
        this.print(this.engine.delete(args) ? `Deleted ${args}` : `Document "${args}" is not in the index`);
        break;
      case 'merge':
        this.print(this.formatMergeResult(this.engine.merge()));
        break;
      case 'search':
        this.print(this.formatSearchResult(this.engine.search(args)));
        break;
      case 'save':
        await this.engine.save(args);
        this.print(`Saved to ${args}`);
        break;
      case 'load':
        this.print(this.formatLoadResult(args, await this.engine.load(args)));
        break;
      case 'stats':
        this.print(this.formatStats(this.engine.stats()));
        break;
      case 'help':
        this.print(formatHelpOutput());
        break;
      case 'exit':
        return false;
    }
    return true;
  }

  private formatIndexResult(result: IIndexResult): string {
    const lines = this.formatSkippedFiles(result);
    const docLabel = result.documentCount === 1 ? 'document' : 'documents';
    const termLabel = result.termCount === 1 ? 'term' : 'terms';
    lines.push(
      `Indexed ${result.documentCount} ${docLabel}, ${result.termCount} unique ${termLabel} (${result.durationMs.toFixed(1)} ms)`,
    );
    return lines.join('\n');
  }

  private formatAddResult(result: IAddResult): string {
    const lines = this.formatSkippedFiles(result);
    const addedLabel = result.addedCount === 1 ? 'document' : 'documents';
    const docLabel = result.documentCount === 1 ? 'document' : 'documents';
    const termLabel = result.termCount === 1 ? 'term' : 'terms';
    lines.push(
      `Added ${result.addedCount} ${addedLabel}; the index has ${result.documentCount} ${docLabel}, ${result.termCount} unique ${termLabel} (${result.durationMs.toFixed(1)} ms)`,
    );
    return lines.join('\n');
  }

  private formatSkippedFiles(result: Pick<IIndexResult, 'skippedFiles'>): string[] {
    return result.skippedFiles.map((file) => `Warning: skipped ${file.path}: ${file.reason}`);
  }

  private formatMergeResult(result: IMergeResult): string {
    const segmentLabel = result.segmentCount === 1 ? 'segment' : 'segments';
    const docLabel = result.documentCount === 1 ? 'document' : 'documents';
    const termLabel = result.termCount === 1 ? 'term' : 'terms';
    return `Merged into ${result.segmentCount} ${segmentLabel}: ${result.documentCount} ${docLabel}, ${result.termCount} unique ${termLabel} (${result.durationMs.toFixed(1)} ms)`;
  }

  private formatSearchResult(result: SearchResult): string {
    if (result.status !== 'ok') {
      return result.message;
    }

    const lines: string[] = result.fuzzyExpansions.map(
      (expansion) => `No exact match for "${expansion.term}", falling back to fuzzy search...`,
    );

    const fuzzyMatches = [
      ...new Set(result.fuzzyExpansions.flatMap((expansion) => expansion.matches)),
    ];
    const fuzzySuffix =
      fuzzyMatches.length > 0
        ? ` (fuzzy matches: ${fuzzyMatches.map((term) => `"${term}"`).join(', ')})`
        : '';

    const docLabel = result.totalHits === 1 ? 'document' : 'documents';
    lines.push(
      `Found ${result.totalHits} ${docLabel} in ${result.durationMs.toFixed(1)} ms${fuzzySuffix}`,
    );
    if (result.scoredDocuments < result.totalHits) {
      lines.push(`Scored ${result.scoredDocuments} of ${result.totalHits} matching documents`);
    }

    for (const hit of result.hits) {
      lines.push(`${hit.rank}. ${hit.source} score=${hit.score.toFixed(2)}`);
      for (const match of hit.matches) {
        const positionLabel = match.positions.length === 1 ? 'position' : 'positions';
        lines.push(`"${match.term}" - ${positionLabel} ${match.positions.join(', ')}`);
      }
    }

    return lines.join('\n');
  }

  private formatLoadResult(filePath: string, result: IIndexLoadResult): string {
    const docLabel = result.documentCount === 1 ? 'document' : 'documents';
    const termLabel = result.termCount === 1 ? 'term' : 'terms';
    return `Loaded ${result.documentCount} ${docLabel}, ${result.termCount} unique ${termLabel} from ${filePath} (${result.durationMs.toFixed(1)} ms)`;
  }

  private formatStats(stats: IIndexStats): string {
    return [
      `Documents: ${stats.documentCount}`,
      `Unique terms: ${stats.termCount}`,
      `Index size: ${stats.indexSizeBytes} bytes`,
      `Segments: ${stats.segmentCount}`,
      `Deleted documents: ${stats.deletedCount}`,
    ].join('\n');
  }

  private print(text: string): void {
    this.output.write(`${text}\n`);
  }
}
