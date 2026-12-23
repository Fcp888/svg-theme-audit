#!/usr/bin/env node
import { formatCliError, run } from './cli.js';
try {process.exitCode=run(process.argv.slice(2))}
catch(error) {
  console.error(`svg-theme-audit: ${formatCliError(error)}`);
  process.exitCode=2;
}
