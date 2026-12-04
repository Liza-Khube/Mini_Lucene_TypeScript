import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, test } from 'vitest';
import { SearchEngine } from '../../src/application/search-engine/public-api.js';
import { CommandShell } from '../../src/presentation/cli/public-api.js';

async function createDiskCorpus(files: Readonly<Record<string, string>>): Promise<{
  readonly dirPath: string;
  cleanup(): Promise<void>;
}> {
  const dirPath = await mkdtemp(join(tmpdir(), 'mini-lucene-e2e-'));
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(dirPath, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf8');
  }
  return {
    dirPath,
    cleanup: () => rm(dirPath, { recursive: true, force: true }),
  };
}

async function runReplSession(
  engine: SearchEngine,
  commands: readonly string[],
): Promise<string> {
  const input = new PassThrough();
  const output = new PassThrough();
  let transcript = '';
  let waiter: { readonly minLength: number; resolve: () => void } | null = null;

  output.on('data', (chunk: Buffer) => {
    transcript += chunk.toString('utf8');
    if (waiter !== null && transcript.length >= waiter.minLength && transcript.endsWith('> ')) {
      const { resolve } = waiter;
      waiter = null;
      resolve();
    }
  });

  const waitForPrompt = (minLength: number): Promise<void> =>
    transcript.length >= minLength && transcript.endsWith('> ')
      ? Promise.resolve()
      : new Promise((resolve) => {
          waiter = { minLength, resolve };
        });

  const shell = new CommandShell(engine, output, input);
  const done = shell.run();

  await waitForPrompt(2);
  for (let i = 0; i < commands.length; i += 1) {
    const nextMinLength = transcript.length + 2;
    input.write(`${commands[i]}\n`);
    if (i < commands.length - 1) {
      await waitForPrompt(nextMinLength);
    }
  }
  input.end();
  await done;

  return transcript;
}

const responsesOf = (transcript: string): string[] => transcript.split(/^> /m).slice(1);

const UNSUPPORTED = 'Unsupported file format (only .txt files are supported)';
const NOT_INITIALIZED =
  'Error: Index is not initialized. Index a directory or document collection first.\n';

