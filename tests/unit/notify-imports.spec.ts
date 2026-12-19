import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function typeScriptFiles(directory: string): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return typeScriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

function imports(source: string): string[] {
  const result: string[] = [];
  for (const pattern of [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]) {
    for (const match of source.matchAll(pattern)) result.push(match[1]);
  }
  return result;
}

function expectSdkFree(path: string): void {
  const source = readFileSync(path, 'utf8');
  for (const specifier of imports(source)) {
    expect(
      specifier === 'vue' ||
        specifier.startsWith('vue/') ||
        specifier.includes('matrix-js-sdk') ||
        /(^|\/)matrix\/(sdk|client)(?:\.ts)?$/.test(specifier),
      `${path} imports forbidden module ${specifier}`,
    ).toBe(false);
  }
}

describe('notification module boundaries', () => {
  it('imports neither Vue, the SDK, nor the SDK-backed matrix client', () => {
    const files = typeScriptFiles(join(root, 'src/notify'));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const file of files) expectSdkFree(file);
  });

  it('keeps the directly used store and authorized fetch SDK-free as well', () => {
    expectSdkFree(join(root, 'src/matrix/store.ts'));
    expectSdkFree(join(root, 'src/matrix/authFetch.ts'));
  });
});
