import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import translations from '../../l10n/translations.json';

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));

/** All message ids passed to `$gettext` or `$ngettext` (English, the source language). */
function messageIds(dir: string): {single: Set<string>; plural: Set<string>} {
  const single = new Set<string>();
  const plural = new Set<string>();
  for (const entry of readdirSync(dir, {withFileTypes: true, recursive: true})) {
    if (!entry.isFile() || !/\.(ts|vue)$/.test(entry.name)) continue;
    const source = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    for (const match of source.matchAll(/\$(n?)gettext\(\s*'((?:[^'\\]|\\.)*)'/g)) {
      const id = match[2].replace(/\\'/g, "'");
      (match[1] ? plural : single).add(id);
    }
  }
  return {single, plural};
}

describe('translations', () => {
  const {single, plural} = messageIds(srcDir);
  const ids = new Set([...single, ...plural]);
  const german: Record<string, string | string[]> = translations.de;

  it('finds the texts of the interface', () => {
    expect(ids).toContain('Chat');
  });

  it('has a German text for every text of the interface', () => {
    const missing = [...single].filter((id) => {
      const translation = german[id];
      return typeof translation !== 'string' || translation.length === 0;
    });
    missing.push(
      ...[...plural].filter((id) => {
        const translation = german[id];
        return (
          !Array.isArray(translation) ||
          translation.length !== 2 ||
          translation.some((text) => typeof text !== 'string' || text.length === 0)
        );
      }),
    );
    expect(missing).toEqual([]);
  });

  it('has no German text that is not used any more', () => {
    const unused = Object.keys(german).filter((id) => !ids.has(id));
    expect(unused).toEqual([]);
  });
});