describe('E2E CLI REPL with real SearchEngine', () => {
  test('basic search workflow: index, stats, boolean/phrase queries, stemming, stop-word gaps, and empty results', async () => {
    const corpus = await createDiskCorpus({
      'doc1.txt': 'a brown and pillow',
      'doc2.txt': 'brown pillow soft',
      'doc3.txt': 'people gather and people love pillows',
      'doc4.txt': 'warm soup',
      'notes.md': 'ignored markdown file',
    });

    try {
      let tick = 0;
      const engine = new SearchEngine({ clock: () => (tick += 1) });

      const output = await runReplSession(engine, [
        `index ${corpus.dirPath}`,
        'stats',
        'search pillow',
        'search pillows',
        'search (pillow OR soup) AND NOT love',
        'search "brown of pillow"',
        'search unicorn',
        'search ---',
        'search the AND of',
        'exit',
      ]);

      const doc1 = join(corpus.dirPath, 'doc1.txt');
      const doc2 = join(corpus.dirPath, 'doc2.txt');
      const doc3 = join(corpus.dirPath, 'doc3.txt');
      const doc4 = join(corpus.dirPath, 'doc4.txt');
      const notes = join(corpus.dirPath, 'notes.md');

      const expectedTranscript = [
        'Mini-Lucene Search Engine',
        `> Warning: skipped ${notes}: Unsupported file format (only .txt files are supported)`,
        'Indexed 4 documents, 8 unique terms (1.0 ms)',
        '> Documents: 4',
        'Unique terms: 8',
        `Index size: ${engine.stats().indexSizeBytes} bytes`,
        'Segments: 1',
        'Deleted documents: 0',
        '> Found 3 documents in 1.0 ms',
        `1. ${doc1} score=0.41`,
        '"pillow" - position 4',
        `2. ${doc2} score=0.36`,
        '"pillow" - position 2',
        `3. ${doc3} score=0.28`,
        '"pillow" - position 6',
        '> Found 3 documents in 1.0 ms',
        `1. ${doc1} score=0.41`,
        '"pillows" - position 4',
        `2. ${doc2} score=0.36`,
        '"pillows" - position 2',
        `3. ${doc3} score=0.28`,
        '"pillows" - position 6',
        '> Found 3 documents in 1.0 ms',
        `1. ${doc4} score=1.39`,
        '"soup" - position 2',
        `2. ${doc1} score=0.41`,
        '"pillow" - position 4',
        `3. ${doc2} score=0.36`,
        '"pillow" - position 2',
        '> Found 1 document in 1.0 ms',
        `1. ${doc1} score=1.22`,
        '"brown" - position 2',
        '"pillow" - position 4',
        '> Found 0 documents in 1.0 ms',
        '> Query is empty',
        '> Query contains only stop words',
        '> ',
        'Exiting...',
        '',
      ].join('\n');

      expect(output).toStrictEqual(expectedTranscript);
    } finally {
      await corpus.cleanup();
    }
  });

  test('interactive session robustness: survives uninitialized, filesystem, command, and query parse errors and keeps index intact', async () => {
    const corpus = await createDiskCorpus({
      'a.txt': 'people enjoy search',
      'b.txt': 'warm soup',
    });

    try {
      const missingDir = join(corpus.dirPath, 'does-not-exist');
      const missingFile = join(corpus.dirPath, 'missing.bin');
      const regularFile = join(corpus.dirPath, 'a.txt');
      const savePath = join(corpus.dirPath, 'early.bin');
      const engine = new SearchEngine();

      const output = await runReplSession(engine, [
        'search people',
        'stats',
        `save ${savePath}`,
        `index ${missingDir}`,
        `index ${regularFile}`,
        `load ${missingFile}`,
        'unknown',
        'index',
        'search',
        'stats extra',
        'exit now',
        `index ${corpus.dirPath}`,
        'search AND OR NOT',
        'search (cat',
        'search "unclosed',
        'search ()',
        'search ~',
        'search "brown pillow"~',
        `index ${missingDir}`,
        `load ${regularFile}`,
        `load ${missingFile}`,
        'save',
        'stats',
        'search people',
        'exit',
      ]);

      const lines = output.split('\n');
      expect(lines[0]).toBe('Mini-Lucene Search Engine');
      expect(output).toContain(
        '> Error: Index is not initialized. Index a directory or document collection first.\n'.repeat(
          3,
        ),
      );
      expect(output).toContain(`> Error: Directory "${missingDir}" does not exist\n`);
      expect(output).toContain(`> Error: Path "${regularFile}" is not a directory\n`);
      expect(output).toContain(`> Error: Index file "${missingFile}" does not exist\n`);
      expect(output).toContain(
        `> Error: Cannot load index file "${regularFile}": Corrupted index data: not a Mini-Lucene index file (bad magic number)\n`,
      );
      expect(output).toContain('> Usage: save <file>\n');
      expect(output).toContain('> Unknown command: unknown\nType "help"\n');
      expect(output).toContain('> Usage: index <path>\n');
      expect(output).toContain('> Usage: search <query>\n');
      expect(output).toContain('> Usage: stats\n');
      expect(output).toContain('> Usage: exit\n');
      expect(output).toContain('> Indexed 2 documents, 5 unique terms (');
      expect(output).toContain('> Error: Unexpected token "AND": expected operand\n');
      expect(output).toContain('> Error: Unclosed "(" in query: expected ")"\n');
      expect(output).toContain('> Error: Unclosed quote in phrase query\n');
      expect(output).toContain('> Error: Empty parenthesized group "()" is not allowed\n');
      expect(output).toContain(
        '> Error: Fuzzy search operator "~" must immediately follow a single term\n',
      );
      expect(output).toContain(
        '> Error: Fuzzy search operator "~" cannot be applied to phrases\n',
      );
      expect(output).toMatch(/> Documents: 2\nUnique terms: 5\nIndex size: \d+ bytes\n/);
      expect(output).toContain(`1. ${regularFile} score=0.64\n"people" - position 1\n`);
      expect(output.endsWith('> \nExiting...\n')).toBe(true);
    } finally {
      await corpus.cleanup();
    }
  });

  test('index lifecycle and persistence: index, stats, save, restart, load gives identical stats, Top-K results, and BM25 scores', async () => {
    const corpus = await createDiskCorpus({
      'doc1.txt': 'a brown and pillow',
      'doc2.txt': 'brown pillow soft',
      'doc3.txt': 'people gather and people love pillows',
      'doc4.txt': 'warm soup for people',
      'nested/doc5.txt': 'human kindness and warm people',
    });
    const indexFile = join(corpus.dirPath, 'docs.bin');
    const queries = [
      'search pillow',
      'search people AND NOT soup',
      'search (pillow OR soup) AND NOT love',
      'search "brown of pillow"',
      'search humann~',
      'search unicorn',
    ];

    try {
      let tickBefore = 0;
      const firstEngine = new SearchEngine({ clock: () => (tickBefore += 1) });
      const firstSession = await runReplSession(firstEngine, [
        `index ${corpus.dirPath}`,
        'stats',
        ...queries,
        `save ${indexFile}`,
        'exit',
      ]);

      let tickAfter = 0;
      const restartedEngine = new SearchEngine({ clock: () => (tickAfter += 1) });
      const secondSession = await runReplSession(restartedEngine, [
        'stats',
        `load ${indexFile}`,
        'stats',
        ...queries,
        'exit',
      ]);

      const indexSize = (await stat(indexFile)).size;
      const statsBlock = `Documents: 5\nUnique terms: 10\nIndex size: ${indexSize} bytes\nSegments: 1\nDeleted documents: 0\n`;
      expect(firstSession).toContain(`> Indexed 5 documents, 10 unique terms (1.0 ms)\n> ${statsBlock}`);
      expect(firstSession).toContain(`> Saved to ${indexFile}\n`);
      expect(secondSession).toContain(
        '> Error: Index is not initialized. Index a directory or document collection first.\n',
      );
      expect(secondSession).toContain(
        `> Loaded 5 documents, 10 unique terms from ${indexFile} (1.0 ms)\n> ${statsBlock}`,
      );

      const searchOutput = (transcript: string): string => {
        const start = transcript.indexOf('> Found');
        const end = transcript.lastIndexOf('> ');
        return transcript.slice(start, end);
      };
      const firstResults = searchOutput(firstSession);
      expect(firstResults.length).toBeGreaterThan(0);
      expect(firstResults).toContain('score=');
      expect(firstResults).toContain('No exact match for "humann", falling back to fuzzy search...');
      expect(searchOutput(secondSession)).toBe(firstResults.replace(/> Saved to .*\n/, ''));

      const doc1 = join(corpus.dirPath, 'doc1.txt');
      expect(secondSession).toContain(
        `> Found 1 document in 1.0 ms\n1. ${doc1} score=`,
      );
      expect(secondSession).toContain('"brown" - position 2\n"pillow" - position 4\n');
      expect(secondSession.endsWith('> \nExiting...\n')).toBe(true);
    } finally {
      await corpus.cleanup();
    }
  });

  test('fuzzy search workflow: fallback notice, exact match without fallback, empty fuzzy result, and complex query', async () => {
    const corpus = await createDiskCorpus({
      'doc1.txt': 'cat and mat',
      'doc2.txt': 'human kindness',
      'doc3.txt': 'people love brown pillow',
      'doc4.txt': 'people gather',
    });

    try {
      let tick = 0;
      const engine = new SearchEngine({ clock: () => (tick += 1) });

      const output = await runReplSession(engine, [
        `index ${corpus.dirPath}`,
        'search catt~',
        'search cat~',
        'search zzzzzz~',
        'search (people OR humann~) AND NOT "brown pillow"',
        'exit',
      ]);

      const doc1 = join(corpus.dirPath, 'doc1.txt');
      const doc2 = join(corpus.dirPath, 'doc2.txt');
      const doc4 = join(corpus.dirPath, 'doc4.txt');

      expect(output).toContain(
        [
          '> No exact match for "catt", falling back to fuzzy search...',
          'Found 1 document in 1.0 ms (fuzzy matches: "cat", "mat")',
          `1. ${doc1} score=`,
        ].join('\n'),
      );
      expect(output).toContain('"cat" - position 1\n"mat" - position 3\n');
      expect(output).toContain(
        `> Found 1 document in 1.0 ms\n1. ${doc1} score=`,
      );
      expect(output).toContain('> Found 0 documents in 1.0 ms\n');
      expect(output).toContain(
        [
          '> No exact match for "humann", falling back to fuzzy search...',
          'Found 2 documents in 1.0 ms (fuzzy matches: "human")',
        ].join('\n'),
      );
      expect(output).toContain(`${doc2} score=`);
      expect(output).toContain(`${doc4} score=`);
      expect(output).not.toContain('doc3.txt');
      expect(output.endsWith('> \nExiting...\n')).toBe(true);
    } finally {
      await corpus.cleanup();
    }
  });

  test('incremental updates workflow: add a folder and a file, delete, merge, save and load give the same results as a fresh index', async () => {
    const corpus = await createDiskCorpus({
      'base/doc1.txt': 'a brown and pillow',
      'base/doc2.txt': 'brown pillow soft',
      'extra/doc3.txt': 'people gather and people love pillows',
      'extra/notes.md': 'ignored markdown file',
      'single/doc4.txt': 'warm soup',
    });
    const baseDir = join(corpus.dirPath, 'base');
    const extraDir = join(corpus.dirPath, 'extra');
    const doc1 = join(baseDir, 'doc1.txt');
    const doc2 = join(baseDir, 'doc2.txt');
    const doc3 = join(extraDir, 'doc3.txt');
    const doc4 = join(corpus.dirPath, 'single', 'doc4.txt');
    const notes = join(extraDir, 'notes.md');
    const indexFile = join(corpus.dirPath, 'updated.bin');
    const query = 'search pillow OR soup';

    try {
      let tick = 0;
      const engine = new SearchEngine({ clock: () => (tick += 1) });
      const updated = responsesOf(
        await runReplSession(engine, [
          `index ${baseDir}`,
          'search pillow',
          `add ${extraDir}`,
          'search pillow',
          `add ${doc4}`,
          `add ${extraDir}`,
          `delete ${doc2}`,
          `delete ${doc2}`,
          'stats',
          query,
          'merge',
          'stats',
          query,
          `save ${indexFile}`,
          'exit',
        ]),
      );

      expect(updated[0]).toBe('Indexed 2 documents, 3 unique terms (1.0 ms)\n');
      expect(updated[1]).toMatch(/^Found 2 documents in 1\.0 ms\n/);
      expect(updated[2]).toBe(
        `Warning: skipped ${notes}: ${UNSUPPORTED}\n` +
          'Added 1 document; the index has 3 documents, 6 unique terms (1.0 ms)\n',
      );
      expect(updated[3]).toMatch(/^Found 3 documents in 1\.0 ms\n/);
      expect(updated[3]).toContain(`${doc3} score=`);
      expect(updated[4]).toBe('Added 1 document; the index has 4 documents, 8 unique terms (1.0 ms)\n');
      expect(updated[5]).toBe(`Error: Document source "${doc3}" is already indexed\n`);
      expect(updated[6]).toBe(`Deleted ${doc2}\n`);
      expect(updated[7]).toBe(`Document "${doc2}" is not in the index\n`);
      expect(updated[8]).toMatch(
        /^Documents: 3\nUnique terms: 7\nIndex size: \d+ bytes\nSegments: 3\nDeleted documents: 1\n$/,
      );
      expect(updated[9]).toMatch(/^Found 3 documents in 1\.0 ms\n/);
      expect(updated[9]).not.toContain(doc2);
      expect(updated[10]).toBe('Merged into 1 segment: 3 documents, 7 unique terms (1.0 ms)\n');
      expect(updated[11]).toMatch(
        /^Documents: 3\nUnique terms: 7\nIndex size: \d+ bytes\nSegments: 1\nDeleted documents: 0\n$/,
      );
      expect(updated[12]).toBe(updated[9]);
      expect(updated[13]).toBe(`Saved to ${indexFile}\n`);

      let tickLoaded = 0;
      const loaded = responsesOf(
        await runReplSession(new SearchEngine({ clock: () => (tickLoaded += 1) }), [
          `load ${indexFile}`,
          'stats',
          query,
          'exit',
        ]),
      );

      expect(loaded[0]).toBe(`Loaded 3 documents, 7 unique terms from ${indexFile} (1.0 ms)\n`);
      expect(loaded[1]).toBe(updated[11]);
      expect(loaded[2]).toBe(updated[9]);

      await unlink(doc2);
      let tickFresh = 0;
      const fresh = responsesOf(
        await runReplSession(new SearchEngine({ clock: () => (tickFresh += 1) }), [
          `index ${corpus.dirPath}`,
          'stats',
          query,
          'exit',
        ]),
      );

      expect(fresh[0]).toContain('Indexed 3 documents, 7 unique terms (1.0 ms)\n');
      expect(fresh[1]).toBe(updated[11]);
      expect(fresh[2]).toBe(updated[9]);
      expect(fresh[2]).toContain(`${doc1} score=`);
      expect(fresh[2]).toContain(`${doc4} score=`);
    } finally {
      await corpus.cleanup();
    }
  });

  test('incremental update errors: add, delete and merge before indexing, usage errors, a missing path, a folder without .txt files and an unsupported file', async () => {
    const corpus = await createDiskCorpus({
      'base/a.txt': 'people enjoy search',
      'empty/notes.md': 'ignored markdown file',
      'readme.md': 'ignored markdown file',
    });
    const baseDir = join(corpus.dirPath, 'base');
    const docA = join(baseDir, 'a.txt');
    const emptyDir = join(corpus.dirPath, 'empty');
    const emptyNotes = join(emptyDir, 'notes.md');
    const readme = join(corpus.dirPath, 'readme.md');
    const missing = join(corpus.dirPath, 'missing.txt');

    try {
      let tick = 0;
      const engine = new SearchEngine({ clock: () => (tick += 1) });
      const output = await runReplSession(engine, [
        `add ${baseDir}`,
        `delete ${docA}`,
        'merge',
        'add',
        'delete',
        'merge now',
        `index ${baseDir}`,
        `add ${missing}`,
        `add ${emptyDir}`,
        `add ${readme}`,
        `delete ${missing}`,
        'merge',
        'stats',
        'search people',
        'exit',
      ]);
      const responses = responsesOf(output);

      expect(responses.slice(0, 12)).toStrictEqual([
        NOT_INITIALIZED,
        NOT_INITIALIZED,
        NOT_INITIALIZED,
        'Usage: add <path>\n',
        'Usage: delete <source>\n',
        'Usage: merge\n',
        'Indexed 1 document, 3 unique terms (1.0 ms)\n',
        `Error: Path "${missing}" does not exist\n`,
        `Warning: skipped ${emptyNotes}: ${UNSUPPORTED}\n` +
          'Added 0 documents; the index has 1 document, 3 unique terms (1.0 ms)\n',
        `Warning: skipped ${readme}: ${UNSUPPORTED}\n` +
          'Added 0 documents; the index has 1 document, 3 unique terms (1.0 ms)\n',
        `Document "${missing}" is not in the index\n`,
        'Merged into 1 segment: 1 document, 3 unique terms (1.0 ms)\n',
      ]);
      expect(responses[12]).toMatch(
        /^Documents: 1\nUnique terms: 3\nIndex size: \d+ bytes\nSegments: 1\nDeleted documents: 0\n$/,
      );
      expect(responses[13]).toBe(`Found 1 document in 1.0 ms\n1. ${docA} score=0.29\n"people" - position 1\n`);
      expect(output.endsWith('> \nExiting...\n')).toBe(true);
    } finally {
      await corpus.cleanup();
    }
  });

  test('dynamic pruning workflow: an OR of a rare and a frequent word scores fewer documents than it finds, before and after delete, merge, save and load', async () => {
    const files: Record<string, string> = {
      'doc01.txt': 'pillow soup',
      'doc02.txt': 'pillow soup',
    };
    for (let i = 3; i <= 10; i += 1) {
      files[`doc${String(i).padStart(2, '0')}.txt`] = 'soup warm';
    }
    const corpus = await createDiskCorpus(files);
    const doc = (name: string): string => join(corpus.dirPath, `${name}.txt`);
    const indexFile = join(corpus.dirPath, 'pruned.bin');

    // all documents have length 2, so the length norm is 1 and each score is a sum of idf values
    // 10 documents: idf(pillow)+idf(soup) = 1.53, idf(soup)+idf(warm) = 0.30
    // after deleting doc10 (9 documents): 1.44 and 0.34
    // the top 2 are doc01 and doc02; then soup alone cannot reach the threshold
    const orResult = (documentCount: number, score: string): string =>
      `Found ${documentCount} documents in 1.0 ms\n` +
      `Scored 2 of ${documentCount} matching documents\n` +
      `1. ${doc('doc01')} score=${score}\n"pillow" - position 1\n"soup" - position 2\n` +
      `2. ${doc('doc02')} score=${score}\n"pillow" - position 1\n"soup" - position 2\n`;
    const andResult = (documentCount: number, score: string): string =>
      `Found ${documentCount} documents in 1.0 ms\n` +
      `1. ${doc('doc03')} score=${score}\n"soup" - position 1\n"warm" - position 2\n` +
      `2. ${doc('doc04')} score=${score}\n"soup" - position 1\n"warm" - position 2\n`;

    try {
      let tick = 0;
      const engine = new SearchEngine({ defaultTopK: 2, clock: () => (tick += 1) });
      const responses = responsesOf(
        await runReplSession(engine, [
          `index ${corpus.dirPath}`,
          'search pillow OR soup',
          'search soup AND warm',
          `delete ${doc('doc10')}`,
          'search pillow OR soup',
          'search soup AND warm',
          'merge',
          'search pillow OR soup',
          `save ${indexFile}`,
          'exit',
        ]),
      );

      expect(responses.slice(0, 9)).toStrictEqual([
        'Indexed 10 documents, 3 unique terms (1.0 ms)\n',
        orResult(10, '1.53'),
        andResult(8, '0.30'),
        `Deleted ${doc('doc10')}\n`,
        orResult(9, '1.44'),
        andResult(7, '0.34'),
        'Merged into 1 segment: 9 documents, 3 unique terms (1.0 ms)\n',
        orResult(9, '1.44'),
        `Saved to ${indexFile}\n`,
      ]);

      let tickLoaded = 0;
      const loaded = responsesOf(
        await runReplSession(new SearchEngine({ defaultTopK: 2, clock: () => (tickLoaded += 1) }), [
          `load ${indexFile}`,
          'search pillow OR soup',
          'search soup AND warm',
          'exit',
        ]),
      );

      expect(loaded.slice(0, 3)).toStrictEqual([
        `Loaded 9 documents, 3 unique terms from ${indexFile} (1.0 ms)\n`,
        orResult(9, '1.44'),
        andResult(7, '0.34'),
      ]);

      let tickExhaustive = 0;
      const exhaustive = responsesOf(
        await runReplSession(
          new SearchEngine({
            defaultTopK: 2,
            pruning: { strategy: 'exhaustive' },
            clock: () => (tickExhaustive += 1),
          }),
          [`load ${indexFile}`, 'search pillow OR soup', 'exit'],
        ),
      );

      expect(exhaustive[1]).toBe(orResult(9, '1.44').replace('Scored 2 of 9 matching documents\n', ''));
    } finally {
      await corpus.cleanup();
    }
  });
});
