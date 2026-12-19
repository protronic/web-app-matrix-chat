import {describe, expect, it} from 'vitest';
import {
  FILE_REFERENCE_FIELD,
  fileReferenceContent,
  fileReferenceText,
  isResourceId,
  readFileReference,
  type FileReference,
} from '../../src/files/reference';
import {
  permanentLink,
  recognizePermanentLink,
  referenceFromResource,
} from '../../src/files/permalink';

const base = 'https://cloud.example.org';
const baseWithPath = 'https://cloud.example.org/cloud/';
const id = 'storage$space!opaque-1_.-';
const reference: FileReference = {id, name: 'Report.pdf', kind: 'file'};

const wrap = (value: unknown) => ({
  msgtype: 'm.text',
  body: 'a message',
  [FILE_REFERENCE_FIELD]: value,
});

describe('OpenCloud permanent links', () => {
  it('builds links with root and path base addresses, with or without a slash', () => {
    expect(permanentLink(base, id)).toBe(`${base}/f/${id}`);
    expect(permanentLink(`${base}/`, id)).toBe(`${base}/f/${id}`);
    expect(permanentLink('https://cloud.example.org/cloud', id)).toBe(
      `https://cloud.example.org/cloud/f/${id}`,
    );
    expect(permanentLink(baseWithPath, id)).toBe(
      `https://cloud.example.org/cloud/f/${id}`,
    );
    expect(permanentLink(base, id)).toContain('$');
    expect(permanentLink(base, id)).toContain('!');
    expect(permanentLink(base, 'storage$space!a/b?c#d')).toBe(
      `${base}/f/storage$space!a%2Fb%3Fc%23d`,
    );
    expect(recognizePermanentLink(base, permanentLink(base, 'storage$space!a/b?c#d'))).toBeNull();
  });

  it('recognises only a link on the same origin and exact base path', () => {
    expect(recognizePermanentLink(base, `${base}/f/${id}`)).toBe(id);
    expect(recognizePermanentLink(`${base}/`, `${base}/f/${id}`)).toBe(id);
    expect(recognizePermanentLink(baseWithPath, `${baseWithPath}f/${id}`)).toBe(id);
    expect(recognizePermanentLink('https://cloud.example.org/cloud', `${baseWithPath}f/${id}`)).toBe(
      id,
    );
    expect(recognizePermanentLink(baseWithPath, `${base}/f/${id}`)).toBeNull();
    expect(recognizePermanentLink(baseWithPath, `${base}/cloudship/f/${id}`)).toBeNull();
  });

  it('allows query and fragment, and decodes a safe encoded id', () => {
    expect(recognizePermanentLink(base, `${base}/f/${id}?download=1#details`)).toBe(id);
    expect(recognizePermanentLink(base, `${base}/f/${encodeURIComponent(id)}`)).toBe(id);
  });

  it('rejects foreign, misleading, and non-absolute addresses', () => {
    const href = `${base}/f/${id}`;
    const invalid = [
      `https://evil.example.org/f/${id}`,
      `http://cloud.example.org/f/${id}`,
      `https://cloud.example.org:444/f/${id}`,
      `ftp://cloud.example.org/f/${id}`,
      `https://user@cloud.example.org/f/${id}`,
      `https://cloud.example.org.evil.test/f/${id}`,
      `https://cloud.example.org@evil.test/f/${id}`,
      '/f/' + id,
      'f/' + id,
      `//cloud.example.org/f/${id}`,
      `https:cloud.example.org/f/${id}`,
      'not a URL',
      'https://[bad/f/' + id,
      href.replace('https://', 'https://user:password@'),
    ];
    for (const value of invalid) {
      expect(recognizePermanentLink(base, value), value).toBeNull();
    }
  });

  it('rejects extra path segments and invalid resource ids', () => {
    const invalid = [
      `${base}/f/`,
      `${base}/f/${id}/`,
      `${base}/f/${id}/extra`,
      `${base}/f/${id}//`,
      `${base}/f/not-a-resource`,
      `${base}/f/${id}%20`,
      `${base}/f/${id}%00`,
      `${base}/f/${id}%3F`,
      `${base}/f/${id}%23`,
      `${base}/f/${'a'.repeat(256)}$`,
    ];
    for (const value of invalid) {
      expect(recognizePermanentLink(base, value), value).toBeNull();
    }
  });

  it('rejects encoded slashes and malformed percent encoding', () => {
    const invalid = [
      `${base}/f/storage$space%2Fopaque`,
      `${base}/f/storage$space%2fopaque`,
      `${base}/f/storage$space%5Copaqe`,
      `${base}/f/${id}%`,
      `${base}/f/${id}%2`,
      `${base}/f/${id}%GG`,
      `${base}/f/${id}?bad=%`,
    ];
    for (const value of invalid) {
      expect(recognizePermanentLink(base, value), value).toBeNull();
    }
  });

  it('does not accept paths that the URL parser would normalise', () => {
    const backslash = String.fromCharCode(92);
    const invalid = [
      `${base}/cloud/../f/${id}`,
      `${base}/f/../f/${id}`,
      `${base}/f/%2e%2e/f/${id}`,
      `${base}/f/.%2e/f/${id}`,
      `${baseWithPath}f/./${id}`,
      `${baseWithPath}f/${id}/..`,
      `https://cloud.example.org${backslash}cloud${backslash}f${backslash}${id}`,
      `${base}/f/${id}%5c..`,
      `${base}/f/${id}${String.fromCharCode(0)}`,
      `${base}/f/${id}${String.fromCharCode(1)}`,
      `${base}/f/${id}${String.fromCharCode(0x7f)}`,
    ];
    for (const value of invalid) {
      expect(recognizePermanentLink(baseWithPath, value), value).toBeNull();
      expect(recognizePermanentLink(base, value), value).toBeNull();
    }
  });

  it('returns null for an invalid base address and never throws', () => {
    const href = `${base}/f/${id}`;
    for (const value of ['', 'relative', 'https://[bad', 'https://user@cloud.example.org']) {
      expect(() => recognizePermanentLink(value, href)).not.toThrow();
      expect(recognizePermanentLink(value, href)).toBeNull();
    }
  });
});

