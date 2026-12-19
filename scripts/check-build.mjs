// Checks the build in dist/web (run by `pnpm run build`):
// - matrix-js-sdk is in a chunk of its own that is only loaded with `import()`
//   from lazy chat chunks, never from the initial OpenCloud page;
// - the header extension and the SDK-free background sync are in the initial
//   graph, so they also run while no chat view is open;
// - there is no WebAssembly and no encryption code of the SDK (the rooms are not
//   encrypted, the server refuses encryption);
// - THIRD-PARTY-LICENSES.txt completely and correctly lists the bundled packages.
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
const licenseFileName = 'THIRD-PARTY-LICENSES.txt';
const licenseEntrySeparator = '='.repeat(80);
const licenseMetadataSeparator = '-'.repeat(80);
const cryptoPackage = '@matrix-org/matrix-sdk-crypto-wasm';

const files = readdirSync(dist, {recursive: true, withFileTypes: true})
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));
const name = (file) => relative(dist, file);
const problems = [];
let licensePackageCount = 0;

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

function duplicateLicenseKeys(values) {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

/** Small standalone parser; this .mjs check cannot import the TypeScript helper. */
function parseLicenseFile(text) {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const problems = [];
  const starts = lines.flatMap((line, index) =>
    line === licenseEntrySeparator && lines[index + 1]?.startsWith('Package:') ? [index] : [],
  );
  let declaredCount = 0;
  let hasHeader = false;
  const listed = [];
  const headerIndex = lines.findIndex(
    (line, index) =>
      /^Bundled packages \(\d+\):$/.test(line) &&
      (starts.length === 0 || index < starts[0]),
  );
  if (headerIndex < 0) {
    problems.push('missing "Bundled packages (N):" section');
  } else {
    hasHeader = true;
    declaredCount = Number(lines[headerIndex].match(/\((\d+)\)/)[1]);
    let cursor = headerIndex + 1;
    while (lines[cursor]?.startsWith('- ')) {
      const key = lines[cursor].slice(2).trim();
      if (!key) problems.push(`empty package key in Bundled packages list at line ${cursor + 1}`);
      listed.push(key);
      cursor += 1;
    }
  }

  const entries = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index];
    const end = starts[index + 1] ?? lines.length;
    const entry = {name: '', version: '', license: '', source: '', text: ''};
    const fields = [
      ['name', 'Package: '],
      ['version', 'Version: '],
      ['license', 'License: '],
      ['source', 'Source: '],
    ];
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const [field, prefix] = fields[fieldIndex];
      const line = lines[start + fieldIndex + 1] ?? '';
      if (!line.startsWith(prefix)) {
        problems.push(`entry at line ${start + 1} has no valid ${field} line`);
        continue;
      }
      entry[field] = line.slice(prefix.length).trim();
      if (!entry[field]) problems.push(`entry at line ${start + 1} has an empty ${field}`);
    }
    const label = entry.name || `at line ${start + 1}`;
    if (lines[start + 5] !== licenseMetadataSeparator) {
      problems.push(`entry ${label} has no metadata separator`);
    }
    entry.text = lines.slice(start + 6, end).join('\n');
    if (!entry.text.replace(/^--- [^\n]+ ---$/gm, '').trim()) {
      problems.push(`entry ${label} has an empty license text`);
    }
    if (entry.name && entry.version) entries.push(entry);
  }

  if (hasHeader && declaredCount !== listed.length) {
    problems.push(`Bundled packages declares ${declaredCount}, but its list contains ${listed.length}`);
  }
  if (hasHeader && declaredCount !== entries.length) {
    problems.push(`Bundled packages declares ${declaredCount}, but found ${entries.length} entries`);
  }
  for (const key of duplicateLicenseKeys(listed)) {
    problems.push(`duplicate package in Bundled packages list: ${key}`);
  }
  const entryKeys = entries.map((entry) => `${entry.name}@${entry.version}`);
  for (const key of duplicateLicenseKeys(entryKeys)) problems.push(`duplicate package entry: ${key}`);
  const entryKeySet = new Set(entryKeys);
  const listedSet = new Set(listed);
  for (const key of listedSet) {
    if (!entryKeySet.has(key)) problems.push(`listed package has no entry: ${key}`);
  }
  for (const key of entryKeySet) {
    if (!listedSet.has(key)) problems.push(`package entry is missing from the list: ${key}`);
  }
  return {listed, entries, problems};
}

let licenseText;
try {
  licenseText = readFileSync(join(dist, licenseFileName), 'utf8');
} catch {
  problems.push(`${licenseFileName}: file is missing or unreadable`);
}
if (licenseText !== undefined) {
  if (!licenseText.trim()) {
    problems.push(`${licenseFileName}: file is empty`);
  } else {
    const parsed = parseLicenseFile(licenseText);
    licensePackageCount = parsed.listed.length;
    problems.push(...parsed.problems.map((problem) => `${licenseFileName}: ${problem}`));
    if (licenseText.includes(cryptoPackage)) {
      problems.push(`${licenseFileName}: forbidden package ${cryptoPackage} appears`);
    }

    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    );
    const expectedSdkVersion = manifest.dependencies?.['matrix-js-sdk'];
    const sdkLicense = parsed.entries.find((entry) => entry.name === 'matrix-js-sdk');
    if (!sdkLicense) {
      problems.push(`${licenseFileName}: missing Package: matrix-js-sdk entry`);
    } else {
      if (typeof expectedSdkVersion !== 'string' || !expectedSdkVersion) {
        problems.push('package.json: missing exact matrix-js-sdk dependency version');
      } else if (sdkLicense.version !== expectedSdkVersion) {
        problems.push(
          `${licenseFileName}: matrix-js-sdk version ${sdkLicense.version} does not match ` +
            `package.json dependency ${expectedSdkVersion}`,
        );
      }
      if (
        !/Apache License/i.test(sdkLicense.text) ||
        !/Version 2\.0, January 2004/i.test(sdkLicense.text)
      ) {
        problems.push(
          `${licenseFileName}: matrix-js-sdk entry has no Apache License 2.0 text ` +
            '(expected "Apache License" and "Version 2.0, January 2004")',
        );
      }
    }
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
    `(${backgroundSyncMarkers.join(' + ')}); ${licenseFileName} lists ` +
    `${licensePackageCount} packages.`,
);
