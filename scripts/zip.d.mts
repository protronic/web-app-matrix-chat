export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface CreateZipOptions {
  prefix: string;
}

export interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  modTime: number;
  modDate: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

export interface ReadZipEntry extends ZipEntry {
  data: Buffer;
}

export interface ReleaseVerification {
  entrypoint: string;
  entryCount: number;
}

export function createZip(
  entries: readonly ZipEntryInput[],
  options: CreateZipOptions,
): Buffer;

export function readCentralDirectory(archive: Uint8Array): ZipEntry[];

export function readZip(archive: Uint8Array): ReadZipEntry[];

export function verifyReleaseEntries(
  entries: readonly ReadZipEntry[],
  options: {appId: string; files: ReadonlyMap<string, Uint8Array>},
): ReleaseVerification;
