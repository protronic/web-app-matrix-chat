import type {ChatClient} from '../matrix/client';
import {referenceFromResource, type ResourceLike} from './permalink';
import type {FileReference} from './reference';
import type {ShareResourceLike} from './share';

/** Opens the OpenCloud file picker; resolves with the picked resource, null on cancel/close. */
export type PickFile = (options?: {spaceId?: string}) => Promise<ShareResourceLike | null>;

/** The already checked reference which the composer asks its parent for. */
export type PickAttachment = () => Promise<FileReference | null>;

/** Adds one reference, keeping the first occurrence of a resource id. */
export function addAttachment(
  attachments: readonly FileReference[],
  reference: FileReference | null,
): FileReference[] {
  if (reference === null || attachments.some((attachment) => attachment.id === reference.id)) {
    return [...attachments];
  }
  return [...attachments, reference];
}

/** Removes the attachment with this resource id, if present. */
export function removeAttachment(
  attachments: readonly FileReference[],
  resourceId: string,
): FileReference[] {
  return attachments.filter((attachment) => attachment.id !== resourceId);
}

/** Converts one untrusted picker result; cancellation and invalid resources attach nothing. */
export function attachmentFromResource(
  baseUrl: string,
  resource: ShareResourceLike | null,
): FileReference | null {
  if (resource === null) return null;
  // A folder is unexpected from the file picker, but a valid folder reference is
  // already supported by messages and cards, so it is safe to retain it.
  try {
    // The assertion bridges the optional host shape; referenceFromResource checks
    // every property at run time and never trusts a host getter.
    return referenceFromResource(baseUrl, resource as ResourceLike);
  } catch {
    return null;
  }
}

/** Picks and checks one reference. Picker failures and hostile host objects are total. */
export async function pickAttachment(
  baseUrl: string,
  pickFile: PickFile,
  options?: {spaceId?: string},
): Promise<FileReference | null> {
  try {
    const resource = options === undefined ? await pickFile() : await pickFile(options);
    return attachmentFromResource(baseUrl, resource);
  } catch {
    return null;
  }
}

/**
 * Sends one message per reference, sequentially and in list order. The optional
 * text belongs to the first reference only. A failed request keeps its local echo
 * in the client; catching it here lets the remaining references be attempted and
 * keeps the composer's fire-and-forget call free of unhandled rejections.
 */
export async function sendAttachments(
  client: Pick<ChatClient, 'sendFileReference'>,
  roomId: string,
  text: string,
  attachments: readonly FileReference[],
): Promise<void> {
  for (let index = 0; index < attachments.length; index += 1) {
    try {
      await client.sendFileReference(
        roomId,
        attachments[index],
        index === 0 && text.trim() !== '' ? text : undefined,
      );
    } catch {
      // The client shows this failure as "Not sent" with retry and discard.
      // Continue with the other files rather than losing the whole batch.
    }
  }
}
