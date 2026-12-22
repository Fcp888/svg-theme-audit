#!/usr/bin/env node
import {run} from './cli.js';
try {process.exitCode=run(process.argv.slice(2))}
catch(error) {
  console.error('svg-theme-audit',error instanceof Error?error.message:String(error));
  process.exitCode=2;
}
