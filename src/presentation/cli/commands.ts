interface ICommandDefinition {
  readonly argsHint?: string;
  readonly description: string;
}

const COMMANDS = {
  index: {
    argsHint: '<path>',
    description: 'read all .txt files in the folder and its subfolders, index them and display statistics',
  },
  add: {
    argsHint: '<path>',
    description:
      'add a .txt file or all .txt files in the folder and its subfolders without rebuilding the index',
  },
  delete: {
    argsHint: '<source>',
    description: 'delete the document with this source from the index',
  },
  merge: {
    description: 'merge all segments and remove deleted documents',
  },
  search: {
    argsHint: '<query>',
    description: 'execute the query and return the top-K results',
  },
  save: {
    argsHint: '<file>',
    description: 'save the current index to a binary file',
  },
  load: {
    argsHint: '<file>',
    description: 'load the index from a binary file instead of the current one',
  },
  stats: {
    description: 'return the number of documents, terms, segments, deleted documents and the index size',
  },
  help: {
    description: 'show available commands',
  },
  exit: {
    description: 'exit the app',
  },
} as const satisfies Record<string, ICommandDefinition>;

export type CommandName = keyof typeof COMMANDS;

export function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

function formatUsage(name: string, command: ICommandDefinition): string {
  return command.argsHint === undefined ? name : `${name} ${command.argsHint}`;
}

export function getCommandUsage(name: CommandName): string {
  return formatUsage(name, COMMANDS[name]);
}

export function isCommandTakeArgs(name: CommandName): boolean {
  const command: ICommandDefinition = COMMANDS[name];
  return command.argsHint !== undefined;
}

export function formatHelpOutput(): string {
  const rows = Object.entries(COMMANDS).map(([name, command]) => ({
    usage: formatUsage(name, command),
    description: command.description,
  }));
  const maxLength = Math.max(...rows.map((row) => row.usage.length));
  return rows.map((row) => `${row.usage.padEnd(maxLength)}  ${row.description}`).join('\n');
}
