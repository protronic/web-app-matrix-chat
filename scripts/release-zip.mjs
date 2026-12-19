/**
 * Package dist/web as dist/matrix-chat-<version>.zip using only Node.js.
 * Run through `pnpm run release:zip`, which builds dist/web first.
 *
 * For an isolated check without touching the repository's dist directory:
 *   node scripts/release-zip.mjs --source /tmp/build-web --output /tmp/matrix-chat.zip
 *
 * The app id is read from src/app.ts and must agree with package.json and the
 * generated manifest. The archive is verified in memory before writing and
 * read back from disk afterwards, including CRCs and source-file comparisons.
 */

import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createZip, readZip, verifyReleaseEntries} from './zip.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const expectedAppId = 'matrix-chat';
const usage = `Usage: node scripts/release-zip.mjs [--source <directory>] [--output <file>]

Defaults:
  --source  ${join(rootDir, 'dist', 'web')}
  --output  ${join(rootDir, 'dist', 'matrix-chat-<version>.zip')}`;

function parseArguments(arguments_) {
  const options = {};
  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index];
    if (argument === '--help' || argument === '-h') return {help: true};
    if (argument !== '--source' && argument !== '--output') {
      throw new Error(`Unknown argument: ${argument}\n${usage}`);
    }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`${argument} needs a path.\n${usage}`);
    }
    options[argument === '--source' ? 'source' : 'output'] = value;
    index++;
  }
  return options;
}

function readJson(path) {
  let source;
  try {
    source = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error instanceof Error ? error.message : error}`);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${error instanceof Error ? error.message : error}`);
  }
}

function readAppId(packageJson) {
  const appSourcePath = join(rootDir, 'src', 'app.ts');
  const appSource = readFileSync(appSourcePath, 'utf8');
  const match = appSource.match(/\bexport\s+const\s+appId\s*=\s*(['"])([^'"]+)\1\s*;?/);
  if (!match) throw new Error(`Cannot read the exported appId from ${appSourcePath}.`);
  const appId = match[2];
  if (appId !== expectedAppId) {
    throw new Error(`Expected app id ${expectedAppId} in src/app.ts, found ${appId}.`);
  }
  if (packageJson.name !== appId) {
    throw new Error(
      `package.json name ${JSON.stringify(packageJson.name)} does not match app id ${appId}.`,
    );
  }
  return appId;
}

function readVersion(packageJson) {
  const {version} = packageJson;
  if (
    typeof version !== 'string' ||
    version.length === 0 ||
    version === '.' ||
    version === '..' ||
    /[/\\\0]/.test(version)
  ) {
    throw new Error('package.json does not contain a valid version for the archive filename.');
  }
  return version;
}

function collectFiles(sourceDir) {
  if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
    throw new Error(`Build output ${sourceDir} is missing; run pnpm run build first.`);
  }
  const files = new Map();
  const visit = (directory, relativeDirectory = '') => {
    const children = readdirSync(directory, {withFileTypes: true}).sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const child of children) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${child.name}` : child.name;
      const path = join(directory, child.name);
      if (child.isDirectory()) {
        visit(path, relativePath);
      } else if (child.isFile()) {
        files.set(relativePath, readFileSync(path));
      } else {
        throw new Error(`Cannot archive unsupported file type: ${path}`);
      }
    }
  };
  visit(sourceDir);
  return files;
}

function requireBuildFile(files, sourceDir, name, nonEmpty = false) {
  const data = files.get(name);
  if (!data || (nonEmpty && data.length === 0)) {
    const problem = !data ? 'is missing' : 'is empty';
    throw new Error(
      `Build output is incomplete: ${join(sourceDir, name)} ${problem}; run pnpm run build first.`,
    );
  }
}

function assertOutputOutsideSource(sourceDir, outputPath) {
  const relation = relative(sourceDir, outputPath);
  const inside =
    relation === '' ||
    (relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation));
  if (inside) throw new Error('The output archive must be outside the source directory.');
}

function run(arguments_) {
  const options = parseArguments(arguments_);
  if (options.help) {
    console.log(usage);
    return;
  }

  const packageJson = readJson(join(rootDir, 'package.json'));
  const appId = readAppId(packageJson);
  const version = readVersion(packageJson);
  const sourceDir = resolve(options.source ?? join(rootDir, 'dist', 'web'));
  const outputPath = resolve(
    options.output ?? join(rootDir, 'dist', `${appId}-${version}.zip`),
  );
  assertOutputOutsideSource(sourceDir, outputPath);

  // Read and validate every input before replacing a previous archive.
  const files = collectFiles(sourceDir);
  requireBuildFile(files, sourceDir, 'manifest.json');
  requireBuildFile(files, sourceDir, 'signin-callback.html');
  requireBuildFile(files, sourceDir, 'THIRD-PARTY-LICENSES.txt', true);
  const archive = createZip(
    [...files].map(([name, data]) => ({name, data})),
    {prefix: appId},
  );
  verifyReleaseEntries(readZip(archive), {appId, files});

  mkdirSync(dirname(outputPath), {recursive: true});
  rmSync(outputPath, {force: true});
  let verification;
  let written;
  let sha256;
  try {
    writeFileSync(outputPath, archive);
    written = readFileSync(outputPath);
    // Verify the bytes on disk, not only the Buffer passed to writeFileSync.
    verification = verifyReleaseEntries(readZip(written), {appId, files});
    sha256 = createHash('sha256').update(written).digest('hex');
  } catch (error) {
    rmSync(outputPath, {force: true});
    throw error;
  }

  console.log(`Archive: ${outputPath}`);
  console.log(`Size: ${written.length} bytes (${(written.length / 1024 / 1024).toFixed(2)} MiB)`);
  console.log(`SHA-256: ${sha256}`);
  console.log(
    `Verified: ${verification.entryCount} files below ${appId}/, entrypoint ${verification.entrypoint}`,
  );
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(`release:zip failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
