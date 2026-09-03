import pc from 'picocolors';

export interface Column<T> {
  header: string;
  value: (row: T) => unknown;
}

export interface Output {
  readonly json: boolean;
  /** Prints `data` as JSON when `--json` is on, otherwise runs `pretty`. */
  emit(data: unknown, pretty: () => void): void;
  print(line?: string): void;
  raw(text: string): void;
  table<T>(rows: T[], columns: Column<T>[], emptyMessage?: string): void;
  keyValue(pairs: Array<[string, unknown]>): void;
  success(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  heading(text: string): void;
}

export interface OutputOptions {
  json: boolean;
  write?: (text: string) => void;
  writeErr?: (text: string) => void;
}

function stringify(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

const ANSI_PATTERN = new RegExp(String.fromCharCode(27, 91) + '[0-9;]*m', 'g');

function displayWidth(text: string): number {
  // Strip ANSI so colored cells still line up.
  return text.replace(ANSI_PATTERN, '').length;
}

function pad(text: string, width: number): string {
  const diff = width - displayWidth(text);
  return diff > 0 ? text + ' '.repeat(diff) : text;
}

export function createOutput(options: OutputOptions): Output {
  const write = options.write ?? ((text: string) => process.stdout.write(text));
  const writeErr = options.writeErr ?? ((text: string) => process.stderr.write(text));
  const json = options.json;

  const print = (line = '') => write(`${line}\n`);

  return {
    json,
    emit(data, pretty) {
      if (json) {
        write(`${JSON.stringify(data, null, 2)}\n`);
        return;
      }
      pretty();
    },
    print,
    raw(text) {
      write(text);
    },
    table(rows, columns, emptyMessage = 'Nothing to show.') {
      if (rows.length === 0) {
        print(pc.dim(emptyMessage));
        return;
      }
      const cells = rows.map((row) => columns.map((column) => stringify(column.value(row))));
      const widths = columns.map((column, index) =>
        Math.max(displayWidth(column.header), ...cells.map((row) => displayWidth(row[index] ?? ''))),
      );
      print(
        columns
          .map((column, index) => pc.bold(pad(column.header.toUpperCase(), widths[index] ?? 0)))
          .join('  '),
      );
      for (const row of cells) {
        print(row.map((cell, index) => pad(cell, widths[index] ?? 0)).join('  '));
      }
    },
    keyValue(pairs) {
      const width = Math.max(...pairs.map(([key]) => key.length), 0);
      for (const [key, value] of pairs) {
        print(`${pc.dim(pad(`${key}`, width))}  ${stringify(value)}`);
      }
    },
    success(message) {
      print(`${pc.green('✔')} ${message}`);
    },
    info(message) {
      print(`${pc.cyan('›')} ${message}`);
    },
    warn(message) {
      print(`${pc.yellow('!')} ${message}`);
    },
    error(message) {
      writeErr(`${pc.red('✖')} ${message}\n`);
    },
    heading(text) {
      print(pc.bold(text));
    },
  };
}

export { pc as colors };
