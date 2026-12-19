import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  createShare,
  emptyShareState,
  shareActionVisible,
  shareReferences,
  shareSpace,
  type Share,
  type ShareActionContext,
  type ShareResourceLike,
  type ShareSpace,
  type ShareState,
} from '../../src/files/share';
import type {FileReference} from '../../src/files/reference';
import type {ChatClient} from '../../src/matrix/client';
import {createStore, type ReadableStore, type Store} from '../../src/matrix/store';
import {emptyChatState, type ChatState, type Invite, type RoomSummary} from '../../src/matrix/types';

const baseUrl = 'https://cloud.example.org';
const alice = '@alice:matrix.example.org';
const roomA = '!a:matrix.example.org';
const roomB = '!b:matrix.example.org';
const spaceRoom = '!space:matrix.example.org';
const projectSpace: ShareSpace = {
  id: 'storage$ABC-123',
  name: 'Project',
  driveType: 'project',
};

const firstReference: FileReference = {
  id: 'storage$space!first',
  name: 'First.pdf',
  kind: 'file',
};
const secondReference: FileReference = {
  id: 'storage$space!second',
  name: 'Second.pdf',
  kind: 'file',
};
const thirdReference: FileReference = {
  id: 'storage$space!third',
  name: 'Third.pdf',
  kind: 'file',
};

function room(id: string): RoomSummary {
  return {id, name: id, lastMessage: null, lastActivity: 0, unreadCount: 0};
}

function invite(roomId: string): Invite {
  return {
    roomId,
    roomName: roomId,
    isSpace: false,
    inviterId: '@bob:matrix.example.org',
    inviterName: 'Bob',
  };
}

function fileResource(): ShareResourceLike {
  return {id: firstReference.id, name: firstReference.name, isFolder: false};
}

function folderResource(): ShareResourceLike {
  return {id: 'storage$space!folder', name: 'Documents', isFolder: true};
}

function actionContext(overrides: Partial<ShareActionContext> = {}): ShareActionContext {
  return {
    space: {id: 'storage$personal', name: 'Personal', driveType: 'personal'},
    resources: [fileResource()],
    hasUser: true,
    configOk: true,
    embedded: false,
    baseUrl,
    ...overrides,
  };
}

function fakeClient(initial: Partial<ChatState> = {}) {
  const state = createStore<ChatState>({...emptyChatState, connection: 'ready', ...initial});
  const resolveAlias = vi.fn<ChatClient['resolveAlias']>(async () => null);
  const ownMembership = vi.fn<ChatClient['ownMembership']>(() => null);
  const sendFileReference = vi.fn<ChatClient['sendFileReference']>(async () => {});
  // Only the methods used by createShare are needed. In particular, there is no
  // stop method: the share must leave ownership of the client with its caller.
  const client = {state, resolveAlias, ownMembership, sendFileReference} as unknown as ChatClient;
  return {client, state, resolveAlias, ownMembership, sendFileReference};
}

function setConnection(state: Store<ChatState>, connection: ChatState['connection']): void {
  state.set({...state.getSnapshot(), connection});
}

function setRooms(state: Store<ChatState>, rooms: RoomSummary[]): void {
  state.set({...state.getSnapshot(), rooms});
}

function deferred<T>() {
  let resolve: (value: T | PromiseLike<T>) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {promise, resolve, reject};
}

const shares: Share[] = [];
afterEach(() => {
  for (const share of shares.splice(0)) share.stop();
});

function openShare(
  client: ChatClient,
  references: readonly FileReference[] = [firstReference],
  space: ShareSpace | null = null,
): Share {
  const share = createShare({client, references, space, ownUserId: alice});
  shares.push(share);
  return share;
}

async function waitFor<T>(
  store: ReadableStore<T>,
  predicate: (snapshot: T) => boolean,
): Promise<T> {
  await vi.waitFor(
    () => {
      expect(predicate(store.getSnapshot())).toBe(true);
    },
    {timeout: 1000, interval: 5},
  );
  return store.getSnapshot();
}

const shareStatus = (share: Share, status: ShareState['status']) =>
  waitFor(share.state, (state) => state.status === status);

