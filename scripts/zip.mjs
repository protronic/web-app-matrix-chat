/**
 * Deterministic ZIP32 writer and reader without filesystem access.
 *
 * Archives contain files only (directory entries are unnecessary), sorted by
 * their UTF-8 names. Names use UTF-8 flag bit 11 and `/` separators. All
 * timestamps are fixed to 1980-01-01 00:00:00 and file modes to Unix 0644.
 * The reader intentionally accepts the non-ZIP64 structures emitted here.
 */

import {TextDecoder} from 'node:util';
import {crc32 as zlibCrc32, deflateRawSync, inflateRawSync} from 'node:zlib';

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;
// Bits 1 and 2 only describe the compression option for deflate.
const SUPPORTED_FLAGS = UTF8_FLAG | 0x0002 | 0x0004;
const VERSION_MADE_BY_UNIX = (3 << 8) | 20;
const FILE_ATTRIBUTES = (0o100644 * 0x10000) >>> 0;
const ZIP32_LIMIT = 0x1_0000_0000;
const MAX_UINT16 = 0xffff;
const MAX_ENTRIES = MAX_UINT16;
const FIXED_DOS_TIME = 0;
const FIXED_DOS_DATE = (1 << 5) | 1;
const utf8Decoder = new TextDecoder('utf-8', {fatal: true});

function asBuffer(value, description) {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${description} must be a Uint8Array.`);
  }
  return Buffer.isBuffer(value)
    ? value
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function invalidArchive(message) {
  return new Error(`Invalid ZIP archive: ${message}`);
}

function verificationError(message) {
  return new Error(`Archive verification failed: ${message}`);
}

function assertZip32Value(value, description) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${description} is not a valid ZIP32 value.`);
  }
  if (value >= ZIP32_LIMIT) {
    throw new Error(`${description} reaches or exceeds 4 GiB; ZIP64 is not supported.`);
  }
}

/** Return a description of an unsafe relative file path, or null if it is safe. */
function relativePathError(path) {
  if (typeof path !== 'string' || path.length === 0) return 'must not be empty';
  if (!path.isWellFormed()) return 'must contain well-formed Unicode';
  if (path.includes('\0')) return 'must not contain NUL';
  if (path.includes('\\')) return 'must use / as the path separator';
  if (path.startsWith('/')) return 'must be relative';
  if (path.endsWith('/')) return 'must name a file, not a directory';
  const segments = path.split('/');
  if (segments.some((segment) => segment.length === 0)) {
    return 'must not contain empty path segments';
  }
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return 'must not contain . or .. path segments';
  }
  return null;
}

function assertRelativePath(path, description) {
  const problem = relativePathError(path);
  if (problem) {
    throw new Error(`${description} ${problem}: ${JSON.stringify(path)}`);
  }
}

/**
 * Create a ZIP32 archive from `{name, data}` entries. Every name is placed
 * below `options.prefix`; the prefix itself is not emitted as a directory entry.
 */
