import {crc32, inflateRawSync} from 'node:zlib';
import {describe, expect, it} from 'vitest';
import {
  createZip,
  readCentralDirectory,
  readZip,
  verifyReleaseEntries,
  type ZipEntry,
} from '../../scripts/zip.mjs';

const appId = 'matrix-chat';
const empty = Buffer.alloc(0);

function payloadOffset(archive: Buffer, entry: ZipEntry): number {
  const offset = entry.localHeaderOffset;
  return offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
}

function compressedPayload(archive: Buffer, entry: ZipEntry): Buffer {
  const offset = payloadOffset(archive, entry);
  return archive.subarray(offset, offset + entry.compressedSize);
}

function releaseFiles(): Map<string, Buffer> {
  return new Map([
    [
      'manifest.json',
      Buffer.from(
        JSON.stringify({name: appId, entrypoint: 'js/remoteEntry-test.mjs'}),
      ),
    ],
    ['js/remoteEntry-test.mjs', Buffer.from('export const chat = true;\n')],
    ['signin-callback.html', Buffer.from('<!doctype html><title>Sign in</title>\n')],
    ['THIRD-PARTY-LICENSES.txt', Buffer.from('Package: example\nLicense: Apache-2.0\n')],
    ['assets/empty.txt', empty],
  ]);
}

function releaseArchive(
  files: ReadonlyMap<string, Uint8Array>,
  prefix = appId,
): Buffer {
  return createZip(
    [...files].map(([name, data]) => ({name, data})),
    {prefix},
  );
}

function verifyRelease(
  files: Map<string, Buffer>,
  expected: ReadonlyMap<string, Uint8Array> = files,
  prefix = appId,
) {
  return verifyReleaseEntries(readZip(releaseArchive(files, prefix)), {
    appId,
    files: expected,
  });
}

describe('deterministic ZIP32 writer and reader', () => {
  it('round-trips deflated and stored entries and checks their CRCs', () => {
    const repeated = Buffer.from('Matrix chat release\n'.repeat(1000));
    const stored = Buffer.from([0, 1, 2, 3, 255]);
    const archive = createZip(
      [
        {name: 'assets/repeated.txt', data: repeated},
        {name: 'assets/stored.bin', data: stored},
      ],
      {prefix: appId},
    );

    const central = readCentralDirectory(archive);
    const deflated = central.find((entry) => entry.name.endsWith('repeated.txt'))!;
    const raw = central.find((entry) => entry.name.endsWith('stored.bin'))!;
    expect(deflated.method).toBe(8);
    expect(raw.method).toBe(0);
    expect(deflated.crc32).toBe(crc32(repeated) >>> 0);
    expect(raw.crc32).toBe(crc32(stored) >>> 0);
    expect(inflateRawSync(compressedPayload(archive, deflated)).equals(repeated)).toBe(true);
    expect(compressedPayload(archive, raw).equals(stored)).toBe(true);

    const extracted = readZip(archive);
    expect(extracted.find((entry) => entry.name.endsWith('repeated.txt'))!.data.equals(repeated)).toBe(
      true,
    );
    expect(extracted.find((entry) => entry.name.endsWith('stored.bin'))!.data.equals(stored)).toBe(
      true,
    );
  });

  it('supports empty files and UTF-8 names with fixed timestamps', () => {
    const name = 'leer/Grüße-📚.txt';
    const archive = createZip([{name, data: empty}], {prefix: appId});
    const [entry] = readCentralDirectory(archive);

    expect(entry.name).toBe(`${appId}/${name}`);
    expect(entry.flags & 0x0800).toBe(0x0800);
    expect(entry.method).toBe(0);
    expect(entry.size).toBe(0);
    expect(entry.modTime).toBe(0);
    expect(entry.modDate).toBe((1 << 5) | 1);
    expect(readZip(archive)[0].data).toHaveLength(0);
  });

  it('sorts entries and produces identical bytes regardless of input order', () => {
    const entries = [
      {name: 'z.txt', data: Buffer.from('z')},
      {name: 'ä.txt', data: Buffer.from('unicode')},
      {name: 'nested/ü.txt', data: Buffer.from('nested')},
      {name: 'a.txt', data: Buffer.from('a')},
    ];
    const first = createZip(entries, {prefix: appId});
    const second = createZip([...entries].reverse(), {prefix: appId});

    expect(first.equals(second)).toBe(true);
    expect(readCentralDirectory(first).map((entry) => entry.name)).toEqual([
      `${appId}/a.txt`,
      `${appId}/nested/ü.txt`,
      `${appId}/z.txt`,
      `${appId}/ä.txt`,
    ]);
  });

  it('rejects unsafe or duplicate paths and names beyond ZIP32 limits', () => {
    for (const name of ['../escape', '/absolute', 'folder\\file.txt', 'folder//file.txt', 'folder/']) {
      expect(() => createZip([{name, data: empty}], {prefix: appId}), name).toThrow();
    }
    expect(() =>
      createZip(
        [
          {name: 'same.txt', data: Buffer.from('one')},
          {name: 'same.txt', data: Buffer.from('two')},
        ],
        {prefix: appId},
      ),
    ).toThrow(/Duplicate archive entry/);
    expect(() =>
      createZip([{name: 'a'.repeat(65_536), data: empty}], {prefix: appId}),
    ).toThrow(/65535 UTF-8 bytes/);

    const tooMany = Array.from({length: 65_536}, () => ({name: 'file.txt', data: empty}));
    expect(() => createZip(tooMany, {prefix: appId})).toThrow(/at most 65535/);
  });

  it('rejects truncated archives, bad headers and CRC mismatches', () => {
    const archive = createZip([{name: 'plain.txt', data: Buffer.from('plain')}], {
      prefix: appId,
    });
    const [entry] = readCentralDirectory(archive);
    expect(entry.method).toBe(0);

    expect(() => readZip(archive.subarray(0, archive.length - 1))).toThrow(/Invalid ZIP archive/);

    const badEnd = Buffer.from(archive);
    badEnd.writeUInt32LE(0, badEnd.length - 22);
    expect(() => readCentralDirectory(badEnd)).toThrow(/end record/);

    const badLocalHeader = Buffer.from(archive);
    badLocalHeader.writeUInt32LE(0, entry.localHeaderOffset);
    expect(() => readZip(badLocalHeader)).toThrow(/local header/);

    const badCrc = Buffer.from(archive);
    const offset = payloadOffset(badCrc, entry);
    badCrc[offset] = badCrc[offset] ^ 0xff;
    expect(() => readZip(badCrc)).toThrow(/CRC mismatch/);
  });
});

