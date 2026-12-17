// Checks the build in dist/web (run by `pnpm run build`):
// - matrix-js-sdk is in a chunk of its own that is only loaded with `import()`,
//   and only from the chat view, so the code OpenCloud loads with every page stays small;
// - there is no WebAssembly and no encryption code of the SDK (the rooms are not
//   encrypted, the server refuses encryption).
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const dist = fileURLToPath(new URL('../dist/web', import.meta.url));
/** Everything but the SDK is small; a chunk above this size has swallowed part of it. */
const maxOtherChunkBytes = 100_000;
/** Names only the encryption of the SDK (Rust crypto, WASM bindings) contains. */
const cryptoMarkers = ['OlmMachine', '__wbg_', 'wasm_bindgen', 'WebAssembly.instantiate'];

const files = readdirSync(dist, {recursive: true, withFileTypes: true})
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));
const name = (file) => relative(dist, file);
const problems = [];

for (const file of files) {
  if (/\.wasm$/i.test(file)) problems.push(`${name(file)}: WebAssembly in the build`);
}

const scripts = files
  .filter((file) => /\.m?js$/.test(file))
  .map((file) => ({file, base: file.split('/').pop(), source: readFileSync(file, 'utf8')}));

for (const {file, source} of scripts) {
  for (const marker of cryptoMarkers) {
    if (source.includes(marker)) problems.push(`${name(file)}: encryption code ("${marker}")`);
  }
}

const sdkChunks = scripts.filter(({base}) => /^sdk-[\w-]+\.mjs$/.test(base));
if (sdkChunks.length !== 1) {
  problems.push(`expected one chunk "sdk-*.mjs" with matrix-js-sdk, found ${sdkChunks.length}`);
}

for (const sdk of sdkChunks) {
  for (const {file, base, source} of scripts) {
    if (file === sdk.file || !source.includes(sdk.base)) continue;
    // Only the chat view may know the chunk, and only for `import()` (and its preload list).
    const escaped = sdk.base.replaceAll('.', '\\.');
    const staticImport = new RegExp(`(?:from|import)\\s*[\`'"][^\`'"]*${escaped}[\`'"]`);
    const dynamicOnly = !staticImport.test(source) && source.includes(`import(\`./${sdk.base}\`)`);
    if (!/^ChatView-/.test(base)) problems.push(`${name(file)}: refers to ${sdk.base}`);
    else if (!dynamicOnly) problems.push(`${name(file)}: loads ${sdk.base} not only with import()`);
  }
}

for (const {file, source} of scripts) {
  if (sdkChunks.some((sdk) => sdk.file === file)) continue;
  const size = Buffer.byteLength(source);
  if (size > maxOtherChunkBytes) {
    problems.push(`${name(file)}: ${size} bytes, larger than expected without matrix-js-sdk`);
  }
}

if (problems.length > 0) {
  console.error(`The build does not meet the rules of the app:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const sdk = sdkChunks[0];
console.log(
  `Build checked: no WebAssembly, no encryption code; matrix-js-sdk in ${name(sdk.file)} ` +
    `(${statSync(sdk.file).size} bytes), loaded with import() from the chat view only.`,
);
