import {checkedFileName, isResourceId} from './resourceId';
import {permanentLink} from './permalink';

export {isResourceId} from './resourceId';

export const FILE_REFERENCE_FIELD = 'io.github.protronic.opencloud.file';

export type FileReferenceKind = 'file' | 'folder';
export type FileReference = {id: string; name: string; kind: FileReferenceKind};

/** Content of the m.text message. No formatted_body. */
export type FileReferenceContent = {
  msgtype: 'm.text';
  body: string;
  [FILE_REFERENCE_FIELD]: FileReference;
};

export function fileReferenceContent(
  reference: FileReference,
  baseUrl: string,
  text?: string,
): FileReferenceContent {
  const link = permanentLink(baseUrl, reference.id);
  const body =
    typeof text === 'string' && text.trim() !== ''
      ? `${text}\n${reference.name}\n${link}`
      : `${reference.name}\n${link}`;

  return {
    msgtype: 'm.text',
    body,
    [FILE_REFERENCE_FIELD]: {
      id: reference.id,
      name: reference.name,
      kind: reference.kind,
    },
  };
}

/** Takes the whole (untrusted) content object of a message, returns the checked reference or null. Never throws. */
export function readFileReference(content: unknown): FileReference | null {
  try {
    if (typeof content !== 'object' || content === null || Array.isArray(content)) {
      return null;
    }

    const value = (content as Record<string, unknown>)[FILE_REFERENCE_FIELD];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return null;
    }

    const candidate = value as Record<string, unknown>;
    const id = candidate.id;
    const kind = candidate.kind;
    const name = checkedFileName(candidate.name);
    if (!isResourceId(id) || (kind !== 'file' && kind !== 'folder') || name === null) {
      return null;
    }

    return {id, name, kind};
  } catch {
    return null;
  }
}

/** Recovers the user's text from a body. */
export function fileReferenceText(body: string, reference: FileReference, baseUrl: string): string {
  const suffix = `${reference.name}\n${permanentLink(baseUrl, reference.id)}`;
  if (body === suffix) return '';
  if (body.endsWith(`\n${suffix}`)) return body.slice(0, -(suffix.length + 1));
  return body;
}