export function createZip(entries, options) {
  if (!Array.isArray(entries)) throw new TypeError('ZIP entries must be an array.');
  if (!options || typeof options.prefix !== 'string') {
    throw new TypeError('createZip requires an options object with a prefix.');
  }
  const {prefix} = options;
  assertRelativePath(prefix, 'ZIP prefix');
  if (entries.length > MAX_ENTRIES) {
    throw new Error(
      `Archive would contain ${entries.length} entries; ZIP32 supports at most ${MAX_ENTRIES}.`,
    );
  }

  const prepared = entries.map((entry, index) => {
    if (!entry || typeof entry.name !== 'string') {
      throw new TypeError(`ZIP entry at index ${index} needs a name.`);
    }
    assertRelativePath(entry.name, `ZIP entry name at index ${index}`);
    const name = `${prefix}/${entry.name}`;
    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length > MAX_UINT16) {
      throw new Error(`Archive entry name exceeds 65535 UTF-8 bytes: ${name}`);
    }
    const data = asBuffer(entry.data, `Data for ${name}`);
    assertZip32Value(data.length, `File ${name}`);
    return {name, nameBytes, data};
  });
  prepared.sort((left, right) => Buffer.compare(left.nameBytes, right.nameBytes));
  for (let index = 1; index < prepared.length; index++) {
    if (prepared[index - 1].nameBytes.equals(prepared[index].nameBytes)) {
      throw new Error(`Duplicate archive entry: ${prepared[index].name}`);
    }
  }

  const localParts = [];
  const centralEntries = [];
  let archiveOffset = 0;
  for (const entry of prepared) {
    assertZip32Value(archiveOffset, `Local header offset for ${entry.name}`);
    const deflated = entry.data.length === 0 ? entry.data : deflateRawSync(entry.data, {level: 9});
    const method = deflated.length < entry.data.length ? 8 : 0;
    const payload = method === 8 ? deflated : entry.data;
    assertZip32Value(payload.length, `Compressed data for ${entry.name}`);
    const checksum = zlibCrc32(entry.data) >>> 0;
    const localSize = 30 + entry.nameBytes.length + payload.length;
    assertZip32Value(archiveOffset + localSize, `Archive data after ${entry.name}`);

    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(method === 8 ? 20 : 10, 4);
    header.writeUInt16LE(UTF8_FLAG, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(FIXED_DOS_TIME, 10);
    header.writeUInt16LE(FIXED_DOS_DATE, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(entry.nameBytes.length, 26);
    header.writeUInt16LE(0, 28);
    localParts.push(header, entry.nameBytes, payload);

    centralEntries.push({
      ...entry,
      method,
      checksum,
      compressedSize: payload.length,
      size: entry.data.length,
      offset: archiveOffset,
    });
    archiveOffset += localSize;
  }

  const centralOffset = archiveOffset;
  const centralSize = centralEntries.reduce(
    (size, entry) => size + 46 + entry.nameBytes.length,
    0,
  );
  assertZip32Value(centralOffset, 'Central directory offset');
  assertZip32Value(centralSize, 'Central directory size');
  const archiveSize = centralOffset + centralSize + 22;
  assertZip32Value(archiveSize, 'Archive size');

  const centralParts = [];
  for (const entry of centralEntries) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(VERSION_MADE_BY_UNIX, 4);
    header.writeUInt16LE(entry.method === 8 ? 20 : 10, 6);
    header.writeUInt16LE(UTF8_FLAG, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(FIXED_DOS_TIME, 12);
    header.writeUInt16LE(FIXED_DOS_DATE, 14);
    header.writeUInt32LE(entry.checksum, 16);
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.nameBytes.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(FILE_ATTRIBUTES, 38);
    header.writeUInt32LE(entry.offset, 42);
    centralParts.push(header, entry.nameBytes);
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(centralEntries.length, 8);
  end.writeUInt16LE(centralEntries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, end], archiveSize);
}

function parseArchive(archive) {
  const buffer = asBuffer(archive, 'ZIP archive');
  if (buffer.length < 22) throw invalidArchive('the end record is truncated.');
  const endOffset = buffer.length - 22;
  if (buffer.readUInt32LE(endOffset) !== END_SIGNATURE) {
    throw invalidArchive('the end record was not found; comments and trailing data are unsupported.');
  }

  const disk = buffer.readUInt16LE(endOffset + 4);
  const centralDisk = buffer.readUInt16LE(endOffset + 6);
  const diskEntries = buffer.readUInt16LE(endOffset + 8);
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const centralSize = buffer.readUInt32LE(endOffset + 12);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  const commentLength = buffer.readUInt16LE(endOffset + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== entryCount || commentLength !== 0) {
    throw invalidArchive('multi-disk archives and archive comments are not supported.');
  }
  if (centralOffset + centralSize !== endOffset) {
    throw invalidArchive('the central directory bounds do not match the end record.');
  }

  const entries = [];
  const names = new Set();
  let offset = centralOffset;
  while (offset < endOffset) {
    if (offset + 46 > endOffset || buffer.readUInt32LE(offset) !== CENTRAL_HEADER_SIGNATURE) {
      throw invalidArchive(`invalid central header at offset ${offset}.`);
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    if (offset + recordLength > endOffset) {
      throw invalidArchive(`truncated central entry at offset ${offset}.`);
    }
    if (!(flags & UTF8_FLAG)) throw invalidArchive('an entry name is not marked as UTF-8.');
    if ((flags & ~SUPPORTED_FLAGS) !== 0) {
      throw invalidArchive(`entry at offset ${offset} uses unsupported flags 0x${flags.toString(16)}.`);
    }
    if (method !== 0 && method !== 8) {
      throw invalidArchive(`entry at offset ${offset} uses unsupported method ${method}.`);
    }
    if (buffer.readUInt16LE(offset + 34) !== 0) {
      throw invalidArchive('multi-disk entries are not supported.');
    }

    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
    let name;
    try {
      name = utf8Decoder.decode(nameBytes);
    } catch {
      throw invalidArchive(`entry at offset ${offset} has an invalid UTF-8 name.`);
    }
    const pathProblem = relativePathError(name);
    if (pathProblem) throw invalidArchive(`entry name ${JSON.stringify(name)} ${pathProblem}.`);
    if (names.has(name)) throw invalidArchive(`duplicate entry ${JSON.stringify(name)}.`);
    names.add(name);

    entries.push({
      name,
      flags,
      method,
      modTime: buffer.readUInt16LE(offset + 12),
      modDate: buffer.readUInt16LE(offset + 14),
      crc32: buffer.readUInt32LE(offset + 16),
      compressedSize: buffer.readUInt32LE(offset + 20),
      size: buffer.readUInt32LE(offset + 24),
      localHeaderOffset: buffer.readUInt32LE(offset + 42),
    });
    offset += recordLength;
  }
  if (entries.length !== entryCount) {
    throw invalidArchive(`the end record announces ${entryCount} entries, found ${entries.length}.`);
  }
  return {buffer, entries, centralOffset};
}

/** Read and validate the central directory without decompressing file data. */
export function readCentralDirectory(archive) {
  return parseArchive(archive).entries;
}

function extractEntry(buffer, entry, centralOffset) {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > centralOffset || buffer.readUInt32LE(offset) !== LOCAL_HEADER_SIGNATURE) {
    throw invalidArchive(`invalid local header for ${JSON.stringify(entry.name)}.`);
  }
  if (
    buffer.readUInt16LE(offset + 6) !== entry.flags ||
    buffer.readUInt16LE(offset + 8) !== entry.method ||
    buffer.readUInt16LE(offset + 10) !== entry.modTime ||
    buffer.readUInt16LE(offset + 12) !== entry.modDate ||
    buffer.readUInt32LE(offset + 14) !== entry.crc32 ||
    buffer.readUInt32LE(offset + 18) !== entry.compressedSize ||
    buffer.readUInt32LE(offset + 22) !== entry.size
  ) {
    throw invalidArchive(`local and central headers differ for ${JSON.stringify(entry.name)}.`);
  }

  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataOffset = offset + 30 + nameLength + extraLength;
  const dataEnd = dataOffset + entry.compressedSize;
  if (dataEnd > centralOffset) {
    throw invalidArchive(`truncated data for ${JSON.stringify(entry.name)}.`);
  }
  const localName = buffer.subarray(offset + 30, offset + 30 + nameLength);
  if (!localName.equals(Buffer.from(entry.name, 'utf8'))) {
    throw invalidArchive(`local and central names differ for ${JSON.stringify(entry.name)}.`);
  }

  const compressed = buffer.subarray(dataOffset, dataEnd);
  let data;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) {
      throw invalidArchive(`stored entry ${JSON.stringify(entry.name)} has inconsistent sizes.`);
    }
    data = Buffer.from(compressed);
  } else {
    try {
      data = inflateRawSync(compressed);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw invalidArchive(`cannot decompress ${JSON.stringify(entry.name)}: ${detail}`);
    }
  }
  if (data.length !== entry.size) {
    throw invalidArchive(`size mismatch for ${JSON.stringify(entry.name)}.`);
  }
  if ((zlibCrc32(data) >>> 0) !== entry.crc32) {
    throw invalidArchive(`CRC mismatch for ${JSON.stringify(entry.name)}.`);
  }
  return {data, start: offset, end: dataEnd};
}

