import fs from 'node:fs';
import path from 'node:path';

export interface ServiceMetadata {
  readonly name: string;
  readonly version: string;
}

let cachedMetadata: ServiceMetadata | null = null;

/**
 * Loads service name and version from package.json once and caches the result.
 */
export function getServiceMetadata(): ServiceMetadata {
  if (cachedMetadata) {
    return cachedMetadata;
  }

  const candidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(__dirname, '../../package.json'),
    path.resolve(__dirname, '../../../package.json')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        name?: unknown;
        version?: unknown;
      };
      if (typeof parsed.name === 'string' && typeof parsed.version === 'string') {
        cachedMetadata = { name: parsed.name, version: parsed.version };
        return cachedMetadata;
      }
    }
  }

  throw new Error('Unable to resolve service metadata from package.json');
}
