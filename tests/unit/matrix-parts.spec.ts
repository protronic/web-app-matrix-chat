import {describe, expect, it, vi} from 'vitest';
import {AuthError} from '../../src/auth/errors';
import {
  FILE_REFERENCE_FIELD,
  fileReferenceContent,
  type FileReference,
} from '../../src/files/reference';
import {createAuthorizedFetch} from '../../src/matrix/authFetch';
import {createMediaLoader, mediaUrl} from '../../src/matrix/media';
import {describeEvent, type RawEvent} from '../../src/matrix/messages';
import {formatRoomMemberNames} from '../../src/matrix/roomName';
import {createStore} from '../../src/matrix/store';
import {createMockHomeserver} from '../mocks/homeserver';

const homeserverUrl = 'https://matrix.example.org';
const reference: FileReference = {
  id: 'storage$ABC-123!file',
  name: 'report.pdf',
  kind: 'file',
};
const bob = '@bob:matrix.example.org';
const carol = '@carol:matrix.example.org';

describe('store', () => {
  it('hands out the snapshot and tells subscribers about changes until they unsubscribe', () => {
    const store = createStore({count: 0});
    const seen: number[] = [];
    const unsubscribe = store.subscribe((snapshot) => seen.push(snapshot.count));
    expect(store.getSnapshot()).toEqual({count: 0});

    const next = {count: 1};
    store.set(next);
    // The same snapshot again is no change.
    store.set(next);
    expect(store.getSnapshot()).toBe(next);
    expect(seen).toEqual([1]);

    unsubscribe();
    store.set({count: 2});
    expect(seen).toEqual([1]);
  });
});

describe('formatRoomMemberNames', () => {
  it('uses neutral punctuation and a numeric suffix instead of English words', () => {
    expect(formatRoomMemberNames(['Alice', 'Bob'])).toBe('Alice, Bob');
    expect(formatRoomMemberNames(['Alice', 'Bob', 'Carol', 'Dave'])).toBe(
      'Alice, Bob, Carol +1',
    );
    expect(formatRoomMemberNames(['Alice'], 3)).toBe('Alice +2');
    expect(formatRoomMemberNames(['', '  '])).toBe('');
  });
});

