import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));

// These two existing comments document why the Matrix HTML field is not read.
// Keep the allowlist explicit: a new occurrence in code or in another comment fails.
const allowedFormattedBodyComments = new Set([
  'files/reference.ts:/** Content of the m.text message. No formatted_body. */',
  'matrix/messages.ts:/** Plain text; never taken from `formatted_body`. */',
]);

describe('message rendering stays away from HTML APIs', () => {
  it('finds no HTML rendering sinks and no unapproved formatted_body reference in src', () => {
    const problems: string[] = [];
    const files = readdirSync(srcDir, {recursive: true, withFileTypes: true})
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));

    for (const file of files) {
      const name = relative(srcDir, file);
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\b(?:v-html|innerHTML|outerHTML|insertAdjacentHTML)\b/g)) {
        problems.push(`${name}: forbidden HTML API ${match[0]}`);
      }
      for (const [index, line] of source.split('\n').entries()) {
        if (!line.includes('formatted_body')) continue;
        const key = `${name}:${line.trim()}`;
        if (!allowedFormattedBodyComments.has(key)) {
          problems.push(`${name}:${index + 1}: unapproved formatted_body reference`);
        }
      }
    }

    expect(problems).toEqual([]);
  });
});