describe('release archive verification', () => {
  it('accepts a complete release and returns its entrypoint and file count', () => {
    const files = releaseFiles();
    expect(verifyRelease(files)).toEqual({
      entrypoint: 'js/remoteEntry-test.mjs',
      entryCount: files.size,
    });
  });

  it('requires the manifest, entrypoint, sign-in callback and licenses', () => {
    for (const name of [
      'manifest.json',
      'js/remoteEntry-test.mjs',
      'signin-callback.html',
      'THIRD-PARTY-LICENSES.txt',
    ]) {
      const files = releaseFiles();
      files.delete(name);
      expect(() => verifyRelease(files), name).toThrow(/is missing/);
    }

    const emptyLicenses = releaseFiles();
    emptyLicenses.set('THIRD-PARTY-LICENSES.txt', empty);
    expect(() => verifyRelease(emptyLicenses)).toThrow(/THIRD-PARTY-LICENSES\.txt is empty/);
  });

  it('rejects another prefix or a manifest for another app', () => {
    const files = releaseFiles();
    expect(() => verifyRelease(files, files, 'another-app')).toThrow(/outside matrix-chat\//);

    const wrongManifest = releaseFiles();
    wrongManifest.set(
      'manifest.json',
      Buffer.from(JSON.stringify({name: 'another-app', entrypoint: 'js/remoteEntry-test.mjs'})),
    );
    expect(() => verifyRelease(wrongManifest)).toThrow(/instead of matrix-chat/);
  });

  it('checks the file count and every archived byte against the source', () => {
    const expected = releaseFiles();
    const withExtra = new Map(expected);
    withExtra.set('extra.txt', Buffer.from('extra'));
    expect(() => verifyRelease(withExtra, expected)).toThrow(/entry count 6.*source file count 5/);

    const changed = new Map(expected);
    changed.set('signin-callback.html', Buffer.from('changed'));
    expect(() => verifyRelease(changed, expected)).toThrow(
      /signin-callback\.html does not match/,
    );
  });
});