/** Read all entries, decompress them, and verify sizes, local headers and CRCs. */
export function readZip(archive) {
  const {buffer, entries, centralOffset} = parseArchive(archive);
  const extracted = entries.map((entry) => ({
    entry,
    ...extractEntry(buffer, entry, centralOffset),
  }));
  const byOffset = [...extracted].sort((left, right) => left.start - right.start);
  for (let index = 1; index < byOffset.length; index++) {
    if (byOffset[index].start < byOffset[index - 1].end) {
      throw invalidArchive('local file records overlap.');
    }
  }
  return extracted.map(({entry, data}) => ({...entry, data}));
}

function entryData(entry) {
  if (!entry || !(entry.data instanceof Uint8Array)) {
    throw verificationError(`entry ${JSON.stringify(entry?.name)} has no file data.`);
  }
  return asBuffer(entry.data, `Data for ${entry.name}`);
}

/**
 * Verify a release archive against a map of relative source paths and bytes.
 * `entries` must come from readZip, so CRCs have already been checked here too.
 */
export function verifyReleaseEntries(entries, {appId, files} = {}) {
  if (!Array.isArray(entries)) throw new TypeError('Release entries must be an array.');
  if (typeof appId !== 'string' || relativePathError(appId) || appId.includes('/')) {
    throw verificationError('the app id must be one safe path segment.');
  }
  if (!files || !Number.isInteger(files.size) || typeof files[Symbol.iterator] !== 'function') {
    throw new TypeError('Release files must be a ReadonlyMap.');
  }

  const prefix = `${appId}/`;
  const byName = new Map();
  const topLevelFolders = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') {
      throw verificationError('an archive entry has no valid name.');
    }
    if (!entry.name.startsWith(prefix) || entry.name.length === prefix.length) {
      throw verificationError(`${entry.name} is outside ${prefix}.`);
    }
    const relativeName = entry.name.slice(prefix.length);
    const pathProblem = relativePathError(relativeName);
    if (pathProblem) throw verificationError(`entry ${entry.name} ${pathProblem}.`);
    if (byName.has(entry.name)) throw verificationError(`duplicate entry ${entry.name}.`);
    entryData(entry);
    byName.set(entry.name, entry);
    topLevelFolders.add(entry.name.split('/')[0]);
  }
  if (topLevelFolders.size !== 1 || !topLevelFolders.has(appId)) {
    throw verificationError(`expected exactly one top-level folder ${appId}/.`);
  }

  const requiredEntry = (relativeName) => {
    const name = `${prefix}${relativeName}`;
    const entry = byName.get(name);
    if (!entry) throw verificationError(`${name} is missing.`);
    return entry;
  };

  const manifestEntry = requiredEntry('manifest.json');
  requiredEntry('signin-callback.html');
  const licensesEntry = requiredEntry('THIRD-PARTY-LICENSES.txt');
  if (entryData(licensesEntry).length === 0) {
    throw verificationError(`${prefix}THIRD-PARTY-LICENSES.txt is empty.`);
  }

  let manifest;
  try {
    manifest = JSON.parse(entryData(manifestEntry).toString('utf8'));
  } catch {
    throw verificationError(`${prefix}manifest.json is not valid JSON.`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw verificationError(`${prefix}manifest.json does not contain an object.`);
  }
  if (manifest.name !== appId) {
    throw verificationError(
      `${prefix}manifest.json has name ${JSON.stringify(manifest.name)} instead of ${appId}.`,
    );
  }
  const entrypointProblem = relativePathError(manifest.entrypoint);
  if (entrypointProblem) {
    throw verificationError(`manifest.json entrypoint ${entrypointProblem}.`);
  }
  requiredEntry(manifest.entrypoint);

  if (entries.length !== files.size) {
    throw verificationError(
      `entry count ${entries.length} does not match source file count ${files.size}.`,
    );
  }
  for (const [relativeName, sourceValue] of files) {
    const pathProblem = relativePathError(relativeName);
    if (pathProblem) throw verificationError(`source path ${relativeName} ${pathProblem}.`);
    const name = `${prefix}${relativeName}`;
    const archived = byName.get(name);
    if (!archived) throw verificationError(`${name} is missing.`);
    const source = asBuffer(sourceValue, `Source data for ${relativeName}`);
    if (!entryData(archived).equals(source)) {
      throw verificationError(`${name} does not match the source file.`);
    }
  }

  return {entrypoint: manifest.entrypoint, entryCount: entries.length};
}
