#!/usr/bin/env node
import { LogLevels } from 'consola';
import { ComponentError } from 'tinfra/project';
import { describeError, log, mask } from '../report';
import { main } from './main';

// `--verbose` is taken out once, so that it can stand anywhere.
const argv = process.argv.slice(2);
const args = argv.filter((argument) => argument !== '--verbose');

/** `tinfra test` says 1, 2 or 3; the other commands fail with 1. */
function exitCodeOf(error: unknown): number {
  if (args[0] !== 'test') return 1;
  // What `testProjects` did not mark never reached it: the command line itself is wrong.
  const marked: unknown =
    typeof error === 'object' && error !== null
      ? Object.getOwnPropertyDescriptor(error, Symbol.for('tinfra.exitCode'))?.value
      : undefined;
  return typeof marked === 'number' ? marked : 2;
}

const controller = new AbortController();
function interrupt(): void {
  controller.abort(new Error('Tinfra interrupted'));
}
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
const verbose = args.length < argv.length;
if (verbose) log.level = LogLevels.debug;
try {
  await main(args, controller.signal);
} catch (error) {
  // Stacks only help whoever develops Tinfra or a plugin: they come with --verbose; the causes always show.
  log.error(describeError(error, verbose));
  if (error instanceof ComponentError) {
    for (const match of error.matches ?? []) log.info(mask(`Match: ${match}`));
    log.info(mask(`Hint: ${error.hint}`));
  }
  process.exitCode = controller.signal.aborted ? 130 : exitCodeOf(error);
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