describe('share action visibility', () => {
  it('offers files, folders and a valid multi-selection', () => {
    expect(shareActionVisible(actionContext())).toBe(true);
    expect(shareActionVisible(actionContext({resources: [folderResource()]}))).toBe(true);
    expect(
      shareActionVisible(actionContext({resources: [fileResource(), folderResource()]})),
    ).toBe(true);
    // Files inside a project space are eligible; only the project space resource itself is not.
    expect(shareActionVisible(actionContext({space: projectSpace}))).toBe(true);
  });

  it('requires a user, valid configuration, non-embedded mode and a resource', () => {
    expect(shareActionVisible(actionContext({hasUser: false}))).toBe(false);
    expect(shareActionVisible(actionContext({configOk: false}))).toBe(false);
    expect(shareActionVisible(actionContext({embedded: true}))).toBe(false);
    expect(shareActionVisible(actionContext({resources: null}))).toBe(false);
    expect(shareActionVisible(actionContext({resources: []}))).toBe(false);
  });

  it('rejects trash by the presence of ddate, even when its value is undefined', () => {
    expect(
      shareActionVisible(actionContext({resources: [{...fileResource(), ddate: 'yesterday'}]})),
    ).toBe(false);
    expect(
      shareActionVisible(actionContext({resources: [{...fileResource(), ddate: undefined}]})),
    ).toBe(false);
  });

  it('rejects a public link and fails closed for an explicitly public resource without space context', () => {
    expect(
      shareActionVisible(
        actionContext({space: {id: 'public', name: 'Public', driveType: 'public'}}),
      ),
    ).toBe(false);
    expect(shareActionVisible(actionContext({space: null}))).toBe(true);
    expect(
      shareActionVisible(
        actionContext({space: null, resources: [{...fileResource(), driveType: 'public'}]}),
      ),
    ).toBe(false);
  });

  it('rejects the project space itself and every ineligible item in a batch', () => {
    const project = {...folderResource(), type: 'space', driveType: 'project'};
    expect(shareActionVisible(actionContext({resources: [project]}))).toBe(false);
    expect(
      shareActionVisible(actionContext({resources: [fileResource(), project]})),
    ).toBe(false);
  });

  it('rejects a resource without a valid reference instead of dropping it silently', () => {
    const invalid = {id: 'not-a-resource', name: 'Invalid.pdf', isFolder: false};
    expect(shareActionVisible(actionContext({resources: [invalid]}))).toBe(false);
    expect(
      shareActionVisible(actionContext({resources: [fileResource(), invalid]})),
    ).toBe(false);
  });
});

describe('share references and space shape', () => {
  it('keeps valid references in order and drops invalid resources', () => {
    expect(
      shareReferences(baseUrl, [
        fileResource(),
        {id: 'invalid', name: 'Invalid.pdf', isFolder: false},
        folderResource(),
      ]),
    ).toEqual([
      firstReference,
      {id: 'storage$space!folder', name: 'Documents', kind: 'folder'},
    ]);
    expect(shareReferences(baseUrl, [null] as unknown as ShareResourceLike[])).toEqual([]);
  });

  it('prefers the id from a checked private link on our own OpenCloud', () => {
    const fromLink = 'storage$space!from-link';
    expect(
      shareReferences(baseUrl, [
        {
          ...fileResource(),
          privateLink: `${baseUrl}/f/${fromLink}?download=1#details`,
        },
      ]),
    ).toEqual([{...firstReference, id: fromLink}]);
  });

  it('falls back to the resource id for a foreign private link', () => {
    expect(
      shareReferences(baseUrl, [
        {...fileResource(), privateLink: 'https://evil.example.org/f/storage$space!other'},
      ]),
    ).toEqual([firstReference]);
  });

  it('returns a fresh complete space only for usable host data', () => {
    const result = shareSpace(projectSpace);
    expect(result).toEqual(projectSpace);
    expect(result).not.toBe(projectSpace);
    expect(shareSpace(null)).toBeNull();
    expect(shareSpace({})).toBeNull();
    expect(shareSpace({...projectSpace, id: ' '})).toBeNull();
    expect(shareSpace({...projectSpace, name: ''})).toBeNull();
    expect(shareSpace({id: projectSpace.id, name: projectSpace.name})).toBeNull();
  });
});