describe('describeEvent', () => {
  const event = (overrides: Partial<RawEvent>): RawEvent => ({
    type: 'm.room.message',
    content: {},
    sender: bob,
    redacted: false,
    ...overrides,
  });
  const message = (content: Record<string, unknown>) => describeEvent(event({content}));

  it('takes the text of text messages from body and never from formatted_body', () => {
    const content = {
      body: 'plain',
      format: 'org.matrix.custom.html',
      formatted_body: '<b>html</b>',
    };
    expect(message({msgtype: 'm.text', ...content})).toEqual({
      kind: 'text',
      text: 'plain',
      formatted: true,
    });
    expect(message({msgtype: 'm.notice', ...content})).toEqual({
      kind: 'text',
      text: 'plain',
      formatted: true,
    });
    expect(message({msgtype: 'm.emote', ...content})).toEqual({kind: 'emote', text: 'plain'});
  });

  it('sets formatted only for text and notice with the exact Matrix HTML format', () => {
    expect(message({msgtype: 'm.text', body: 'plain'})).toEqual({kind: 'text', text: 'plain'});
    expect(
      message({msgtype: 'm.text', body: 'plain', format: 'text/html'}),
    ).toEqual({kind: 'text', text: 'plain'});
    expect(
      message({msgtype: 'm.emote', body: 'plain', format: 'org.matrix.custom.html'}),
    ).toEqual({kind: 'emote', text: 'plain'});
  });

  it('reads all known stream states and ignores unknown or non-string values', () => {
    for (const status of [
      'pending',
      'streaming',
      'approval_pending',
      'completed',
      'cancelled',
      'error',
    ]) {
      expect(
        message({msgtype: 'm.notice', body: 'answer', 'io.mindroom.stream_status': status}),
      ).toEqual({kind: 'text', text: 'answer', streamStatus: status});
    }
    for (const status of ['unknown', '', null, 42, {}, ['pending']]) {
      expect(
        message({msgtype: 'm.text', body: 'answer', 'io.mindroom.stream_status': status}),
      ).toEqual({kind: 'text', text: 'answer'});
    }
  });

  it('normalizes and bounds the model name independently of the stream state', () => {
    const run = {model: {display_name: '  Claude   Sonnet\n5.5  ', id: 7}, version: 1};
    expect(
      message({
        msgtype: 'm.text',
        body: 'answer',
        'io.mindroom.stream_status': 'pending',
        'io.mindroom.ai_run': run,
      }),
    ).toEqual({
      kind: 'text',
      text: 'answer',
      streamStatus: 'pending',
      model: 'Claude Sonnet 5.5',
    });
    // A bad status does not discard an otherwise valid, independent model name.
    expect(
      message({
        msgtype: 'm.text',
        body: 'answer',
        'io.mindroom.stream_status': 'unknown',
        'io.mindroom.ai_run': run,
      }),
    ).toEqual({kind: 'text', text: 'answer', model: 'Claude Sonnet 5.5'});

    const longName = ` ${'a'.repeat(70)}   ${'b'.repeat(20)} `;
    expect(
      message({
        msgtype: 'm.text',
        body: 'answer',
        'io.mindroom.ai_run': {model: {display_name: longName}},
      }),
    ).toEqual({
      kind: 'text',
      text: 'answer',
      model: `${'a'.repeat(70)} ${'b'.repeat(9)}`,
    });
  });

  it('ignores malformed ai_run values without losing a valid stream state', () => {
    for (const run of [
      null,
      [],
      'agent',
      {model: null},
      {model: 'Claude'},
      {model: {display_name: 42}},
      {model: {display_name: '   '}},
    ] as unknown[]) {
      expect(
        message({
          msgtype: 'm.text',
          body: 'answer',
          'io.mindroom.stream_status': 'streaming',
          'io.mindroom.ai_run': run,
        }),
      ).toEqual({kind: 'text', text: 'answer', streamStatus: 'streaming'});
    }
  });

  it('keeps a MindRoom reply relation without rel_type a normal message', () => {
    expect(
      message({
        msgtype: 'm.text',
        body: 'Thinking...',
        'm.relates_to': {'io.mindroom.in_reply_to': {event_id: '$question'}},
      }),
    ).toEqual({kind: 'text', text: 'Thinking...'});
  });

  it('reads a valid file reference from text and notice messages', () => {
    const content = fileReferenceContent(reference, 'https://cloud.example.org', 'Please review');
    for (const msgtype of ['m.text', 'm.notice']) {
      expect(message({...content, msgtype})).toEqual({
        kind: 'text',
        text: content.body,
        file: reference,
      });
    }
  });

  it('keeps the unchanged text when the file reference is invalid', () => {
    const content = fileReferenceContent(reference, 'https://cloud.example.org');
    const invalid = {
      ...content,
      [FILE_REFERENCE_FIELD]: {...reference, kind: 'link'},
    };
    expect(message(invalid)).toEqual({kind: 'text', text: content.body});
  });

  it('does not read a file reference from an emote', () => {
    const content = fileReferenceContent(reference, 'https://cloud.example.org');
    expect(message({...content, msgtype: 'm.emote'})).toEqual({
      kind: 'emote',
      text: content.body,
    });
  });

  it('uses only the current content, without a file after an edit removes it', () => {
    expect(message({msgtype: 'm.text', body: 'Edited without reference'})).toEqual({
      kind: 'text',
      text: 'Edited without reference',
    });
  });

  it('describes other messages by their kind only', () => {
    const kinds = ['image', 'file', 'audio', 'video', 'location'];
    for (const kind of kinds) {
      expect(message({msgtype: `m.${kind}`, body: 'name.bin', url: 'mxc://x/y'})).toEqual({kind});
    }
    expect(message({msgtype: 'm.key.verification.request', body: 'x'})).toEqual({kind: 'unknown'});
    expect(message({msgtype: 'm.text', body: {not: 'text'}})).toEqual({kind: 'unknown'});
    expect(message({})).toEqual({kind: 'unknown'});
  });

  it('describes stickers, calls, polls and encrypted messages as hints', () => {
    const kindOf = (type: string) => describeEvent(event({type, content: {body: 'x'}}))?.kind;
    expect(kindOf('m.sticker')).toBe('sticker');
    expect(kindOf('m.room.encrypted')).toBe('encrypted');
    expect(kindOf('m.call.invite')).toBe('call');
    expect(kindOf('m.rtc.notification')).toBe('call');
    expect(kindOf('m.poll.start')).toBe('poll');
    expect(kindOf('org.matrix.msc3381.poll.start')).toBe('poll');
  });

  it('describes a redacted message as removed, without agent fields', () => {
    expect(describeEvent(event({redacted: true}))).toEqual({kind: 'removed'});
    expect(describeEvent(event({type: 'm.sticker', redacted: true}))).toEqual({kind: 'removed'});
    expect(
      describeEvent(
        event({
          redacted: true,
          content: {
            msgtype: 'm.text',
            body: 'secret',
            format: 'org.matrix.custom.html',
            'io.mindroom.stream_status': 'pending',
            'io.mindroom.ai_run': {model: {display_name: 'Claude'}},
          },
        }),
      ),
    ).toEqual({kind: 'removed'});
  });

  it('hides edits, reactions and technical events', () => {
    expect(
      describeEvent(
        event({content: {msgtype: 'm.text', body: '* new'}, relationType: 'm.replace'}),
      ),
    ).toBeNull();
    for (const type of [
      'm.reaction',
      'm.room.redaction',
      'm.call.candidates',
      'm.poll.response',
      'io.mindroom.active_runs',
      'io.mindroom.accounts',
      'io.mindroom.router',
      'io.mindroom.server',
      'io.mindroom.thread_mode',
    ]) {
      expect(describeEvent(event({type}))).toBeNull();
    }
    for (const type of ['m.room.power_levels', 'm.room.join_rules', 'm.room.encryption']) {
      expect(describeEvent(event({type, stateKey: ''}))).toBeNull();
    }
    expect(describeEvent(event({type: 'm.reaction', redacted: true}))).toBeNull();
  });

  it('describes changes of membership', () => {
    const member = (
      membership: string,
      stateKey: string,
      previous?: string,
    ): ReturnType<typeof describeEvent> =>
      describeEvent(
        event({
          type: 'm.room.member',
          stateKey,
          content: {membership},
          prevContent: previous ? {membership: previous} : undefined,
        }),
      );
    expect(member('join', bob)).toEqual({kind: 'member-joined'});
    expect(member('join', bob, 'invite')).toEqual({kind: 'member-joined'});
    // Only the name or the picture changed.
    expect(member('join', bob, 'join')).toBeNull();
    expect(member('invite', carol)).toEqual({kind: 'member-invited', subjectId: carol});
    expect(member('leave', bob, 'join')).toEqual({kind: 'member-left'});
    expect(member('leave', carol, 'join')).toEqual({kind: 'member-removed', subjectId: carol});
    expect(member('ban', carol)).toEqual({kind: 'member-banned', subjectId: carol});
    expect(member('knock', bob)).toBeNull();
  });

  it('describes creation, name and topic of a room', () => {
    const state = (type: string, content: Record<string, unknown>) =>
      describeEvent(event({type, stateKey: '', content}));
    expect(state('m.room.create', {})).toEqual({kind: 'room-created'});
    expect(state('m.room.name', {name: 'Plans'})).toEqual({kind: 'room-renamed', text: 'Plans'});
    expect(state('m.room.name', {})).toEqual({kind: 'room-renamed', text: ''});
    expect(state('m.room.topic', {topic: 'Everything'})).toEqual({kind: 'topic-changed'});
  });
});

