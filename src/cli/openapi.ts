import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildOpenApiDocument } from '@commons/modules/openapi/openapi.document.js';

/**
 * Regenerates the committed contract. A test fails if the file on disk and the
 * schemas disagree, so this is the only way they stay in step.
 */
const target = resolve(process.cwd(), 'docs/api/openapi.json');
await mkdir(dirname(target), { recursive: true });
await writeFile(target, `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`, 'utf8');

console.log(`Wrote ${target}`);