describe('file reference content', () => {
  it('writes an m.text body and the custom field without formatted_body', () => {
    const content = fileReferenceContent(reference, base);
    expect(content).toEqual({
      msgtype: 'm.text',
      body: `Report.pdf\n${base}/f/${id}`,
      [FILE_REFERENCE_FIELD]: reference,
    });
    expect(content).not.toHaveProperty('formatted_body');
    expect(content[FILE_REFERENCE_FIELD]).not.toBe(reference);
  });

  it('puts optional text before the name and link, and omits whitespace-only text', () => {
    expect(fileReferenceContent(reference, base, 'Please review').body).toBe(
      `Please review\nReport.pdf\n${base}/f/${id}`,
    );
    expect(fileReferenceContent(reference, base, '  Please review  ').body).toBe(
      `  Please review  \nReport.pdf\n${base}/f/${id}`,
    );
    for (const text of ['', '   ', '\n\t']) {
      expect(fileReferenceContent(reference, base, text).body).toBe(
        `Report.pdf\n${base}/f/${id}`,
      );
    }
  });

  it('recovers text only when the complete name and link suffix is present', () => {
    const link = permanentLink(baseWithPath, id);
    expect(fileReferenceText(`Report.pdf\n${link}`, reference, baseWithPath)).toBe('');
    expect(fileReferenceText(`Please review\nReport.pdf\n${link}`, reference, baseWithPath)).toBe(
      'Please review',
    );
    expect(fileReferenceText('Please review', reference, baseWithPath)).toBe('Please review');
    expect(fileReferenceText(`Report.pdf\n${link}\nextra`, reference, baseWithPath)).toBe(
      `Report.pdf\n${link}\nextra`,
    );
  });

  it('reads a fresh object containing only the three reference fields', () => {
    const field = {...reference, extra: 'not copied'};
    const result = readFileReference(wrap(field));
    expect(result).toEqual(reference);
    expect(result).not.toBe(field);
    expect(Object.keys(result ?? {})).toEqual(['id', 'name', 'kind']);
  });

  it('accepts both kinds and the resource-id boundary', () => {
    expect(readFileReference(wrap({...reference, kind: 'folder'}))?.kind).toBe('folder');
    const longest = `${'a'.repeat(255)}$`;
    expect(isResourceId(longest)).toBe(true);
    expect(readFileReference(wrap({...reference, id: longest}))?.id).toBe(longest);
    expect(isResourceId(`${'a'.repeat(256)}$`)).toBe(false);
    expect(readFileReference(wrap({...reference, id: `${'a'.repeat(256)}$`}))).toBeNull();
  });

  it('rejects malformed content and invalid field values without throwing', () => {
    const invalid: unknown[] = [
      null,
      undefined,
      'text',
      42,
      [],
      {},
      wrap(null),
      wrap([]),
      wrap('reference'),
      wrap({...reference, id: null}),
      wrap({...reference, id: 'no-separator'}),
      wrap({...reference, id: 'storage$space/opaque'}),
      wrap({...reference, id: 'storage$space opaque'}),
      wrap({...reference, id: 'storage$space:opaque'}),
      wrap({...reference, name: ''}),
      wrap({...reference, name: null}),
      wrap({...reference, name: 42}),
      wrap({...reference, name: 'bad\nname'}),
      wrap({...reference, name: 'bad\rname'}),
      wrap({...reference, name: 'bad\tname'}),
      wrap({...reference, name: `bad${String.fromCharCode(0)}name`}),
      wrap({...reference, name: `bad${String.fromCharCode(0x2028)}name`}),
      wrap({...reference, kind: 'directory'}),
      wrap({...reference, kind: null}),
    ];
    for (const value of invalid) {
      expect(() => readFileReference(value)).not.toThrow();
      expect(readFileReference(value)).toBeNull();
    }
  });

  it('truncates overlong names without splitting a surrogate pair', () => {
    const longName = 'a'.repeat(256);
    expect(readFileReference(wrap({...reference, name: longName}))?.name).toBe('a'.repeat(255));

    const withEmoji = `${'a'.repeat(254)}😀tail`;
    const result = readFileReference(wrap({...reference, name: withEmoji}));
    expect(result?.name).toBe('a'.repeat(254));
    expect(result?.name).not.toMatch(/[\uD800-\uDFFF]/);
  });

  it('returns null when an untrusted getter throws', () => {
    const throwingField = Object.defineProperty({}, 'id', {
      get() {
        throw new Error('untrusted getter');
      },
    });
    expect(readFileReference(wrap(throwingField))).toBeNull();

    const throwingContent = Object.defineProperty({}, FILE_REFERENCE_FIELD, {
      get() {
        throw new Error('untrusted getter');
      },
    });
    expect(readFileReference(throwingContent)).toBeNull();
  });
});