describe('share connection and room states', () => {
  it('freezes the documented empty state', () => {
    expect(Object.isFrozen(emptyShareState)).toBe(true);
    expect(emptyShareState).toEqual({
      status: 'loading',
      targetRoomId: null,
      spaceRoomId: null,
      sentCount: 0,
      total: 0,
    });
  });

  it('moves through loading, unreachable, no-rooms and choosing as rooms arrive', () => {
    const {client, state} = fakeClient({connection: 'loading'});
    const share = openShare(client, [firstReference, secondReference]);
    expect(share.state.getSnapshot()).toMatchObject({status: 'loading', total: 2});

    setConnection(state, 'unreachable');
    expect(share.state.getSnapshot().status).toBe('unreachable');
    setConnection(state, 'ready');
    expect(share.state.getSnapshot().status).toBe('no-rooms');

    state.set({...state.getSnapshot(), invites: [invite(roomA)]});
    expect(share.state.getSnapshot().status).toBe('no-rooms');
    setRooms(state, [room(roomA)]);
    expect(share.state.getSnapshot().status).toBe('choosing');
    setRooms(state, []);
    expect(share.state.getSnapshot().status).toBe('no-rooms');
  });

  it('uses existing rooms after a later connection interruption', () => {
    const {client, state} = fakeClient({rooms: [room(roomA)]});
    const share = openShare(client);
    expect(share.state.getSnapshot().status).toBe('choosing');
    setConnection(state, 'unreachable');
    expect(share.state.getSnapshot().status).toBe('choosing');
    setConnection(state, 'ready');
    expect(share.state.getSnapshot().status).toBe('choosing');
  });
});

describe('project space preselection', () => {
  it('resolves once and preselects a listed room joined by the user', async () => {
    const {client, state, resolveAlias, ownMembership} = fakeClient({
      rooms: [room(spaceRoom), room(roomA)],
    });
    resolveAlias.mockResolvedValue(spaceRoom);
    ownMembership.mockImplementation((roomId) => (roomId === spaceRoom ? 'join' : null));
    const share = openShare(client, [firstReference], projectSpace);
    expect(share.state.getSnapshot().status).toBe('loading');

    const selected = await shareStatus(share, 'choosing');
    expect(selected).toMatchObject({targetRoomId: spaceRoom, spaceRoomId: spaceRoom});
    expect(resolveAlias).toHaveBeenCalledTimes(1);
    expect(resolveAlias).toHaveBeenCalledWith('#oc-space-abc-123:matrix.example.org');

    setRooms(state, [room(spaceRoom), room(roomA), room(roomB)]);
    setConnection(state, 'unreachable');
    setConnection(state, 'ready');
    expect(resolveAlias).toHaveBeenCalledTimes(1);

    share.selectTarget(roomB);
    setRooms(state, [room(spaceRoom), room(roomA), room(roomB)]);
    expect(share.state.getSnapshot()).toMatchObject({
      targetRoomId: roomB,
      spaceRoomId: spaceRoom,
    });
  });

  it('does not preselect an invitation', async () => {
    const {client, resolveAlias, ownMembership} = fakeClient({
      rooms: [room(roomA)],
      invites: [invite(spaceRoom)],
    });
    resolveAlias.mockResolvedValue(spaceRoom);
    ownMembership.mockReturnValue('invite');
    const share = openShare(client, [firstReference], projectSpace);

    const state = await shareStatus(share, 'choosing');
    expect(state).toMatchObject({targetRoomId: null, spaceRoomId: null});
  });

  it('does not preselect when the alias does not exist', async () => {
    const {client, resolveAlias} = fakeClient({rooms: [room(roomA)]});
    resolveAlias.mockResolvedValue(null);
    const share = openShare(client, [firstReference], projectSpace);

    const state = await shareStatus(share, 'choosing');
    expect(state).toMatchObject({targetRoomId: null, spaceRoomId: null});
    expect(resolveAlias).toHaveBeenCalledTimes(1);
  });

  it('does not preselect a resolved room which is absent from state.rooms', async () => {
    const {client, resolveAlias, ownMembership} = fakeClient({rooms: [room(roomA)]});
    resolveAlias.mockResolvedValue(spaceRoom);
    ownMembership.mockReturnValue('join');
    const share = openShare(client, [firstReference], projectSpace);

    const state = await shareStatus(share, 'choosing');
    expect(state).toMatchObject({targetRoomId: null, spaceRoomId: null});
  });

  it('continues without preselection when alias resolution rejects', async () => {
    const {client, resolveAlias} = fakeClient({rooms: [room(roomA)]});
    resolveAlias.mockRejectedValue(new Error('resolution failed'));
    const share = openShare(client, [firstReference], projectSpace);

    const state = await shareStatus(share, 'choosing');
    expect(state).toMatchObject({
      status: 'choosing',
      targetRoomId: null,
      spaceRoomId: null,
    });
  });

  it('never resolves an alias for a personal space or an invalid project alias', () => {
    const personal = fakeClient({rooms: [room(roomA)]});
    const personalShare = openShare(personal.client, [firstReference], {
      id: 'storage$personal',
      name: 'Personal',
      driveType: 'personal',
    });
    expect(personalShare.state.getSnapshot().status).toBe('choosing');
    expect(personal.resolveAlias).not.toHaveBeenCalled();

    const invalid = fakeClient({rooms: [room(roomA)]});
    const invalidShare = openShare(invalid.client, [firstReference], {
      ...projectSpace,
      id: 'invalid',
    });
    expect(invalidShare.state.getSnapshot().status).toBe('choosing');
    expect(invalid.resolveAlias).not.toHaveBeenCalled();
  });
});

