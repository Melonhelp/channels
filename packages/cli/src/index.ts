import { CommanderError } from 'commander';
import { ApiError, CliError } from './errors.js';
import { colors } from './output.js';
import { buildProgram } from './program.js';

async function main(): Promise<void> {
  const program = buildProgram();
  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  if (error instanceof CommanderError) {
    process.exit(error.exitCode);
  }
  if (error instanceof ApiError) {
    process.stderr.write(`${colors.red('✖')} ${error.status} ${colors.bold(error.slug)}\n`);
    if (error.detail !== undefined && error.detail !== null) {
      const detail =
        typeof error.detail === 'string' ? error.detail : JSON.stringify(error.detail, null, 2);
      process.stderr.write(`${colors.dim(detail)}\n`);
    }
    if (error.hint) process.stderr.write(`${colors.yellow('→')} ${error.hint}\n`);
    process.exit(error.exitCode);
  }
  if (error instanceof CliError) {
    process.stderr.write(`${colors.red('✖')} ${error.message}\n`);
    if (error.hint) process.stderr.write(`${colors.yellow('→')} ${error.hint}\n`);
    process.exit(error.exitCode);
  }
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${colors.red('✖')} ${message}\n`);
  if (process.env.CHANNELS_DEBUG && error instanceof Error && error.stack) {
    process.stderr.write(`${colors.dim(error.stack)}\n`);
  }
  process.exit(1);
});