describe('references from OpenCloud resources', () => {
  it('uses the resource id when there is no private link', () => {
    expect(referenceFromResource(base, {id, name: 'Report.pdf', isFolder: false})).toEqual(
      reference,
    );
    expect(
      referenceFromResource(base, {id, name: 'Documents', isFolder: true}),
    ).toEqual({id, name: 'Documents', kind: 'folder'});
  });

  it('prefers a checked private link and ignores its query and fragment', () => {
    const otherId = 'storage$other!item';
    const resource = {
      id,
      name: 'Report.pdf',
      isFolder: false,
      privateLink: `${base}/f/${otherId}?download=1#details`,
    };
    expect(referenceFromResource(base, resource)).toEqual({
      id: otherId,
      name: 'Report.pdf',
      kind: 'file',
    });
  });

  it('falls back to the resource id for a foreign or invalid private link', () => {
    for (const privateLink of [
      `https://evil.example.org/f/storage$other!item`,
      `${base}/f/not-a-resource`,
      'not a URL',
    ]) {
      expect(referenceFromResource(base, {...reference, isFolder: false, privateLink})).toEqual(
        reference,
      );
    }
  });

  it('uses a valid private link even when the resource id is invalid', () => {
    const otherId = 'storage$other!item';
    expect(
      referenceFromResource(base, {
        id: 'invalid',
        name: 'Report.pdf',
        isFolder: false,
        privateLink: `${base}/f/${otherId}`,
      }),
    ).toEqual({id: otherId, name: 'Report.pdf', kind: 'file'});
  });

  it('apply the same name and id validation as reading a reference', () => {
    expect(referenceFromResource(base, {id: 'invalid', name: 'Report.pdf', isFolder: false})).toBeNull();
    expect(referenceFromResource(base, {id, name: '', isFolder: false})).toBeNull();
    expect(referenceFromResource(base, {id, name: 'bad\nname', isFolder: false})).toBeNull();
    expect(
      referenceFromResource(base, {id, name: 'a'.repeat(256), isFolder: false})?.name,
    ).toBe('a'.repeat(255));
  });
});