describe('target selection', () => {
  it('accepts only a listed room and resets a target which disappears', () => {
    const {client, state} = fakeClient({rooms: [room(roomA), room(roomB)]});
    const share = openShare(client);
    share.selectTarget('!missing:matrix.example.org');
    expect(share.state.getSnapshot().targetRoomId).toBeNull();

    share.selectTarget(roomA);
    expect(share.state.getSnapshot().targetRoomId).toBe(roomA);
    setRooms(state, [room(roomB)]);
    expect(share.state.getSnapshot()).toMatchObject({
      status: 'choosing',
      targetRoomId: null,
    });

    state.set({...state.getSnapshot(), invites: [invite(roomA)]});
    share.selectTarget(roomA);
    expect(share.state.getSnapshot().targetRoomId).toBeNull();
  });
});

describe('sending and retrying references', () => {
  it('sends sequentially with text only on the first and ignores concurrent actions', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA), room(roomB)]});
    const first = deferred<void>();
    sendFileReference.mockImplementationOnce(() => first.promise).mockResolvedValue(undefined);
    const share = openShare(client, [firstReference, secondReference]);
    share.selectTarget(roomA);

    const pending = share.send('Please review');
    expect(share.state.getSnapshot().status).toBe('sending');
    expect(sendFileReference).toHaveBeenCalledTimes(1);
    expect(sendFileReference).toHaveBeenNthCalledWith(1, roomA, firstReference, 'Please review');

    await share.send('ignored');
    share.selectTarget(roomB);
    expect(sendFileReference).toHaveBeenCalledTimes(1);
    expect(share.state.getSnapshot().targetRoomId).toBe(roomA);

    first.resolve(undefined);
    await pending;
    expect(sendFileReference).toHaveBeenCalledTimes(2);
    expect(sendFileReference).toHaveBeenNthCalledWith(2, roomA, secondReference, undefined);
    expect(share.state.getSnapshot()).toMatchObject({
      status: 'sent',
      targetRoomId: roomA,
      sentCount: 2,
      total: 2,
    });
  });

  it('treats whitespace-only text as no text', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA)]});
    const share = openShare(client);
    share.selectTarget(roomA);
    await share.send(' \n\t ');
    expect(sendFileReference).toHaveBeenCalledWith(roomA, firstReference, undefined);
    expect(share.state.getSnapshot().status).toBe('sent');
  });

  it('never rejects on send failure and retries the first reference with its text', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA)]});
    sendFileReference.mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined);
    const share = openShare(client);
    share.selectTarget(roomA);

    await expect(share.send('First attempt')).resolves.toBeUndefined();
    expect(share.state.getSnapshot()).toMatchObject({status: 'failed', sentCount: 0});
    await expect(share.retry()).resolves.toBeUndefined();

    expect(sendFileReference).toHaveBeenCalledTimes(2);
    expect(sendFileReference).toHaveBeenNthCalledWith(2, roomA, firstReference, 'First attempt');
    expect(share.state.getSnapshot()).toMatchObject({status: 'sent', sentCount: 1});
  });

  it('keeps the partial count and retries only missing references without text', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA)]});
    sendFileReference
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('no'))
      .mockResolvedValue(undefined);
    const share = openShare(client, [firstReference, secondReference, thirdReference]);
    share.selectTarget(roomA);

    await share.send('Only once');
    expect(share.state.getSnapshot()).toMatchObject({status: 'failed', sentCount: 1, total: 3});
    expect(sendFileReference).toHaveBeenCalledTimes(2);

    await share.retry();
    expect(sendFileReference).toHaveBeenCalledTimes(4);
    expect(sendFileReference).toHaveBeenNthCalledWith(3, roomA, secondReference, undefined);
    expect(sendFileReference).toHaveBeenNthCalledWith(4, roomA, thirdReference, undefined);
    expect(share.state.getSnapshot()).toMatchObject({status: 'sent', sentCount: 3, total: 3});
  });

  it('retries missing references at a newly selected target after a partial failure', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA), room(roomB)]});
    sendFileReference
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('no'))
      .mockResolvedValue(undefined);
    const share = openShare(client, [firstReference, secondReference]);
    share.selectTarget(roomA);
    await share.send('Not repeated');
    expect(share.state.getSnapshot().status).toBe('failed');

    share.selectTarget(roomB);
    expect(share.state.getSnapshot()).toMatchObject({status: 'failed', targetRoomId: roomB});
    await share.retry();

    expect(sendFileReference).toHaveBeenCalledTimes(3);
    expect(sendFileReference).toHaveBeenNthCalledWith(3, roomB, secondReference, undefined);
    expect(share.state.getSnapshot()).toMatchObject({
      status: 'sent',
      targetRoomId: roomB,
      sentCount: 2,
    });
  });

  it('does not send without a target or references, and does not retry while choosing', async () => {
    const {client, sendFileReference} = fakeClient({rooms: [room(roomA)]});
    const share = openShare(client);
    await share.send('No target');
    await share.retry();
    expect(sendFileReference).not.toHaveBeenCalled();

    share.selectTarget(roomA);
    const empty = openShare(client, []);
    empty.selectTarget(roomA);
    await empty.send('No references');
    await empty.retry();
    expect(sendFileReference).not.toHaveBeenCalled();
    expect(empty.state.getSnapshot()).toMatchObject({status: 'choosing', sentCount: 0, total: 0});
  });
});