describe('createAuthorizedFetch', () => {
  const sync = `${homeserverUrl}/_matrix/client/v3/sync`;
  const placeholder = {Authorization: 'Bearer placeholder'};
  const ok = () => new Response('{}', {status: 200});
  const unknownToken = () =>
    new Response(JSON.stringify({errcode: 'M_UNKNOWN_TOKEN', error: 'Unknown'}), {status: 401});
  const authorization = (call: unknown[]) =>
    new Headers((call[1] as RequestInit).headers).get('authorization');

  it('puts the access token of the session in place of the placeholder', async () => {
    const fetch = vi.fn(async (_input: string, _init?: RequestInit) => ok());
    const accessToken = vi.fn(async () => 'real-token');
    const authorized = createAuthorizedFetch({
      fetch,
      homeserverUrl,
      accessToken,
      onSignedOut: vi.fn(),
    });
    const response = await authorized(sync, {method: 'GET', headers: placeholder});
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(sync);
    expect(authorization(fetch.mock.calls[0])).toBe('Bearer real-token');
    expect((fetch.mock.calls[0][1] as RequestInit).method).toBe('GET');
  });

  it('leaves requests without authorization and to other servers alone', async () => {
    const fetch = vi.fn(async (_input: string, _init?: RequestInit) => ok());
    const accessToken = vi.fn(async () => 'real-token');
    const authorized = createAuthorizedFetch({
      fetch,
      homeserverUrl,
      accessToken,
      onSignedOut: vi.fn(),
    });
    await authorized(`${homeserverUrl}/_matrix/client/versions`);
    await authorized('https://matrix.example.org.evil.example/_matrix/x', {headers: placeholder});
    expect(accessToken).not.toHaveBeenCalled();
    expect(authorization(fetch.mock.calls[1])).toBe('Bearer placeholder');
  });

  it('renews a refused token once and repeats the request', async () => {
    const fetch = vi
      .fn<(input: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(unknownToken())
      .mockResolvedValueOnce(ok());
    const accessToken = vi.fn(async (rejected?: string) => (rejected ? 'new-token' : 'old-token'));
    const authorized = createAuthorizedFetch({
      fetch,
      homeserverUrl,
      accessToken,
      onSignedOut: vi.fn(),
    });
    const response = await authorized(sync, {headers: placeholder});
    expect(response.status).toBe(200);
    expect(accessToken.mock.calls).toEqual([[undefined], ['old-token']]);
    expect(fetch.mock.calls.map(authorization)).toEqual(['Bearer old-token', 'Bearer new-token']);
  });

  it('passes other refusals on without renewing', async () => {
    const forbidden = new Response(JSON.stringify({errcode: 'M_FORBIDDEN'}), {status: 403});
    const fetch = vi.fn(async () => forbidden);
    const accessToken = vi.fn(async () => 'token');
    const authorized = createAuthorizedFetch({
      fetch,
      homeserverUrl,
      accessToken,
      onSignedOut: vi.fn(),
    });
    const response = await authorized(sync, {headers: placeholder});
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({errcode: 'M_FORBIDDEN'});
    expect(accessToken).toHaveBeenCalledTimes(1);
  });

  it('reports a session that is gone and answers like the homeserver would', async () => {
    const fetch = vi.fn(async () => ok());
    const onSignedOut = vi.fn();
    const authorized = createAuthorizedFetch({
      fetch,
      homeserverUrl,
      accessToken: async () => {
        throw new AuthError('signed-out', 'there is no session');
      },
      onSignedOut,
    });
    const response = await authorized(sync, {headers: placeholder});
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({errcode: 'M_UNKNOWN_TOKEN'});
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails like a lost connection when the token can not be renewed right now', async () => {
    const onSignedOut = vi.fn();
    const authorized = createAuthorizedFetch({
      fetch: vi.fn(async () => ok()),
      homeserverUrl,
      accessToken: async () => {
        throw new AuthError('unavailable', 'the server could not be reached');
      },
      onSignedOut,
    });
    await expect(authorized(sync, {headers: placeholder})).rejects.toBeInstanceOf(TypeError);
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe('media', () => {
  it('builds the address of the authenticated media endpoints, without a token', () => {
    expect(mediaUrl(homeserverUrl, 'mxc://matrix.example.org/AbC_123-x')).toBe(
      `${homeserverUrl}/_matrix/client/v1/media/download/matrix.example.org/AbC_123-x`,
    );
    expect(mediaUrl(homeserverUrl, 'mxc://matrix.example.org/abc', {width: 48, height: 48.4})).toBe(
      `${homeserverUrl}/_matrix/client/v1/media/thumbnail/matrix.example.org/abc?width=48&height=48&method=scale`,
    );
    expect(
      mediaUrl(homeserverUrl, 'mxc://matrix.example.org/abc', {
        width: 32,
        height: 32,
        method: 'crop',
      }),
    ).toContain('method=crop');
  });

  it('refuses addresses that are not mxc', () => {
    for (const address of [
      'https://evil.example/picture.png',
      'mxc://matrix.example.org/abc/def',
      'mxc://matrix.example.org/../../v3/logout',
      'mxc://matrix.example.org/abc?x=1',
      'mxc:///abc',
      '',
    ]) {
      expect(mediaUrl(homeserverUrl, address)).toBeNull();
    }
  });

  function setup() {
    const homeserver = createMockHomeserver({baseUrl: homeserverUrl});
    homeserver.devices.push({
      userId: homeserver.userId,
      deviceId: 'D',
      accessToken: 'tok',
      refreshToken: 'r',
    });
    homeserver.addMedia('matrix.example.org', 'avatar', 'image/png', 'PNG');
    const created: Blob[] = [];
    const revoked: string[] = [];
    const accessToken = vi.fn(async (rejected?: string) => (rejected ? 'tok' : 'tok'));
    const loader = createMediaLoader({
      fetch: homeserver.fetch,
      homeserverUrl,
      accessToken,
      createObjectUrl: (blob) => `blob:mock/${created.push(blob)}`,
      revokeObjectUrl: (url) => void revoked.push(url),
    });
    return {homeserver, loader, created, revoked, accessToken};
  }

  it('loads a medium with the access token in the header and hands out a blob address', async () => {
    const {homeserver, loader, created} = setup();
    const url = await loader.load('mxc://matrix.example.org/avatar', {width: 32, height: 32});
    expect(url).toBe('blob:mock/1');
    expect(await created[0].text()).toBe('PNG');
    expect(created[0].type).toBe('image/png');
    const [request] = homeserver.requests;
    expect(request.url).toContain('/_matrix/client/v1/media/thumbnail/matrix.example.org/avatar?');
    expect(request.url).not.toContain('tok');
    expect(request.headers).toEqual({Authorization: 'Bearer tok'});
  });

  it('loads every medium once and frees the addresses on release', async () => {
    const {homeserver, loader, revoked} = setup();
    const [first, second] = await Promise.all([
      loader.load('mxc://matrix.example.org/avatar'),
      loader.load('mxc://matrix.example.org/avatar'),
    ]);
    expect(second).toBe(first);
    expect(homeserver.requests).toHaveLength(1);

    loader.release();
    await Promise.resolve();
    expect(revoked).toEqual([first]);
    expect(await loader.load('mxc://matrix.example.org/avatar')).toBeNull();
    expect(homeserver.requests).toHaveLength(1);
  });

  it('answers null for what can not be loaded, and tries again next time', async () => {
    const {homeserver, loader} = setup();
    expect(await loader.load('mxc://matrix.example.org/missing')).toBeNull();
    expect(await loader.load('not-mxc')).toBeNull();
    homeserver.setUnreachable(true);
    expect(await loader.load('mxc://matrix.example.org/avatar')).toBeNull();
    homeserver.setUnreachable(false);
    expect(await loader.load('mxc://matrix.example.org/avatar')).toBe('blob:mock/1');
  });

  it('renews a refused token once', async () => {
    const {homeserver, loader, accessToken} = setup();
    homeserver.failNextMatching(/\/media\//, 401, {errcode: 'M_UNKNOWN_TOKEN'});
    expect(await loader.load('mxc://matrix.example.org/avatar')).toBe('blob:mock/1');
    expect(accessToken.mock.calls).toEqual([[], ['tok']]);
  });

  it('frees a medium that arrives after the release', async () => {
    const {loader, created, revoked} = setup();
    const loading = loader.load('mxc://matrix.example.org/avatar');
    loader.release();
    expect(await loading).toBeNull();
    expect(created).toEqual([]);
    expect(revoked).toEqual([]);
  });
});
