import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import translations from '../../l10n/translations.json';

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));

/** All message ids passed to `$gettext('…')` in the sources (English, the source language). */
function messageIds(dir: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of readdirSync(dir, {withFileTypes: true, recursive: true})) {
    if (!entry.isFile() || !/\.(ts|vue)$/.test(entry.name)) continue;
    const source = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    for (const match of source.matchAll(/\$gettext\(\s*'((?:[^'\\]|\\.)*)'/g)) {
      ids.add(match[1].replace(/\\'/g, "'"));
    }
  }
  return ids;
}

describe('translations', () => {
  const ids = messageIds(srcDir);
  const german: Record<string, string> = translations.de;

  it('finds the texts of the interface', () => {
    expect(ids).toContain('Chat');
  });

  it('has a German text for every text of the interface', () => {
    const missing = [...ids].filter((id) => !german[id]);
    expect(missing).toEqual([]);
  });

  it('has no German text that is not used any more', () => {
    const unused = Object.keys(german).filter((id) => !ids.has(id));
    expect(unused).toEqual([]);
  });
});
