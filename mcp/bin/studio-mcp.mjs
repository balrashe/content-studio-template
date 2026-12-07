#!/usr/bin/env node
// stdio MCP server. stdout carries protocol only; diagnostics go to stderr and never include secret values.
import {serveStdio} from '../src/server.mjs';
import {missingEnv} from '../src/client.mjs';

const missing = missingEnv();
if (missing.length) process.stderr.write(`studio-mcp: missing ${missing.join(', ')}; tools will return a setup error until set.\n`);
await serveStdio();
