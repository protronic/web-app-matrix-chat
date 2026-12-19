import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import type {Plugin} from 'vite';

export const THIRD_PARTY_LICENSES_FILE = 'THIRD-PARTY-LICENSES.txt';
export const PACKAGE_SEPARATOR = '='.repeat(80);
const METADATA_SEPARATOR = '-'.repeat(80);
const LICENSE_FILE = /^(?:LICENSE|LICENCE|COPYING|NOTICE)/i;

/** The file operations used by the collector, replaceable in unit tests. */
export interface LicenseFileAccess {
  exists(path: string): boolean;
  read(path: string): string;
  listFiles(path: string): string[];
  isDirectory(path: string): boolean;
}

export interface LicenseText {
  fileName: string;
  text: string;
}

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
  source: string;
  texts: LicenseText[];
}

export interface ParsedLicenseEntry {
  name: string;
  version: string;
  license: string;
  source: string;
  /** The license-file headings and texts following the package metadata. */
  text: string;
}

export interface ParsedLicenseFile {
  declaredCount: number;
  listedPackages: string[];
  entries: ParsedLicenseEntry[];
}

type PackageManifest = {
  name?: unknown;
  version?: unknown;
  license?: unknown;
  repository?: unknown;
};

const nodeFiles: LicenseFileAccess = {
  exists: (path) => existsSync(path),
  read: (path) => readFileSync(path, 'utf8'),
  listFiles: (path) =>
    readdirSync(path, {withFileTypes: true})
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name),
  isDirectory: (path) => statSync(path).isDirectory(),
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePackages(left: BundledPackage, right: BundledPackage): number {
  return compareText(left.name, right.name) || compareText(left.version, right.version);
}

function packageKey(pkg: Pick<BundledPackage, 'name' | 'version'>): string {
  return `${pkg.name}@${pkg.version}`;
}

