import path from 'path';
import { fileURLToPath } from 'url';

/** Repository root (this file lives at server/domains/compliance/supply-chain/). */
export const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..'
);
