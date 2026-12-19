import {describe, expect, it, vi} from 'vitest';
import {
  addAttachment,
  attachmentFromResource,
  pickAttachment,
  removeAttachment,
  sendAttachments,
  type PickFile,
} from '../../src/files/attach';
import type {FileReference} from '../../src/files/reference';
import type {ShareResourceLike} from '../../src/files/share';
import type {ChatClient} from '../../src/matrix/client';

const baseUrl = 'https://cloud.example.org';
const roomId = '!room:matrix.example.org';
const first: FileReference = {id: 'storage$space!first', name: 'First.pdf', kind: 'file'};
const second: FileReference = {id: 'storage$space!second', name: 'Second.pdf', kind: 'file'};

function resource(reference: FileReference): ShareResourceLike {
  return {id: reference.id, name: reference.name, isFolder: reference.kind === 'folder'};
}

function deferred<T>() {
  let resolve: (value: T | PromiseLike<T>) => void = () => {};
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return {promise, resolve};
}

describe('picker results', () => {
  it('checks the resource and prefers the id of its own permanent private link', () => {
    const picked = {
      ...resource(first),
      id: 'storage$space!fallback',
      privateLink: `${baseUrl}/f/${second.id}`,
    };
    expect(attachmentFromResource(baseUrl, picked)).toEqual({...first, id: second.id});
  });

  it('drops cancellation and invalid resources, but retains a valid folder reference', () => {
    const folder: FileReference = {
      id: 'storage$space!folder',
      name: 'Documents',
      kind: 'folder',
    };
    expect(attachmentFromResource(baseUrl, null)).toBeNull();
    expect(attachmentFromResource(baseUrl, {id: first.id, isFolder: false})).toBeNull();
    expect(attachmentFromResource(baseUrl, resource(folder))).toEqual(folder);
  });

  it('passes the start space to the picker', async () => {
    const pickFile = vi.fn<PickFile>(async () => resource(first));
    await expect(
      pickAttachment(baseUrl, pickFile, {spaceId: 'storage$ABC-123'}),
    ).resolves.toEqual(first);
    expect(pickFile).toHaveBeenCalledWith({spaceId: 'storage$ABC-123'});
  });

  it('turns cancellation, rejection and hostile host properties into no attachment', async () => {
    const cancel = vi.fn<PickFile>(async () => null);
    await expect(pickAttachment(baseUrl, cancel)).resolves.toBeNull();
    expect(cancel.mock.calls).toEqual([[]]);

    const fail = vi.fn<PickFile>(async () => {
      throw new Error('picker failed');
    });
    await expect(pickAttachment(baseUrl, fail)).resolves.toBeNull();

    const hostile = Object.defineProperty({}, 'name', {
      get() {
        throw new Error('hostile getter');
      },
    }) as ShareResourceLike;
    await expect(
      pickAttachment(baseUrl, async () => hostile),
    ).resolves.toBeNull();
  });
});

describe('attachment list', () => {
  it('adds in order, ignores null and does not duplicate a resource id', () => {
    const empty = addAttachment([], null);
    expect(empty).toEqual([]);
    const withFirst = addAttachment(empty, first);
    const withBoth = addAttachment(withFirst, second);
    expect(withBoth).toEqual([first, second]);
    expect(addAttachment(withBoth, {...first, name: 'Renamed.pdf'})).toEqual([first, second]);
    // The input list is not mutated.
    expect(withFirst).toEqual([first]);
  });

  it('removes only the requested resource id', () => {
    expect(removeAttachment([first, second], first.id)).toEqual([second]);
    expect(removeAttachment([first, second], 'storage$space!missing')).toEqual([first, second]);
  });
});

describe('sending attachments', () => {
  it('sends one reference with text and treats white space as no text', async () => {
    const sendFileReference = vi.fn<ChatClient['sendFileReference']>(async () => {});
    const client = {sendFileReference};
    await sendAttachments(client, roomId, 'Please review', [first]);
    await sendAttachments(client, roomId, ' \n\t ', [second]);
    expect(sendFileReference).toHaveBeenNthCalledWith(1, roomId, first, 'Please review');
    expect(sendFileReference).toHaveBeenNthCalledWith(2, roomId, second, undefined);
  });

  it('sends multiple references sequentially with text only on the first', async () => {
    const sendFileReference = vi.fn<ChatClient['sendFileReference']>();
    const firstSend = deferred<void>();
    sendFileReference.mockImplementationOnce(() => firstSend.promise).mockResolvedValue(undefined);
    const pending = sendAttachments({sendFileReference}, roomId, 'Only once', [first, second]);

    expect(sendFileReference).toHaveBeenCalledTimes(1);
    expect(sendFileReference).toHaveBeenNthCalledWith(1, roomId, first, 'Only once');
    firstSend.resolve(undefined);
    await pending;
    expect(sendFileReference).toHaveBeenCalledTimes(2);
    expect(sendFileReference).toHaveBeenNthCalledWith(2, roomId, second, undefined);
  });

  it('continues after a failed reference and never rejects the batch', async () => {
    const sendFileReference = vi.fn<ChatClient['sendFileReference']>();
    sendFileReference
      .mockRejectedValueOnce(new Error('not sent'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('not sent either'));
    await expect(
      sendAttachments({sendFileReference}, roomId, 'First only', [first, second, first]),
    ).resolves.toBeUndefined();
    expect(sendFileReference).toHaveBeenCalledTimes(3);
    expect(sendFileReference).toHaveBeenNthCalledWith(2, roomId, second, undefined);
    expect(sendFileReference).toHaveBeenNthCalledWith(3, roomId, first, undefined);
  });

  it('does nothing for an empty list', async () => {
    const sendFileReference = vi.fn<ChatClient['sendFileReference']>(async () => {});
    await sendAttachments({sendFileReference}, roomId, 'Text', []);
    expect(sendFileReference).not.toHaveBeenCalled();
  });
});
