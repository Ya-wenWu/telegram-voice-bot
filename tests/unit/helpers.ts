import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface Corpus {
  benign: string[];
  attack: string[];
  known_miss: string[];
}

/** Hand-written, realistic utterances shared by the Python and Node suites (no real people). */
export function loadCorpus(): Corpus {
  const file = path.join(here, '..', '..', 'telegram-voice-bot', 'tests', 'fixtures', 'corpus.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Corpus;
}

/**
 * Secret-shaped strings are assembled at runtime so no secret-looking literal sits in the repo
 * (secret scanners would flag it). Shapes follow the real formats; none is a live credential.
 */
export const fakeSecrets = {
  googleApiKey: () => 'AIza' + 'Sy' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'.slice(0, 33),
  githubToken: () => 'ghp' + '_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'.slice(0, 36),
  openaiKey: () => 'sk' + '-' + 'proj' + '-' + 'Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe',
  telegramToken: () => '123456789' + ':' + 'AAH' + 'x1y2z3A4b5C6d7E8f9G0h1I2j3K4l5M6n7O',
};
