import {basename, dirname, join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {
  cleanModuleId,
  collectBundledPackages,
  findPackageRoot,
  parseThirdPartyLicenses,
  renderThirdPartyLicenses,
  type BundledPackage,
  type LicenseFileAccess,
} from '../../third-party-licenses';

function fileFixture() {
  const contents = new Map<string, string>();
  const directories = new Set<string>(['/']);
  const addFile = (path: string, content: string): void => {
    contents.set(path, content);
    let current = dirname(path);
    while (true) {
      directories.add(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  };
  const files: LicenseFileAccess = {
    exists: (path) => contents.has(path) || directories.has(path),
    read: (path) => {
      const content = contents.get(path);
      if (content === undefined) throw new Error(`Missing fake file: ${path}`);
      return content;
    },
    listFiles: (path) =>
      [...contents.keys()]
        .filter((candidate) => dirname(candidate) === path)
        .map((candidate) => basename(candidate)),
    isDirectory: (path) => directories.has(path),
  };
  return {addFile, files};
}

function addPackage(
  fixture: ReturnType<typeof fileFixture>,
  root: string,
  manifest: Record<string, unknown>,
  licenses: Record<string, string> = {LICENSE: 'MIT License\n'},
): void {
  fixture.addFile(join(root, 'package.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(licenses)) {
    fixture.addFile(join(root, name), text);
  }
}

describe('cleanModuleId', () => {
  it('removes null bytes, the /@fs/ prefix, queries and fragments', () => {
    const path =
      '/home/runner/app/node_modules/.pnpm/@scope+pkg@1.2.3/node_modules/@scope/pkg/dist/index.js';
    expect(cleanModuleId(`\0/@fs/${path}?commonjs-proxy`)).toBe(path);
    expect(cleanModuleId(`${path}?v=1#fragment`)).toBe(path);
  });

  it('decodes escaped path characters and preserves literal invalid percent sequences', () => {
    expect(cleanModuleId('/@fs/home/app/node_modules/%40scope/pkg/index.js')).toBe(
      '/home/app/node_modules/@scope/pkg/index.js',
    );
    expect(cleanModuleId('/tmp/100%.js?raw')).toBe('/tmp/100%.js');
  });
});

describe('collectBundledPackages', () => {
  it('finds scoped packages in pnpm paths and skips nested format-only manifests', () => {
    const fixture = fileFixture();
    const root =
      '/repo/node_modules/.pnpm/@scope+pkg@1.2.3/node_modules/@scope/pkg';
    addPackage(fixture, root, {
      name: '@scope/pkg',
      version: '1.2.3',
      license: 'MIT',
      repository: {url: 'git+https://github.com/acme/pkg.git'},
    });
    fixture.addFile(join(root, 'dist/package.json'), '{"type":"module"}');
    const modulePath = join(root, 'dist/index.js');

    expect(findPackageRoot(modulePath, fixture.files)).toBe(root);
    expect(
      collectBundledPackages([`\0/@fs/${modulePath}?commonjs-proxy`], fixture.files),
    ).toEqual([
      {
        name: '@scope/pkg',
        version: '1.2.3',
        license: 'MIT',
        source: 'https://github.com/acme/pkg.git',
        texts: [{fileName: 'LICENSE', text: 'MIT License\n'}],
      },
    ]);
  });

  it('deduplicates by name and version and sorts by name then version', () => {
    const fixture = fileFixture();
    const roots = {
      scoped: '/repo/node_modules/.pnpm/@scope+a@2.0.0/node_modules/@scope/a',
      a1: '/repo/node_modules/.pnpm/a@1.0.0/node_modules/a',
      a2: '/repo/node_modules/.pnpm/a@2.0.0/node_modules/a',
      z: '/repo/node_modules/z',
    };
    addPackage(fixture, roots.scoped, {name: '@scope/a', version: '2.0.0'});
    addPackage(fixture, roots.a1, {name: 'a', version: '1.0.0'});
    addPackage(fixture, roots.a2, {name: 'a', version: '2.0.0'});
    addPackage(fixture, roots.z, {name: 'z', version: '1.0.0'});

    const packages = collectBundledPackages(
      [
        join(roots.z, 'index.js'),
        join(roots.a2, 'index.js'),
        join(roots.a1, 'index.js?one'),
        join(roots.a1, 'other.js?two'),
        join(roots.scoped, 'index.js'),
        join(roots.z, 'index.js'),
      ],
      fixture.files,
    );
    expect(packages.map((pkg) => `${pkg.name}@${pkg.version}`)).toEqual([
      '@scope/a@2.0.0',
      'a@1.0.0',
      'a@2.0.0',
      'z@1.0.0',
    ]);
  });

  it('ignores application modules, virtual modules and Module Federation host wrappers', () => {
    const fixture = fileFixture();
    expect(
      collectBundledPackages(
        [
          '/repo/src/index.ts',
          '\0virtual:vue',
          '/repo/node_modules/__mf__virtual/vue/index.js',
        ],
        fixture.files,
      ),
    ).toEqual([]);
  });

  it('uses NOASSERTION and the npm address when license and repository are absent', () => {
    const fixture = fileFixture();
    const root = '/repo/node_modules/plain';
    addPackage(
      fixture,
      root,
      {name: 'plain', version: '1.0.0'},
      {'NOTICE.md': 'Notice text\n', COPYING: 'Copying text\n'},
    );

    expect(collectBundledPackages([join(root, 'index.js')], fixture.files)).toEqual([
      {
        name: 'plain',
        version: '1.0.0',
        license: 'NOASSERTION',
        source: 'https://www.npmjs.com/package/plain',
        texts: [
          {fileName: 'COPYING', text: 'Copying text\n'},
          {fileName: 'NOTICE.md', text: 'Notice text\n'},
        ],
      },
    ]);
  });

  it('throws when a bundled package has no license file', () => {
    const fixture = fileFixture();
    const root = '/repo/node_modules/no-license';
    addPackage(fixture, root, {name: 'no-license', version: '1.0.0'}, {});

    expect(() => collectBundledPackages([join(root, 'index.js')], fixture.files)).toThrow(
      /no-license@1\.0\.0 is bundled but has no LICENSE\/LICENCE\/COPYING\/NOTICE file/,
    );
  });

  it('throws when a license file is empty', () => {
    const fixture = fileFixture();
    const root = '/repo/node_modules/empty-license';
    addPackage(
      fixture,
      root,
      {name: 'empty-license', version: '1.0.0'},
      {LICENSE: ' \n'},
    );

    expect(() => collectBundledPackages([join(root, 'index.js')], fixture.files)).toThrow(
      /Empty license text for empty-license@1\.0\.0/,
    );
  });

  it('does not mistake the application manifest for a bundled package', () => {
    const fixture = fileFixture();
    addPackage(fixture, '/repo', {name: 'application', version: '1.0.0'});

    expect(() =>
      collectBundledPackages(['/repo/node_modules/index.js'], fixture.files),
    ).toThrow(/Cannot find package\.json above bundled module/);
  });
});

describe('license file rendering and parsing', () => {
  const packages: BundledPackage[] = [
    {
      name: 'z-package',
      version: '1.0.0',
      license: 'MIT',
      source: 'https://github.com/acme/z-package',
      texts: [{fileName: 'LICENSE', text: 'Z package license\n'}],
    },
    {
      name: '@scope/a-package',
      version: '2.0.0',
      license: 'NOASSERTION',
      source: 'https://www.npmjs.com/package/@scope/a-package',
      texts: [
        {fileName: 'COPYING', text: 'A package copying text\n'},
        {fileName: 'NOTICE', text: 'A package notice\n'},
      ],
    },
  ];

  it('renders a deterministic Bundled packages section and complete entries', () => {
    const rendered = renderThirdPartyLicenses(packages);
    expect(rendered).toContain(
      'Bundled packages (2):\n- @scope/a-package@2.0.0\n- z-package@1.0.0\n',
    );
    expect(rendered).toContain(
      'Package: @scope/a-package\n' +
        'Version: 2.0.0\n' +
        'License: NOASSERTION\n' +
        'Source: https://www.npmjs.com/package/@scope/a-package\n',
    );
    expect(rendered).toContain('--- COPYING ---\n\nA package copying text\n');
    expect(rendered).toContain('--- NOTICE ---\n\nA package notice\n');
    expect(renderThirdPartyLicenses([...packages].reverse())).toBe(rendered);

    const parsed = parseThirdPartyLicenses(rendered);
    expect(parsed.declaredCount).toBe(2);
    expect(parsed.listedPackages).toEqual(['@scope/a-package@2.0.0', 'z-package@1.0.0']);
    expect(parsed.entries.map((entry) => `${entry.name}@${entry.version}`)).toEqual(
      parsed.listedPackages,
    );
    expect(parsed.entries[0]?.text).toContain('A package copying text');
  });

  it('rejects a listed package without an entry', () => {
    const rendered = renderThirdPartyLicenses(packages)
      .replace('Bundled packages (2):', 'Bundled packages (1):')
      .replace('- z-package@1.0.0\n', '');
    expect(() => parseThirdPartyLicenses(rendered)).toThrow(
      /Package entry is missing from the list: z-package@1\.0\.0/,
    );
  });

  it('rejects duplicate list entries', () => {
    const rendered = renderThirdPartyLicenses(packages).replace(
      '- z-package@1.0.0\n',
      '- z-package@1.0.0\n- z-package@1.0.0\n',
    );
    expect(() => parseThirdPartyLicenses(rendered)).toThrow(
      /Duplicate package in Bundled packages list: z-package@1\.0\.0/,
    );
  });

  it('rejects incomplete metadata and empty license texts', () => {
    const rendered = renderThirdPartyLicenses(packages);
    expect(() => parseThirdPartyLicenses(rendered.replace('License: MIT\n', ''))).toThrow(
      /has no valid license line/,
    );
    expect(() => parseThirdPartyLicenses(rendered.replace('Z package license', ''))).toThrow(
      /Entry z-package has an empty license text/,
    );
  });
});
