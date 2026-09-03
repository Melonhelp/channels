import { main } from './cli.js';

export { main, parseArgs, usage } from './cli.js';
export { createServer, SERVER_NAME, SERVER_VERSION } from './server.js';
export { TOOLS, runTool, renderHelp, findTool, isReadOnly } from './registry.js';
export { createApi, type Api, type RequestPlan } from './api.js';
export { searchDocs, DOC_SOURCES } from './docs.js';

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
