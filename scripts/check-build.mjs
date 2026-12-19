// Checks the build in dist/web (run by `pnpm run build`):
// - matrix-js-sdk is in a chunk of its own that is only loaded with `import()`
//   from lazy chat chunks, never from the initial OpenCloud page;
// - the header extension and the SDK-free background sync are in the initial
//   graph, so they also run while no chat view is open;
// - there is no WebAssembly and no encryption code of the SDK (the rooms are not
//   encrypted, the server refuses encryption).
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const dist = fileURLToPath(new URL('../dist/web', import.meta.url));
/** Everything but the SDK is small; a chunk above this size has swallowed part of it. */
const maxOtherChunkBytes = 100_000;
/** Names only the encryption of the SDK (Rust crypto, WASM bindings) contains. */
const cryptoMarkers = ['OlmMachine', '__wbg_', 'wasm_bindgen', 'WebAssembly.instantiate'];
/** String literals which minification preserves in the extension id and background poller. */
const headerMarker = 'headerIndicator';
const backgroundSyncMarkers = ['lazy_load_members', '/_matrix/client/v3/sync'];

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
const scriptsByFile = new Map(scripts.map((script) => [script.file, script]));

/** Files evaluated by the entrypoint before any lazy view is opened. */
function initialScripts() {
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  const initial = new Set();
  const visit = (file) => {
    if (initial.has(file)) return;
    const script = scriptsByFile.get(file);
    if (!script) return;
    initial.add(file);
    const imports = script.source.matchAll(/(?:\bfrom\s*|\bimport\s*)[`'"]([^`'"]+\.mjs)[`'"]/g);
    for (const match of imports) visit(resolve(dirname(file), match[1]));
  };
  visit(resolve(dist, manifest.entrypoint));
  // Module Federation exposes the application itself with import() from
  // virtualExposes. OpenCloud loads these chunks to register the app on every page;
  // they are entrypoints too, unlike the lazy views imported by the app chunk.
  for (const script of scripts) {
    if (!/^virtualExposes-[\w-]+\.mjs$/.test(script.base)) continue;
    const exposes = script.source.matchAll(
      /\bimport\s*\(\s*[`'"]([^`'"]+\.mjs)[`'"]\s*\)/g,
    );
    for (const match of exposes) visit(resolve(dirname(script.file), match[1]));
  }
  return initial;
}
const initial = initialScripts();
const initialSource = [...initial]
  .map((file) => scriptsByFile.get(file)?.source ?? '')
  .join('\n');

if (!initialSource.includes(headerMarker)) {
  problems.push(
    `initial chunk graph: missing "${headerMarker}"; ` +
      'the header extension must be registered statically in src/index.ts',
  );
}
const missingBackgroundMarkers = backgroundSyncMarkers.filter(
  (marker) => !initialSource.includes(marker),
);
if (missingBackgroundMarkers.length > 0) {
  const missing = missingBackgroundMarkers.map((marker) => `"${marker}"`).join(', ');
  problems.push(
    'initial chunk graph: background sync from src/notify/backgroundSync.ts is not ' +
      `statically loaded (missing ${missing}); ` +
      'its filter and /sync poller must be reachable without opening a lazy chat view',
  );
}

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
  for (const {file, source} of scripts) {
    if (file === sdk.file || !source.includes(sdk.base)) continue;
    // A shared chunk of the lazy chat view and panel may hold the client. It must
    // still load the SDK with import(), and no initial chunk may refer to it.
    const escaped = sdk.base.replaceAll('.', '\\.');
    const staticImport = new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*)[\`'"][^\`'"]*${escaped}[\`'"]`);
    const dynamicOnly = !staticImport.test(source) && source.includes(`import(\`./${sdk.base}\`)`);
    if (initial.has(file)) problems.push(`${name(file)}: initial chunk refers to ${sdk.base}`);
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
    `(${statSync(sdk.file).size} bytes), loaded with import() from lazy chat chunks only; ` +
    `initial graph contains ${headerMarker} and background sync ` +
    `(${backgroundSyncMarkers.join(' + ')}).`,
);
