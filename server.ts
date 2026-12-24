import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Loads the pre-bundled ESM server output when built (compatible with Node.js 22
// `node server.ts` strip-only execution without requiring `tsx` or `import type`
// across backend modules). Falls back to source entry when run under `tsx`.
const builtEntry = path.resolve(process.cwd(), 'dist-server', 'entry.mjs');
if (fs.existsSync(builtEntry)) {
  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'production';
  }
  await import(pathToFileURL(builtEntry).href);
} else {
  await import('./src/server/entry.ts');
}