describe('stop', () => {
  it('invalidates a pending send, unsubscribes and never changes state afterwards', async () => {
    const {client, state, sendFileReference} = fakeClient({rooms: [room(roomA), room(roomB)]});
    const pendingSend = deferred<void>();
    sendFileReference.mockReturnValue(pendingSend.promise);
    const share = openShare(client);
    share.selectTarget(roomA);
    const sending = share.send('Text');
    const before = share.state.getSnapshot();

    share.stop();
    pendingSend.reject(new Error('late failure'));
    await expect(sending).resolves.toBeUndefined();
    setRooms(state, [room(roomB)]);
    setConnection(state, 'unreachable');
    share.selectTarget(roomB);
    await share.send('Later');
    await share.retry();

    expect(share.state.getSnapshot()).toBe(before);
    expect(sendFileReference).toHaveBeenCalledTimes(1);
  });

  it('ignores a late alias resolution after stop', async () => {
    const {client, state, resolveAlias, ownMembership} = fakeClient({rooms: [room(spaceRoom)]});
    const resolution = deferred<string | null>();
    resolveAlias.mockReturnValue(resolution.promise);
    ownMembership.mockReturnValue('join');
    const share = openShare(client, [firstReference], projectSpace);
    const before = share.state.getSnapshot();

    share.stop();
    resolution.resolve(spaceRoom);
    await new Promise((resolve) => setTimeout(resolve, 0));
    setRooms(state, [room(spaceRoom), room(roomA)]);

    expect(share.state.getSnapshot()).toBe(before);
    expect(resolveAlias).toHaveBeenCalledTimes(1);
  });
});