/** Removes Vite's virtual-module, filesystem and query suffix decorations. */
export function cleanModuleId(id: string): string {
  let path = id
    .replace(/^\0+/, '')
    .replace(/^\/@fs\/+/, '/')
    .split(/[?#]/, 1)[0]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A literal percent sequence is valid in a path and needs no decoding.
  }
  return path;
}

function readManifest(packageDir: string, files: LicenseFileAccess): PackageManifest {
  const path = join(packageDir, 'package.json');
  try {
    const manifest = JSON.parse(files.read(path)) as unknown;
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('the manifest is not an object');
    }
    return manifest as PackageManifest;
  } catch (error) {
    throw new Error(`Cannot read package manifest ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function hasIdentity(manifest: PackageManifest): boolean {
  return (
    typeof manifest.name === 'string' &&
    Boolean(manifest.name.trim()) &&
    typeof manifest.version === 'string' &&
    Boolean(manifest.version.trim())
  );
}

/**
 * Finds the nearest complete package identity above a module. Nested manifests
 * which only select a module format are deliberately skipped. The search stops
 * at node_modules so the application manifest is never mistaken for a package.
 */
export function findPackageRoot(
  modulePath: string,
  files: LicenseFileAccess = nodeFiles,
): string | undefined {
  let current =
    files.exists(modulePath) && files.isDirectory(modulePath) ? modulePath : dirname(modulePath);
  while (true) {
    if (basename(current) === 'node_modules') return undefined;
    const manifestPath = join(current, 'package.json');
    if (files.exists(manifestPath) && hasIdentity(readManifest(current, files))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function licenseName(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    return value.map(licenseName).filter(Boolean).join(' OR ') || undefined;
  }
  if (value && typeof value === 'object') {
    const record = value as {type?: unknown; name?: unknown};
    return licenseName(record.type ?? record.name);
  }
  return undefined;
}

function repositoryName(value: unknown): string | undefined {
  const candidate =
    typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'url' in value
        ? String((value as {url?: unknown}).url ?? '')
        : '';
  if (!candidate.trim()) return undefined;
  const repository = candidate.trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(repository)) return `https://github.com/${repository}`;
  return repository.replace(/^git\+/, '').replace(/^git:\/\//, 'https://');
}

function readLicenseText(
  path: string,
  owner: string,
  files: LicenseFileAccess,
): string {
  if (!files.exists(path)) throw new Error(`Missing license text for ${owner}: ${path}`);
  let text: string;
  try {
    text = files.read(path);
  } catch (error) {
    throw new Error(
      `Cannot read license text for ${owner}: ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!text.trim()) throw new Error(`Empty license text for ${owner}: ${path}`);
  return text;
}

/** Reads identity, source and all license/notice files of one npm package. */
export function readBundledPackage(
  packageDir: string,
  files: LicenseFileAccess = nodeFiles,
): BundledPackage {
  const manifest = readManifest(packageDir, files);
  if (!hasIdentity(manifest)) {
    throw new Error(`Bundled package ${join(packageDir, 'package.json')} has no name or version`);
  }
  const name = (manifest.name as string).trim();
  const version = (manifest.version as string).trim();
  const owner = `${name}@${version}`;
  const licenseFiles = files
    .listFiles(packageDir)
    .filter((fileName) => LICENSE_FILE.test(fileName))
    .sort(compareText);
  if (licenseFiles.length === 0) {
    throw new Error(
      `${owner} is bundled but has no LICENSE/LICENCE/COPYING/NOTICE file in ${packageDir}`,
    );
  }

  return {
    name,
    version,
    license: licenseName(manifest.license) ?? 'NOASSERTION',
    source:
      repositoryName(manifest.repository) ?? `https://www.npmjs.com/package/${name}`,
    texts: licenseFiles.map((fileName) => ({
      fileName,
      text: readLicenseText(join(packageDir, fileName), owner, files),
    })),
  };
}

/** Collects, deduplicates and sorts packages referenced by rendered module ids. */
export function collectBundledPackages(
  moduleIds: Iterable<string>,
  files: LicenseFileAccess = nodeFiles,
): BundledPackage[] {
  const packages = new Map<string, BundledPackage>();
  const problems = new Set<string>();
  const ids = [...new Set(moduleIds)].sort(compareText);

  for (const id of ids) {
    const path = cleanModuleId(id);
    if (!/(?:^|\/)node_modules\//.test(path)) continue;
    // Module Federation's generated host-share wrappers are not npm packages.
    if (/(?:^|\/)node_modules\/__mf__virtual(?:\/|$)/.test(path)) continue;

    try {
      const packageDir = findPackageRoot(path, files);
      if (!packageDir) {
        problems.add(`Cannot find package.json above bundled module ${id}`);
        continue;
      }
      const pkg = readBundledPackage(packageDir, files);
      packages.set(packageKey(pkg), pkg);
    } catch (error) {
      problems.add(error instanceof Error ? error.message : String(error));
    }
  }

  if (problems.size > 0) {
    throw new Error(
      `Third-party license generation failed:\n${[...problems].map((problem) => `- ${problem}`).join('\n')}`,
    );
  }
  return [...packages.values()].sort(comparePackages);
}

/** Renders the stable, machine-checkable inventory followed by full notices. */
export function renderThirdPartyLicenses(packages: BundledPackage[]): string {
  const sorted = [...packages].sort(comparePackages);
  const header = [
    'THIRD-PARTY LICENSE NOTICES',
    '===========================',
    '',
    'This file lists the npm packages whose modules or assets are present in dist/web.',
    'Host-provided packages appear only when their code is actually bundled.',
    '',
    `Bundled packages (${sorted.length}):`,
    ...sorted.map((pkg) => `- ${packageKey(pkg)}`),
  ].join('\n');

  const entries = sorted
    .map((pkg) => {
      const metadata = [
        `Package: ${pkg.name}`,
        `Version: ${pkg.version}`,
        `License: ${pkg.license}`,
        `Source: ${pkg.source}`,
      ].join('\n');
      const texts = pkg.texts
        .map(
          (license) =>
            `--- ${license.fileName} ---\n\n${license.text.trimEnd()}\n`,
        )
        .join('\n');
      return `\n${PACKAGE_SEPARATOR}\n${metadata}\n${METADATA_SEPARATOR}\n${texts}`;
    })
    .join('');
  return `${header}\n${entries}`;
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated];
}

/** Parses and validates the inventory, metadata and package/entry correspondence. */
export function parseThirdPartyLicenses(source: string): ParsedLicenseFile {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const problems: string[] = [];
  const starts = lines.flatMap((line, index) =>
    line === PACKAGE_SEPARATOR && lines[index + 1]?.startsWith('Package:') ? [index] : [],
  );

  let declaredCount = 0;
  const listedPackages: string[] = [];
  const headerIndex = lines.findIndex(
    (line, index) =>
      /^Bundled packages \(\d+\):$/.test(line) &&
      (starts.length === 0 || index < starts[0]!),
  );
  if (headerIndex < 0) {
    problems.push('missing "Bundled packages (N):" section');
  } else {
    declaredCount = Number(lines[headerIndex]!.match(/\((\d+)\)/)![1]);
    let cursor = headerIndex + 1;
    while (lines[cursor]?.startsWith('- ')) {
      const key = lines[cursor]!.slice(2).trim();
      if (!key) problems.push(`Empty package key in Bundled packages list at line ${cursor + 1}`);
      listedPackages.push(key);
      cursor += 1;
    }
  }

  const entries: ParsedLicenseEntry[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]!;
    const end = starts[index + 1] ?? lines.length;
    const values = {name: '', version: '', license: '', source: ''};
    const fields = [
      ['name', 'Package: '],
      ['version', 'Version: '],
      ['license', 'License: '],
      ['source', 'Source: '],
    ] as const;
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const [field, prefix] = fields[fieldIndex]!;
      const line = lines[start + fieldIndex + 1] ?? '';
      if (!line.startsWith(prefix)) {
        problems.push(`Entry at line ${start + 1} has no valid ${field} line`);
        continue;
      }
      values[field] = line.slice(prefix.length).trim();
      if (!values[field]) {
        problems.push(`Entry at line ${start + 1} has an empty ${field}`);
      }
    }
    if (lines[start + 5] !== METADATA_SEPARATOR) {
      problems.push(`Entry ${values.name || `at line ${start + 1}`} has no metadata separator`);
    }
    const text = lines.slice(start + 6, end).join('\n');
    if (!text.replace(/^--- [^\n]+ ---$/gm, '').trim()) {
      problems.push(`Entry ${values.name || `at line ${start + 1}`} has an empty license text`);
    }
    if (values.name && values.version) {
      entries.push({...values, text});
    }
  }

  if (declaredCount !== listedPackages.length) {
    problems.push(
      `Bundled packages declares ${declaredCount}, but its list contains ${listedPackages.length}`,
    );
  }
  if (declaredCount !== entries.length) {
    problems.push(`Bundled packages declares ${declaredCount}, but found ${entries.length} entries`);
  }
  for (const key of duplicates(listedPackages)) {
    problems.push(`Duplicate package in Bundled packages list: ${key}`);
  }
  const entryKeys = entries.map(packageKey);
  for (const key of duplicates(entryKeys)) problems.push(`Duplicate package entry: ${key}`);
  const entryKeySet = new Set(entryKeys);
  const listedSet = new Set(listedPackages);
  for (const key of listedSet) {
    if (!entryKeySet.has(key)) problems.push(`Listed package has no entry: ${key}`);
  }
  for (const key of entryKeySet) {
    if (!listedSet.has(key)) problems.push(`Package entry is missing from the list: ${key}`);
  }

  if (problems.length > 0) {
    throw new Error(`Invalid ${THIRD_PARTY_LICENSES_FILE}:\n- ${problems.join('\n- ')}`);
  }
  return {declaredCount, listedPackages, entries};
}

/** Emits notices for modules and asset origins which really reach the bundle. */
export function thirdPartyLicenses(): Plugin {
  return {
    name: 'matrix-chat:third-party-licenses',
    apply: 'build',
    generateBundle(_outputOptions, bundle) {
      const moduleIds = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          // Keep every reported module, including renderedLength: 0. A
          // conservative extra notice is preferable to a missing one.
          for (const id of Object.keys(output.modules ?? {})) moduleIds.add(id);
          continue;
        }
        const asset = output as typeof output & {
          originalFileNames?: unknown;
          originalFileName?: unknown;
        };
        const originals: unknown[] = Array.isArray(asset.originalFileNames)
          ? [...asset.originalFileNames]
          : [];
        if (typeof asset.originalFileName === 'string') originals.push(asset.originalFileName);
        for (const id of originals) {
          if (typeof id === 'string') moduleIds.add(id);
        }
      }

      const packages = collectBundledPackages(moduleIds);
      this.emitFile({
        type: 'asset',
        fileName: THIRD_PARTY_LICENSES_FILE,
        source: renderThirdPartyLicenses(packages),
      });
    },
  };
}
