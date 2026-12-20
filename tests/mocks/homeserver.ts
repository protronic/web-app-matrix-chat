import {createHash} from 'node:crypto';

/**
 * Mocked Matrix homeserver with the OIDC server of Tuwunel 2.1.1, as far as the
 * sign-in of the app uses it: auth metadata, client registration,
 * authorization (redirects at once with a code, there is no login page),
 * token (code and refresh, rotating), revocation and whoami. The rules follow
 * the source of Tuwunel (src/api/oidc/).
 *
 * For the chat it also answers the part of the client-server API that
 * matrix-js-sdk uses: `/sync` (as long poll), history, sending, read markers,
 * joining and leaving, aliases, membership/state moderation and authenticated
 * media. Tests fill it with `addRoom`, `addEvent` and `addInvite`, and inspect
 * the result with `roomState` and `members`.
 *
 * The sync model follows Tuwunel 2.1.1 where the chat and the notification
 * poller need it: timeline and state filters are exact type matches, invites
 * and leaves are incremental, and unread counters are optional deltas rather
 * than values repeated in every response. Thread counters stay per root when
 * the filter opts in and otherwise fold into the room total. A read receipt
 * advances a separate notification cursor and wakes long polls; `/receipt`
 * also accepts `thread_id`, while `/read_markers` resets every thread.
 * `readElsewhere` models another client without adding a request to the log;
 * `openSyncs` and `maxOpenSyncs` expose the number of requests inside `respond`.
 *
 * Unit tests use it as `fetch`, the harness answers the requests of the
 * browser with it.
 */

export type MockRequest = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | null;
};

export type MockResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

export type MockHomeserverOptions = {
  /** Base address, without a trailing slash. */
  baseUrl: string;
  /** Matrix user every sign-in ends up as. */
  userId?: string;
  /** Lifetime of access tokens in seconds. */
  expiresIn?: number;
  /**
   * Tuwunel registers `https` redirect URIs only (web clients). The harness
   * page has no certificate, so its mock accepts `http` on the own machine.
   */
  allowLoopbackHttp?: boolean;
  /**
   * Longest time in milliseconds a `/sync` without news is held; 90 seconds by
   * default. Setting it also disables the five-second minimum for fast tests.
   */
  syncHoldMs?: number;
  /** Official images enable this Tuwunel feature; false models a build without it. */
  elementHacks?: boolean;
};

/** A room event as the homeserver sends it. */
export type MockEvent = {
  type: string;
  event_id: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  state_key?: string;
  unsigned?: Record<string, unknown>;
  redacts?: string;
};

/** What a test gives of an event; the mock fills in the rest. */
export type MockEventInput = {
  type?: string;
  sender?: string;
  content?: Record<string, unknown>;
  state_key?: string;
  origin_server_ts?: number;
  redacts?: string;
  /** Short for an `m.room.message` with `m.text` and this body. */
  body?: string;
};

export type MockEditOptions = {
  /** Defaults to the sender of the replaced message. */
  sender?: string;
  /** Explicit timestamp for the stale-answer rules; the mock clock is the default. */
  origin_server_ts?: number;
};

export type MockReaction = {
  eventId: string;
  sender: string;
  relatesTo: string;
  key: string;
};

export type MockMemberInput = {
  /** Defaults to `join`. */
  membership?: 'join' | 'invite' | 'leave';
  /** Shorthand for an entry in the room's power-levels `users` map. */
  powerLevel?: number;
  /** Omit it to model a member without a display name. */
  displayName?: string;
  /** Sets `is_direct` on this member event. */
  isDirect?: boolean;
  /** Defaults to the member for joins/leaves and to the signed-in user for invites. */
  sender?: string;
};

export type MockRoomInput = {
  id: string;
  name?: string;
  /** Full room alias, or a localpart which is completed with the server name. */
  alias?: string;
  /** Defaults to the first listed member, or the signed-in user without members. */
  creator?: string;
  /** Defaults to 11 for fixtures; createRoom defaults to Tuwunel's version 12. */
  roomVersion?: string;
  /** Additional privileged creators (room version 12). */
  additionalCreators?: string[];
  /** Complete or partial content of `m.room.power_levels`. */
  powerLevels?: Record<string, unknown>;
  /** A space (`m.room.create` with the type `m.space`). */
  space?: boolean;
  /**
   * Other members by Matrix id. A string is a joined member's display name;
   * the object form also models invited/left DM peers with or without a name.
   */
  members?: Record<string, string | MockMemberInput>;
  /** Events after the creation of the room, oldest first. */
  events?: MockEventInput[];
  /** Unread notifications the server counts for the user. */
  unread?: number;
  /** Unread highlights; zero unless a fixture needs a non-zero value. */
  highlight?: number;
};

/** Current member state returned by the `members(roomId)` test helper. */
export type MockRoomMember = {
  userId: string;
  membership: 'join' | 'invite' | 'leave' | 'ban' | 'knock';
  powerLevel: number;
  displayName?: string;
};

type MockRoom = {
  id: string;
  /** Full alias in the directory, if any. */
  alias: string | null;
  membership: 'join' | 'invite' | 'leave';
  /** All events, oldest first; the position is the pagination token. */
  events: MockEvent[];
  /** Position in `events` from which each event entered the stream, same order. */
  streamPositions: number[];
  /** Stripped state of an invitation. */
  inviteState: Array<Pick<MockEvent, 'type' | 'sender' | 'content' | 'state_key'>>;
  /** The first joined sync after accepting an invitation is still due. */
  joinPending: boolean;
  unread: number;
  highlight: number;
  /** Unread notifications per thread root, kept separate like Tuwunel's rows. */
  threadUnread: Map<string, number>;
  /** Last read position per thread root, used to publish incremental zeroes. */
  threadNotificationReadAt: Map<string, number>;
  /** Stream position of the last change of membership, counter or receipts. */
  changedAt: number;
  /** Position at which this invitation became visible to the user. */
  inviteAt: number;
  /** Position of the departure which still has to be sent once. */
  leaveAt?: number;
  /** Last position at which the user's notification read cursor advanced. */
  notificationReadAt?: number;
  /**
   * Position of an explicit `setUnread` publication. This test helper is an
   * intentional exception to the quiet-round gate: it lets a test publish a
   * counter without inventing a timeline event.
   */
  unreadPublishedAt?: number;
  /** Event the user has read up to, with the stream position of the receipt. */
  readUpTo?: {
    eventId: string;
    at: number;
    receiptType?: 'm.read' | 'm.read.private';
    /** Missing means an unthreaded receipt; "main" and root ids are threaded. */
    threadId?: string;
  };
};

type Device = {userId: string; deviceId: string; accessToken: string; refreshToken: string};
type Code = {
  clientId: string;
  redirectUri: string;
  scope: string;
  challenge: string;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
};

const deviceScopes = ['urn:matrix:client:device:', 'urn:matrix:org.matrix.msc2967.client:device:'];
const apiScopes = ['urn:matrix:client:api:', 'urn:matrix:org.matrix.msc2967.client:api:'];

const sha256Base64Url = (text: string) => createHash('sha256').update(text).digest('base64url');
const preHydraRoomVersions = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function integerOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
}

function isLoopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

const eventMatch = (key: string, value: string) => ({kind: 'event_match', key, value});
const sound = (value = 'default') => ({set_tweak: 'sound', value});
const highlight = {set_tweak: 'highlight', value: true};
const pushRule = (
  ruleId: string,
  actions: unknown[],
  conditions: Record<string, unknown>[] = [],
  enabled = true,
) => ({rule_id: ruleId, default: true, enabled, actions, conditions});

/** The stable server defaults used by Tuwunel through Ruma's Ruleset::server_default. */
function defaultPushRules(userId: string, mutedRooms: ReadonlySet<string>) {
  return {
    global: {
      override: [
        pushRule('.m.rule.master', [], [], false),
        pushRule('.m.rule.suppress_notices', [], [eventMatch('content.msgtype', 'm.notice')]),
        pushRule('.m.rule.invite_for_me', ['notify', sound()], [
          eventMatch('type', 'm.room.member'),
          eventMatch('content.membership', 'invite'),
          eventMatch('state_key', userId),
        ]),
        pushRule('.m.rule.member_event', [], [eventMatch('type', 'm.room.member')]),
        pushRule(
          '.m.rule.is_user_mention',
          ['notify', sound(), highlight],
          [
            {
              kind: 'event_property_contains',
              key: 'content.m\\.mentions.user_ids',
              value: userId,
            },
          ],
        ),
        pushRule('.m.rule.is_room_mention', ['notify', highlight], [
          {kind: 'event_property_is', key: 'content.m\\.mentions.room', value: true},
          {kind: 'sender_notification_permission', key: 'room'},
        ]),
        pushRule('.m.rule.tombstone', ['notify', highlight], [
          eventMatch('type', 'm.room.tombstone'),
          eventMatch('state_key', ''),
        ]),
        pushRule('.m.rule.reaction', [], [eventMatch('type', 'm.reaction')]),
        pushRule('.m.rule.room.server_acl', [], [
          eventMatch('type', 'm.room.server_acl'),
          eventMatch('state_key', ''),
        ]),
        pushRule('.m.rule.suppress_edits', [], [
          {
            kind: 'event_property_is',
            key: 'content.m\\.relates_to.rel_type',
            value: 'm.replace',
          },
        ]),
      ],
      content: [] as unknown[],
      room: [...mutedRooms].map((roomId) => ({
        rule_id: roomId,
        default: false,
        enabled: true,
        actions: ['dont_notify'],
      })),
      sender: [] as unknown[],
      underride: [
        pushRule('.m.rule.call', ['notify', sound('ring')], [eventMatch('type', 'm.call.invite')]),
        pushRule('.m.rule.encrypted_room_one_to_one', ['notify', sound()], [
          {kind: 'room_member_count', is: '2'},
          eventMatch('type', 'm.room.encrypted'),
        ]),
        pushRule('.m.rule.room_one_to_one', ['notify', sound()], [
          {kind: 'room_member_count', is: '2'},
          eventMatch('type', 'm.room.message'),
        ]),
        pushRule('.m.rule.message', ['notify'], [eventMatch('type', 'm.room.message')]),
        pushRule('.m.rule.encrypted', ['notify'], [eventMatch('type', 'm.room.encrypted')]),
      ],
    },
  };
}

export function createMockHomeserver(options: MockHomeserverOptions) {
  const baseUrl = options.baseUrl;
  const userId = options.userId ?? '@alice:matrix.example.org';
  const separator = userId.indexOf(':');
  const serverName = separator === -1 ? new URL(baseUrl).host : userId.slice(separator + 1);
  const oidc = `${baseUrl}/_tuwunel/oidc`;
  const fullAlias = (alias: string) =>
    alias.startsWith('#') ? alias : `#${alias}:${serverName}`;

  const clients = new Map<string, {redirectUris: string[]}>();
  const codes = new Map<string, Code>();
  const devices: Device[] = [];
  const spentRefreshTokens = new Set<string>();
  /** Every request, for assertions: method, address and body. */
  const requests: MockRequest[] = [];
  /** Answers queued by tests for the next request to a path (`/token`, …). */
  const failures = new Map<string, MockResponse>();
  /** The same for the next request whose path matches a pattern. */
  const patternFailures: Array<{pattern: RegExp; response: MockResponse}> = [];
  let counter = 0;
  /** As `fetch`, every request fails as if there were no network. */
  let unreachable = false;

  const rooms = new Map<string, MockRoom>();
  /** Current `m.direct` account data; change it with `setDirect`, not in place. */
  const direct: Record<string, string[]> = {};
  let directChangedAt: number | null = null;
  /** Profile accounts known to the server, independently of room membership. */
  const accounts = new Map<string, string>([[userId, userId.slice(1).split(':')[0]]]);
  /** Ids returned by `createRoom`, in creation order. */
  const createdRooms: string[] = [];
  let createdRoomCounter = 0;
  /** Position in the event stream; the `next_batch` of `/sync`. */
  let stream = 0;
  /** Requests to `/sync` that wait for something new. */
  const waiting = new Set<() => void>();
  /** Requests currently inside `respond`, and their high-water mark. */
  let openSyncs = 0;
  let maxOpenSyncs = 0;
  let eventCounter = 0;
  let clock = 1_750_000_000_000;
  const filters: Array<Record<string, unknown>> = [];
  /** Rooms with a user-defined muting rule in the global push rules. */
  const mutedRooms = new Set<string>();
  /** Last position at which each device was sent a member, scoped by room. */
  const lazyLoadedMembers = new Map<string, Map<string, number>>();
  /** Media by `server/id`. */
  const media = new Map<string, {type: string; body: string}>();

  const json = (status: number, body: unknown): MockResponse => ({
    status,
    headers: {...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify(body),
  });
  const oauthError = (status: number, error: string, description: string) =>
    json(status, {error, error_description: description});

  function register(request: MockRequest): MockResponse {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(request.body ?? '') as Record<string, unknown>;
    } catch {
      return oauthError(400, 'invalid_client_metadata', 'not JSON');
    }
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must not be empty');
    }
    let clientHost: string | undefined;
    if (body.client_uri !== undefined) {
      let clientUri: URL | undefined;
      try {
        clientUri = new URL(String(body.client_uri));
      } catch {
        // Refused below.
      }
      if (clientUri?.protocol !== 'https:' || clientUri.username !== '') {
        return oauthError(
          400,
          'invalid_client_metadata',
          'client_uri must be an https URL with a host and no userinfo',
        );
      }
      clientHost = clientUri.hostname;
    }
    for (const uri of redirectUris as unknown[]) {
      let url: URL;
      try {
        url = new URL(String(uri));
      } catch {
        return oauthError(400, 'invalid_redirect_uri', 'redirect_uri is not a valid URI');
      }
      if (url.hash !== '' || String(uri).includes('#')) {
        return oauthError(400, 'invalid_redirect_uri', 'redirect_uri must not contain a fragment');
      }
      const loopbackHttp = url.protocol === 'http:' && isLoopback(url) && options.allowLoopbackHttp;
      if (url.protocol !== 'https:' && !loopbackHttp) {
        return oauthError(
          400,
          'invalid_redirect_uri',
          'redirect_uri scheme is not permitted for this application_type',
        );
      }
      const sharesHost =
        clientHost === undefined ||
        url.hostname === clientHost ||
        url.hostname.endsWith(`.${clientHost}`);
      if (!sharesHost) {
        return oauthError(
          400,
          'invalid_redirect_uri',
          'redirect_uri host must share the client_uri host',
        );
      }
    }
    const grantTypes = body.grant_types;
    if (
      Array.isArray(grantTypes) &&
      !(grantTypes.includes('authorization_code') && grantTypes.includes('refresh_token'))
    ) {
      return oauthError(400, 'invalid_client_metadata', 'grant_types are incomplete');
    }
    // Like Tuwunel: the id is a hash of the metadata, the same metadata gets the same id.
    const clientId = sha256Base64Url(JSON.stringify(body));
    clients.set(clientId, {redirectUris: redirectUris.map(String)});
    return json(201, {client_id: clientId, redirect_uris: redirectUris});
  }

  /**
   * The authorization endpoint. Returns the address the browser is sent to:
   * the redirect URI with `code` and `state`, in the query or the fragment.
   */
  function authorize(address: string): {location: string} | {error: MockResponse} {
    const params = new URL(address).searchParams;
    const fail = (message: string) => ({
      error: json(400, {errcode: 'M_INVALID_PARAM', error: message}),
    });
    if (params.get('response_type') !== 'code') return fail('Only response_type=code is supported');
    const mode = params.get('response_mode') ?? 'query';
    if (mode !== 'query' && mode !== 'fragment') return fail('Unsupported response_mode');
    const challenge = params.get('code_challenge');
    if (!challenge) return fail('code_challenge is required (PKCE with S256)');
    if (params.get('code_challenge_method') !== 'S256') {
      return fail('Only code_challenge_method=S256 is supported');
    }
    const clientId = params.get('client_id') ?? '';
    const redirectUri = params.get('redirect_uri') ?? '';
    const client = clients.get(clientId);
    if (!client) return {error: json(404, {errcode: 'M_NOT_FOUND', error: 'Unknown client_id'})};
    if (!client.redirectUris.includes(redirectUri)) {
      return fail('redirect_uri not registered for this client');
    }

    const code = `mock-code-${++counter}`;
    codes.set(code, {clientId, redirectUri, scope: params.get('scope') ?? '', challenge});
    const answer = new URLSearchParams({code});
    const state = params.get('state');
    if (state !== null) answer.set('state', state);
    const target = new URL(redirectUri);
    if (mode === 'fragment') target.hash = answer.toString();
    else for (const [key, value] of answer) target.searchParams.append(key, value);
    return {location: target.href};
  }

  function issue(device: Device): MockResponse {
    device.accessToken = `mock-access-${++counter}`;
    device.refreshToken = `mock-refresh-${++counter}`;
    return json(200, {
      access_token: device.accessToken,
      refresh_token: device.refreshToken,
      token_type: 'Bearer',
      expires_in: options.expiresIn ?? 3600,
    });
  }

  function token(request: MockRequest): MockResponse {
    const form = new URLSearchParams(request.body ?? '');
    const invalidGrant = (description: string) => oauthError(400, 'invalid_grant', description);

    if (form.get('grant_type') === 'authorization_code') {
      const code = codes.get(form.get('code') ?? '');
      // A code works once.
      codes.delete(form.get('code') ?? '');
      if (!code) return invalidGrant('Invalid or expired authorization code');
      if (code.clientId !== form.get('client_id')) return invalidGrant('client_id mismatch');
      if (code.redirectUri !== form.get('redirect_uri')) {
        return invalidGrant('redirect_uri mismatch');
      }
      const verifier = form.get('code_verifier') ?? '';
      if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
        return invalidGrant('code_verifier must be 43-128 characters');
      }
      if (sha256Base64Url(verifier) !== code.challenge) {
        return invalidGrant('PKCE verification failed');
      }

      const scopes = code.scope.split(/\s+/).filter(Boolean);
      const granted = scopes.filter(
        (scope) =>
          scope === 'openid' ||
          [...deviceScopes, ...apiScopes].some((prefix) => scope.startsWith(prefix)),
      );
      const deviceScope = granted.find((scope) => deviceScopes.some((p) => scope.startsWith(p)));
      const deviceId = deviceScope
        ? deviceScope.slice(deviceScopes.find((p) => deviceScope.startsWith(p)).length)
        : `MOCKDEVICE${++counter}`;
      // Signing in again with the id of a device replaces that device.
      const existing = devices.findIndex((device) => device.deviceId === deviceId);
      if (existing !== -1) devices.splice(existing, 1);
      const device: Device = {userId, deviceId, accessToken: '', refreshToken: ''};
      devices.push(device);
      const response = issue(device);
      const body = JSON.parse(response.body) as Record<string, unknown>;
      body.scope = deviceScope
        ? granted.join(' ')
        : [...granted, `${deviceScopes[0]}${deviceId}`].join(' ');
      return {...response, body: JSON.stringify(body)};
    }

    if (form.get('grant_type') === 'refresh_token') {
      const presented = form.get('refresh_token') ?? '';
      const device = devices.find((candidate) => candidate.refreshToken === presented);
      if (!device) {
        // Tuwunel has a short grace period for a spent token; the mock has none.
        return invalidGrant(
          spentRefreshTokens.has(presented)
            ? 'Refresh token has already been used.'
            : 'Refresh token is unrecognized.',
        );
      }
      spentRefreshTokens.add(presented);
      return issue(device);
    }

    return oauthError(400, 'unsupported_grant_type', 'Unsupported grant_type');
  }

  function revoke(request: MockRequest): MockResponse {
    const presented = new URLSearchParams(request.body ?? '').get('token');
    if (!presented) return oauthError(400, 'invalid_request', 'token parameter is required');
    // Like Tuwunel: the device goes, and an unknown token is no error (RFC 7009).
    const index = devices.findIndex((device) => device.accessToken === presented);
    if (index !== -1) devices.splice(index, 1);
    return {status: 200, headers: {...cors, 'Cache-Control': 'no-store'}, body: ''};
  }

  /** The device whose access token the request carries. */
  function deviceOf(request: MockRequest): Device | undefined {
    const headers = request.headers ?? {};
    const name = Object.keys(headers).find((key) => key.toLowerCase() === 'authorization');
    const presented = name ? headers[name].replace(/^Bearer /, '') : '';
    return devices.find((candidate) => candidate.accessToken === presented);
  }

  function whoami(request: MockRequest): MockResponse {
    const device = deviceOf(request);
    if (!device) return json(401, {errcode: 'M_UNKNOWN_TOKEN', error: 'Unknown access token'});
    return json(200, {user_id: device.userId, device_id: device.deviceId, is_guest: false});
  }

  // --- Client-server API for the chat -------------------------------------

  const matrixError = (status: number, errcode: string, error: string) =>
    json(status, {errcode, error});

  function changed(): void {
    for (const wake of [...waiting]) wake();
  }

  function append(room: MockRoom, input: MockEventInput, transactionId?: string): MockEvent {
    const event: MockEvent = {
      type: input.type ?? 'm.room.message',
      event_id: `$event${++eventCounter}`,
      sender: input.sender ?? userId,
      // A minute apart, so that the order of rooms is the order of adding.
      origin_server_ts: input.origin_server_ts ?? (clock += 60_000),
      content: input.content ?? {msgtype: 'm.text', body: input.body ?? ''},
    };
    if (input.state_key !== undefined) event.state_key = input.state_key;
    if (input.redacts !== undefined) event.redacts = input.redacts;
    if (transactionId !== undefined) event.unsigned = {transaction_id: transactionId};
    if (event.state_key !== undefined) {
      const previous = room.events.findLast(
        (candidate) => candidate.type === event.type && candidate.state_key === event.state_key,
      );
      if (previous) event.unsigned = {...event.unsigned, prev_content: previous.content};
    }
    room.events.push(event);
    room.streamPositions.push(++stream);
    return event;
  }

  /** Adds a room the user has joined. */
  function addRoom(input: MockRoomInput): MockRoom {
    const alias = input.alias ? fullAlias(input.alias) : null;
    const room: MockRoom = {
      id: input.id,
      alias,
      membership: 'join',
      events: [],
      streamPositions: [],
      inviteState: [],
      joinPending: false,
      unread: input.unread ?? 0,
      highlight: input.highlight ?? 0,
      threadUnread: new Map(),
      threadNotificationReadAt: new Map(),
      changedAt: 0,
      inviteAt: 0,
    };
    rooms.set(room.id, room);
    const creator = input.creator ?? Object.keys(input.members ?? {})[0] ?? userId;
    const additionalCreators = input.additionalCreators ?? [];
    append(room, {
      type: 'm.room.create',
      sender: creator,
      state_key: '',
      content: {
        room_version: input.roomVersion ?? '11',
        ...(input.space ? {type: 'm.space'} : {}),
        ...(additionalCreators.length > 0 ? {additional_creators: additionalCreators} : {}),
      },
    });
    const members: Record<string, string | MockMemberInput> = {
      [userId]: userId.slice(1).split(':')[0],
      ...input.members,
    };
    const memberLevels: Record<string, number> = {};
    for (const [member, inputMember] of Object.entries(members)) {
      const details: MockMemberInput =
        typeof inputMember === 'string' ? {displayName: inputMember} : inputMember;
      const membership = details.membership ?? 'join';
      if (details.powerLevel !== undefined) memberLevels[member] = details.powerLevel;
      append(room, {
        type: 'm.room.member',
        sender: details.sender ?? (membership === 'invite' ? userId : member),
        state_key: member,
        content: {
          membership,
          ...(details.displayName !== undefined ? {displayname: details.displayName} : {}),
          ...(details.isDirect ? {is_direct: true} : {}),
        },
      });
    }
    const powerLevels = asRecord(input.powerLevels);
    const users = {...memberLevels, ...asRecord(powerLevels.users)};
    if (input.powerLevels !== undefined || Object.keys(memberLevels).length > 0) {
      append(room, {
        type: 'm.room.power_levels',
        sender: creator,
        state_key: '',
        content: {
          ...powerLevels,
          ...(Object.keys(users).length > 0 || powerLevels.users !== undefined ? {users} : {}),
        },
      });
    }
    if (input.name !== undefined) {
      append(room, {
        type: 'm.room.name',
        sender: creator,
        state_key: '',
        content: {name: input.name},
      });
    }
    if (alias) {
      append(room, {
        type: 'm.room.canonical_alias',
        sender: creator,
        state_key: '',
        content: {alias, alt_aliases: []},
      });
    }
    for (const event of input.events ?? []) append(room, event);
    room.changedAt = stream;
    // Joining and the fixture's own events establish the initial read cursor.
    // The explicit unread fixture value remains authoritative for the first sync.
    room.notificationReadAt = stream;
    changed();
    return room;
  }

  /**
   * Preloads `m.direct` for unit and harness tests. The string form changes one
   * peer and keeps the others: `setDirect(bob, ['!dm:x'])`. The object form
   * replaces the complete map. Every form wakes a waiting `/sync`.
   */
  function setDirect(userId: string, roomIds: string[]): void;
  function setDirect(content: Record<string, string[]>): void;
  function setDirect(userIdOrContent: string | Record<string, string[]>, roomIds?: string[]): void {
    if (typeof userIdOrContent === 'string') {
      direct[userIdOrContent] = [...(roomIds ?? [])];
    } else {
      for (const key of Object.keys(direct)) delete direct[key];
      for (const [userId, roomIds] of Object.entries(userIdOrContent)) {
        if (Array.isArray(roomIds)) direct[userId] = [...roomIds];
      }
    }
    directChangedAt = ++stream;
    changed();
  }

  /**
   * Makes `GET /profile/{userId}` answer 200 with this display name. Use it
   * before creating a room to put the name on its invite member event too.
   */
  function addAccount(accountId: string, displayName: string): void {
    accounts.set(accountId, displayName);
  }

  /** Invites the user to a room, optionally with history that is hidden until the join. */
  function addInvite(input: {
    id: string;
    name?: string;
    inviter: string;
    inviterName?: string;
    space?: boolean;
    /** Full room alias, or a localpart which is completed with the server name. */
    alias?: string;
    roomVersion?: string;
    additionalCreators?: string[];
    powerLevels?: Record<string, unknown>;
    /** Marks the signed-in user's invite event as a direct message. */
    direct?: boolean;
    /** Events before the invitation, oldest first; they become visible after joining. */
    events?: MockEventInput[];
  }): void {
    const alias = input.alias ? fullAlias(input.alias) : null;
    const additionalCreators = input.additionalCreators ?? [];
    const inviteState: MockRoom['inviteState'] = [
      {
        type: 'm.room.create',
        sender: input.inviter,
        state_key: '',
        content: {
          room_version: input.roomVersion ?? '11',
          ...(input.space ? {type: 'm.space'} : {}),
          ...(additionalCreators.length > 0 ? {additional_creators: additionalCreators} : {}),
        },
      },
      {
        type: 'm.room.member',
        sender: input.inviter,
        state_key: input.inviter,
        content: {membership: 'join', displayname: input.inviterName ?? input.inviter},
      },
    ];
    if (input.powerLevels !== undefined) {
      inviteState.push({
        type: 'm.room.power_levels',
        sender: input.inviter,
        state_key: '',
        content: input.powerLevels,
      });
    }
    if (alias) {
      inviteState.push({
        type: 'm.room.canonical_alias',
        sender: input.inviter,
        state_key: '',
        content: {alias, alt_aliases: []},
      });
    }
    if (input.name !== undefined) {
      inviteState.push({
        type: 'm.room.name',
        sender: input.inviter,
        state_key: '',
        content: {name: input.name},
      });
    }
    // Stripped invite state puts the invitee's own membership last.
    inviteState.push({
      type: 'm.room.member',
      sender: input.inviter,
      state_key: userId,
      content: {membership: 'invite', ...(input.direct ? {is_direct: true} : {})},
    });
    const room: MockRoom = {
      id: input.id,
      alias,
      membership: 'invite',
      events: [],
      streamPositions: [],
      inviteState,
      joinPending: false,
      unread: 0,
      highlight: 0,
      threadUnread: new Map(),
      threadNotificationReadAt: new Map(),
      changedAt: 0,
      inviteAt: 0,
    };
    rooms.set(room.id, room);
    // Keep the history on the server while an invite sync exposes only the
    // stripped state. The invited user's own invite is replaced by the join.
    for (const event of inviteState) {
      if (event.state_key !== userId) append(room, event);
    }
    for (const event of input.events ?? []) append(room, event);
    room.changedAt = ++stream;
    room.inviteAt = room.changedAt;
    changed();
  }

  /** Thread root of a message relation, if the event belongs to a thread. */
  function threadRoot(event: MockEvent): string | null {
    const relation = asRecord(event.content['m.relates_to']);
    return relation.rel_type === 'm.thread' && typeof relation.event_id === 'string'
      ? relation.event_id
      : null;
  }

  /**
   * Adds an event to a room, as if somebody had sent it. A message of another
   * user counts as unread, except for notices under the default push rules.
   * Tuwunel stores thread notifications separately from the main-room rows.
   */
  function addEvent(roomId: string, input: MockEventInput): MockEvent {
    const room = rooms.get(roomId);
    if (!room) throw new Error(`the mock has no room ${roomId}`);
    const event = append(room, input);
    const notice = event.content.msgtype === 'm.notice';
    const reaction = event.type === 'm.reaction';
    const threadRootId = threadRoot(event);
    if (event.sender === userId && !reaction) {
      // Tuwunel stages the sender's own read with the event: no new notification
      // and an explicit reset of counters which were already present. A reaction
      // neither notifies nor marks the room as read.
      room.notificationReadAt = stream;
      room.unread = 0;
      room.highlight = 0;
      room.threadUnread.clear();
      room.threadNotificationReadAt.clear();
    } else if (!reaction && !notice && event.state_key === undefined) {
      if (threadRootId) {
        room.threadUnread.set(threadRootId, (room.threadUnread.get(threadRootId) ?? 0) + 1);
      } else {
        room.unread += 1;
      }
    }
    room.changedAt = stream;
    changed();
    return event;
  }

  /**
   * Adds a MindRoom-style replacement. The new fields are present both at the
   * top level and in `m.new_content`; the SDK applies the latter to the target.
   */
  function addEdit(
    roomId: string,
    eventId: string,
    newContent: Record<string, unknown>,
    options: MockEditOptions = {},
  ): MockEvent {
    const room = roomById(roomId);
    const target = room.events.find((event) => event.event_id === eventId);
    if (!target) throw new Error(`the mock has no event ${eventId} in ${roomId}`);
    return addEvent(roomId, {
      type: 'm.room.message',
      sender: options.sender ?? target.sender,
      ...(options.origin_server_ts !== undefined
        ? {origin_server_ts: options.origin_server_ts}
        : {}),
      content: {
        ...newContent,
        'm.new_content': {...newContent},
        'm.relates_to': {rel_type: 'm.replace', event_id: eventId},
      },
    });
  }

  /** Valid annotations in the room, oldest first, including fixture events. */
  function reactions(roomId: string): MockReaction[] {
    return roomById(roomId).events.flatMap((event) => {
      if (event.type !== 'm.reaction') return [];
      const relation = asRecord(event.content['m.relates_to']);
      if (
        relation.rel_type !== 'm.annotation' ||
        typeof relation.event_id !== 'string' ||
        typeof relation.key !== 'string'
      ) {
        return [];
      }
      return [
        {
          eventId: event.event_id,
          sender: event.sender,
          relatesTo: relation.event_id,
          key: relation.key,
        },
      ];
    });
  }

  const isState = (event: MockEvent) => event.state_key !== undefined;
  const stateKey = (type: string, key: unknown) => `${type}|${typeof key === 'string' ? key : ''}`;

  type StateMap = Map<string, MockEvent>;
  type MockPowerLevels = {
    content: Record<string, unknown>;
    hasEvent: boolean;
    creators: Set<string>;
    privilegedCreators: boolean;
  };

  function stateAt(room: MockRoom, atStream: number | null = null): StateMap {
    const current: StateMap = new Map();
    for (let index = 0; index < room.events.length; index++) {
      const event = room.events[index];
      if (atStream !== null && room.streamPositions[index] > atStream) continue;
      if (isState(event)) current.set(stateKey(event.type, event.state_key), event);
    }
    return current;
  }

  function roomById(roomId: string): MockRoom {
    const room = rooms.get(roomId);
    if (!room) throw new Error(`the mock has no room ${roomId}`);
    return room;
  }

  /** Current state events, ordered by the position of their latest version. */
  function roomState(roomId: string): MockEvent[] {
    const room = roomById(roomId);
    const current = stateAt(room);
    return room.events.filter(
      (event) => isState(event) && current.get(stateKey(event.type, event.state_key)) === event,
    );
  }

  function powerLevelsAt(state: StateMap): MockPowerLevels {
    const create = state.get(stateKey('m.room.create', ''));
    const createContent = asRecord(create?.content);
    const powerLevels = state.get(stateKey('m.room.power_levels', ''));
    const version =
      typeof createContent.room_version === 'string' ? createContent.room_version : '1';
    const privilegedCreators = !preHydraRoomVersions.has(version);
    const creators = new Set<string>();
    if (create?.sender) creators.add(create.sender);
    if (!privilegedCreators && typeof createContent.creator === 'string') {
      creators.add(createContent.creator);
    }
    if (privilegedCreators && Array.isArray(createContent.additional_creators)) {
      for (const creator of createContent.additional_creators) {
        if (typeof creator === 'string') creators.add(creator);
      }
    }
    return {
      content: asRecord(powerLevels?.content),
      hasEvent: powerLevels !== undefined,
      creators,
      privilegedCreators,
    };
  }

  function powerLevelOf(powerLevels: MockPowerLevels, userId: string): number {
    if (powerLevels.privilegedCreators && powerLevels.creators.has(userId)) return Infinity;
    if (!powerLevels.hasEvent && powerLevels.creators.has(userId)) return 100;
    const users = asRecord(powerLevels.content.users);
    return integerOr(users[userId], integerOr(powerLevels.content.users_default, 0));
  }

  function requiredEventLevel(powerLevels: MockPowerLevels, eventType: string): number {
    const events = asRecord(powerLevels.content.events);
    return integerOr(
      events[eventType],
      integerOr(powerLevels.content.state_default, 50),
    );
  }

  function requiredTimelineEventLevel(powerLevels: MockPowerLevels, eventType: string): number {
    const events = asRecord(powerLevels.content.events);
    return integerOr(
      events[eventType],
      integerOr(powerLevels.content.events_default, 0),
    );
  }

  function powerLevelsChangeAllowed(
    current: MockPowerLevels,
    next: Record<string, unknown>,
    senderLevel: number,
  ): boolean {
    const changed = (before: number, after: number) =>
      before !== after && (before > senderLevel || after > senderLevel);
    const fields: Record<string, number> = {
      users_default: 0,
      events_default: 0,
      state_default: 50,
      ban: 50,
      redact: 50,
      kick: 50,
      invite: 0,
    };
    for (const [field, fallback] of Object.entries(fields)) {
      if (
        changed(
          integerOr(current.content[field], fallback),
          integerOr(next[field], fallback),
        )
      ) {
        return false;
      }
    }

    const currentUsers = asRecord(current.content.users);
    const nextUsers = asRecord(next.users);
    const currentDefault = integerOr(current.content.users_default, 0);
    const nextDefault = integerOr(next.users_default, 0);
    for (const userId of new Set([...Object.keys(currentUsers), ...Object.keys(nextUsers)])) {
      if (
        changed(
          integerOr(currentUsers[userId], currentDefault),
          integerOr(nextUsers[userId], nextDefault),
        )
      ) {
        return false;
      }
    }

    const currentEvents = asRecord(current.content.events);
    const nextEvents = asRecord(next.events);
    const currentStateDefault = integerOr(current.content.state_default, 50);
    const nextStateDefault = integerOr(next.state_default, 50);
    for (const eventType of new Set([
      ...Object.keys(currentEvents),
      ...Object.keys(nextEvents),
    ])) {
      if (
        changed(
          integerOr(currentEvents[eventType], currentStateDefault),
          integerOr(nextEvents[eventType], nextStateDefault),
        )
      ) {
        return false;
      }
    }
    return !changed(
      integerOr(asRecord(current.content.notifications).room, 50),
      integerOr(asRecord(next.notifications).room, 50),
    );
  }

  function membershipOf(room: MockRoom, userId: string, state = stateAt(room)): string | null {
    const event = state.get(stateKey('m.room.member', userId));
    return typeof event?.content.membership === 'string' ? event.content.membership : null;
  }

  /** Current members, including left members so kicks can be asserted. */
  function memberStates(roomId: string): MockRoomMember[] {
    const room = roomById(roomId);
    const state = stateAt(room);
    const powerLevels = powerLevelsAt(state);
    const result: MockRoomMember[] = [];
    for (const event of state.values()) {
      if (event.type !== 'm.room.member' || typeof event.state_key !== 'string') continue;
      const membership = event.content.membership;
      if (typeof membership !== 'string') continue;
      const displayName = event.content.displayname;
      result.push({
        userId: event.state_key,
        membership: membership as MockRoomMember['membership'],
        powerLevel: powerLevelOf(powerLevels, event.state_key),
        ...(typeof displayName === 'string' ? {displayName} : {}),
      });
    }
    return result.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  }

  type LazyLoadFilter = {
    lazy_load_members?: unknown;
    include_redundant_members?: unknown;
  };
  type EventFilter = LazyLoadFilter & {
    limit?: unknown;
    unread_thread_notifications?: unknown;
    types?: unknown;
    not_types?: unknown;
    rooms?: unknown;
    not_rooms?: unknown;
  };
  type RoomFilter = LazyLoadFilter & {
    timeline?: EventFilter;
    state?: EventFilter;
    rooms?: unknown;
    not_rooms?: unknown;
    include_leave?: unknown;
  };

  /** The room part of the inline filter or of a filter id a `/sync` names. */
  function roomFilter(filter: string | null): RoomFilter {
    let definition: Record<string, unknown> | undefined;
    if (filter?.startsWith('{')) definition = JSON.parse(filter) as Record<string, unknown>;
    else if (filter) definition = filters[Number(filter)];
    return (definition?.room ?? {}) as RoomFilter;
  }

  /** `/messages` takes a RoomEventFilter directly, without the `room` wrapper. */
  function messageFilter(filter: string | null): EventFilter {
    return filter ? (JSON.parse(filter) as EventFilter) : {};
  }

  function stringList(value: unknown): string[] | undefined {
    return Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : undefined;
  }

  /** Tuwunel compares event types exactly; a `*` is not a wildcard here. */
  function eventMatches(event: MockEvent, filter: EventFilter | undefined): boolean {
    const notTypes = stringList(filter?.not_types);
    if (notTypes?.includes(event.type)) return false;
    const types = stringList(filter?.types);
    return types === undefined || types.includes(event.type);
  }

  function roomMatches(roomId: string, filter: RoomFilter): boolean {
    const notRooms = stringList(filter.not_rooms);
    if (notRooms?.includes(roomId)) return false;
    const included = stringList(filter.rooms);
    return included === undefined || included.includes(roomId);
  }

  /** Device and room scope of Tuwunel's lazy-loading witness rows. */
  function lazyScope(request: MockRequest, roomId: string): string {
    const device = deviceOf(request);
    return JSON.stringify([device?.userId ?? userId, device?.deviceId ?? null, roomId]);
  }

  /**
   * Returns the candidates Tuwunel sends and advances their witness rows.
   * Official default builds retain every candidate through `element_hacks`.
   * Without it, an unseen member and the intermediate zero position are sent
   * once more; a later position suppresses redundant events unless requested.
   */
  function witnessMembers(
    request: MockRequest,
    roomId: string,
    candidates: Iterable<string>,
    token: number,
    includeRedundant: boolean,
  ): Set<string> {
    const scope = lazyScope(request, roomId);
    let seenByMember = lazyLoadedMembers.get(scope);
    if (!seenByMember) {
      seenByMember = new Map<string, number>();
      lazyLoadedMembers.set(scope, seenByMember);
    }
    const retained = new Set<string>();
    for (const memberId of new Set(candidates)) {
      const seen = seenByMember.get(memberId);
      if (
        options.elementHacks !== false ||
        includeRedundant ||
        seen === undefined ||
        seen === 0 ||
        seen === token
      ) {
        retained.add(memberId);
      }
      if (seen === undefined) seenByMember.set(memberId, 0);
      else if (seen === 0) seenByMember.set(memberId, token);
    }
    return retained;
  }

  /** Timeline limit of a `/sync` filter, 10 like a homeserver without one. */
  function timelineLimit(filter: RoomFilter): number {
    const limit = filter.timeline?.limit;
    return typeof limit === 'number' && Number.isFinite(limit)
      ? Math.max(0, Math.min(100, Math.trunc(limit)))
      : 10;
  }

  /** A v3 summary with counts and joined heroes; invited-only peers omit heroes. */
  function roomSummary(room: MockRoom): Record<string, unknown> {
    const members = new Map<string, string>();
    for (const event of room.events) {
      if (event.type !== 'm.room.member' || typeof event.state_key !== 'string') continue;
      const membership = event.content.membership;
      if (typeof membership === 'string') members.set(event.state_key, membership);
    }
    let joined = 0;
    let invited = 0;
    const heroes: string[] = [];
    for (const [memberId, membership] of members) {
      if (membership === 'join') {
        joined += 1;
        if (memberId !== userId) heroes.push(memberId);
      } else if (membership === 'invite') invited += 1;
    }
    heroes.sort();
    return {
      // Tuwunel omits heroes when all other members are only invited.
      ...(heroes.length > 0 ? {'m.heroes': heroes.slice(0, 5)} : {}),
      'm.joined_member_count': joined,
      'm.invited_member_count': invited,
    };
  }

  function syncResponse(request: MockRequest, params: URLSearchParams): MockResponse {
    const since = params.has('since') ? Number(params.get('since')) : null;
    const initial = since === null || since === 0;
    const nextBatch = stream;
    const filter = roomFilter(params.get('filter'));
    const limit = timelineLimit(filter);
    const lazyLoadMembers = filter.state?.lazy_load_members === true;
    const includeRedundantMembers = filter.state?.include_redundant_members === true;
    const stateAfterField =
      params.get('use_state_after') === 'true'
        ? 'state_after'
        : params.get('org.matrix.msc4222.use_state_after') === 'true'
          ? 'org.matrix.msc4222.state_after'
          : null;
    const join: Record<string, unknown> = {};
    const invite: Record<string, unknown> = {};
    const leave: Record<string, unknown> = {};

    for (const room of rooms.values()) {
      if (!roomMatches(room.id, filter)) continue;
      const firstNew = since === null ? 0 : room.streamPositions.findIndex((at) => at > since);
      const hasNew = firstNew !== -1 && room.events.length > 0;

      if (room.membership === 'invite') {
        // Invite state is keyed by the invitation, not by later room history.
        const due = initial
          ? room.inviteAt <= nextBatch
          : room.inviteAt > since! && room.inviteAt <= nextBatch;
        if (due) invite[room.id] = {invite_state: {events: room.inviteState}};
        continue;
      }
      if (room.membership === 'leave') {
        const due = initial
          ? filter.include_leave === true &&
            room.leaveAt !== undefined &&
            room.leaveAt <= nextBatch
          : room.leaveAt !== undefined && room.leaveAt > since! && room.leaveAt <= nextBatch;
        if (!due) continue;
        // A departure is delivered once. As in Tuwunel, a zero limit still
        // leaves room for the member event which tells the client about it.
        const leaveLimit = Math.max(1, limit);
        const from = hasNew
          ? Math.max(firstNew, room.events.length - leaveLimit)
          : room.events.length;
        const rawEvents = hasNew ? room.events.slice(from) : [];
        leave[room.id] = {
          timeline: {
            events: rawEvents.filter((event) => eventMatches(event, filter.timeline)),
            limited: hasNew && from > firstNew,
            ...(rawEvents.length > 0 ? {prev_batch: `t${from}`} : {}),
          },
          state: {events: []},
          account_data: {events: []},
        };
        continue;
      }

      const joining = room.joinPending;
      // A fresh join can expose just our own membership event. The token
      // points before it, so /messages supplies the hidden history afterwards.
      let from: number;
      let rawTimeline: MockEvent[];
      let limited: boolean;
      if (joining) {
        from = Math.max(0, room.events.length - 1);
        rawTimeline = room.events.slice(from);
        limited = from > 0;
      } else if (hasNew && limit === 0) {
        // Tuwunel's zero-limit window has no PDUs and is therefore quiet for
        // notification-count purposes, even though it is marked limited.
        from = room.events.length;
        rawTimeline = [];
        limited = true;
      } else if (hasNew) {
        from = Math.max(firstNew, room.events.length - limit);
        rawTimeline = room.events.slice(from);
        limited = from > firstNew;
      } else {
        from = room.events.length;
        rawTimeline = [];
        limited = false;
      }
      // The type filter is applied after choosing the window. In particular,
      // the counter gate below still sees rawTimeline, as Tuwunel does.
      const timelineEvents = rawTimeline.filter((event) => eventMatches(event, filter.timeline));
      const hasTimeline = rawTimeline.length > 0 || limited || joining;
      const timeline: Record<string, unknown> = {
        events: timelineEvents,
        limited,
        ...(rawTimeline.length > 0 || joining ? {prev_batch: `t${from}`} : {}),
      };
      const ephemeral: unknown[] = [];
      if (room.readUpTo && (initial || room.readUpTo.at > since!)) {
        const receiptType = room.readUpTo.receiptType ?? 'm.read';
        ephemeral.push({
          type: 'm.receipt',
          content: {
            [room.readUpTo.eventId]: {
              [receiptType]: {
                [userId]: {
                  ts: clock,
                  ...(room.readUpTo.threadId ? {thread_id: room.readUpTo.threadId} : {}),
                },
              },
            },
          },
        });
      }

      // Tuwunel witnesses the senders in the unfiltered timeline (and receipts),
      // not every member in the room. Initial sync resets this device's rows.
      let witnessed: Set<string> | null = null;
      if (lazyLoadMembers) {
        if (initial) lazyLoadedMembers.delete(lazyScope(request, room.id));
        const candidates = new Set(rawTimeline.map((event) => event.sender));
        if (ephemeral.length > 0) candidates.add(userId);
        witnessed = witnessMembers(
          request,
          room.id,
          candidates,
          since ?? 0,
          includeRedundantMembers,
        );
      }
      const retainedMembers = witnessed ?? new Set<string>();
      const currentState = stateAt(room);
      const fullState = initial || limited || joining;
      const timelineIds = new Set(timelineEvents.map((event) => event.event_id));

      // Legacy state contains the state before a full/limited timeline. On an
      // incremental round it also contains changed state which the timeline
      // filter removed, so a message-only timeline does not hide membership or
      // name changes from the notification poller.
      const stateEvents = new Map<string, MockEvent>();
      if (!stateAfterField && fullState) {
        for (const event of room.events.slice(0, from)) {
          if (isState(event)) stateEvents.set(stateKey(event.type, event.state_key), event);
        }
        for (const event of rawTimeline) {
          if (!isState(event) || timelineIds.has(event.event_id)) continue;
          const key = stateKey(event.type, event.state_key);
          const current = currentState.get(key);
          if (current) stateEvents.set(key, current);
        }
      } else if (!stateAfterField && hasNew) {
        const previousState = stateAt(room, since);
        for (const [key, event] of currentState) {
          if (previousState.get(key) !== event && !timelineIds.has(event.event_id)) {
            stateEvents.set(key, event);
          }
        }
      }

      // MSC4222 state_after describes the end of the timeline. A full lazy
      // state contains only its non-member events, our own membership and the
      // witnessed members. An incremental MSC4222 delta also keeps changed
      // members which the witness will not add again.
      const stateAfterEvents = new Map<string, MockEvent>();
      if (stateAfterField) {
        const stateFrom = fullState ? 0 : hasNew ? firstNew : room.events.length;
        for (const event of room.events.slice(stateFrom)) {
          if (isState(event)) stateAfterEvents.set(stateKey(event.type, event.state_key), event);
        }
      }
      const visibleState = (candidates: Map<string, MockEvent>, after: boolean) => {
        const visible = new Map<string, MockEvent>();
        for (const [key, event] of candidates) {
          const memberId = event.type === 'm.room.member' ? event.state_key : undefined;
          if (
            !lazyLoadMembers ||
            memberId === undefined ||
            memberId === userId ||
            (after && !fullState && !retainedMembers.has(memberId))
          ) {
            visible.set(key, event);
          }
        }
        for (const memberId of retainedMembers) {
          if (memberId === userId) continue;
          const key = stateKey('m.room.member', memberId);
          const event = currentState.get(key);
          if (event && !visible.has(key)) visible.set(key, event);
        }
        return [...visible.values()].filter((event) => eventMatches(event, filter.state));
      };
      const visibleStateAfter = visibleState(stateAfterEvents, stateAfterField !== null);
      const visibleStateBefore = visibleState(stateEvents, false);
      const membershipChanged = [
        ...rawTimeline,
        ...stateEvents.values(),
        ...stateAfterEvents.values(),
      ].some((event) => event.type === 'm.room.member');
      const includeSummary = fullState || membershipChanged;

      // Counts are a delta. A busy window is judged before type filtering.
      // This fixture treats an initial non-zero-limit answer as a full snapshot
      // (including zeroes), while an initial zero-limit answer stays quiet.
      // Zeroes otherwise need a newer read cursor or an explicit setUnread.
      const readAfterSince =
        room.notificationReadAt !== undefined && room.notificationReadAt > (since ?? 0);
      const readInWindow =
        since !== null && readAfterSince && room.notificationReadAt! <= nextBatch;
      const threadReadAfterSince = [...room.threadNotificationReadAt.values()].some(
        (at) => at > (since ?? 0),
      );
      const threadReadInWindow =
        since !== null &&
        [...room.threadNotificationReadAt.values()].some((at) => at > since && at <= nextBatch);
      const published =
        room.unreadPublishedAt !== undefined &&
        (initial || room.unreadPublishedAt > (since ?? 0)) &&
        room.unreadPublishedAt <= nextBatch;
      const busy = limit > 0 && rawTimeline.length > 0;
      const sendCounts =
        published || busy || readInWindow || threadReadInWindow || (initial && limit > 0);
      const sendZero =
        published || readAfterSince || threadReadAfterSince || (initial && limit > 0);
      const wantThreadUnread = filter.timeline?.unread_thread_notifications === true;
      const threadTotal = [...room.threadUnread.values()].reduce((sum, count) => sum + count, 0);
      const roomTotal = room.unread + (wantThreadUnread ? 0 : threadTotal);
      const unread: Record<string, number> = {};
      if (sendCounts) {
        if (roomTotal !== 0 || sendZero) unread.notification_count = roomTotal;
        if (room.highlight !== 0 || sendZero) unread.highlight_count = room.highlight;
      }

      const hasRoomUpdate =
        hasTimeline ||
        visibleStateBefore.length > 0 ||
        visibleStateAfter.length > 0 ||
        ephemeral.length > 0 ||
        Object.keys(unread).length > 0 ||
        includeSummary;
      const threadZeroAdmitted = new Map<string, boolean>(
        [...room.threadUnread.keys()].map((root) => {
          const readAt = room.threadNotificationReadAt.get(root);
          return [
            root,
            initial ||
              busy ||
              (readAt !== undefined && readAt > (since ?? 0) && readAt <= nextBatch),
          ] as const;
        }),
      );
      const sendThreads =
        wantThreadUnread &&
        (hasRoomUpdate || [...threadZeroAdmitted.values()].some((admitted) => admitted));
      const threadUnread: Record<string, {notification_count: number; highlight_count: number}> = {};
      if (sendThreads) {
        for (const [root, count] of room.threadUnread) {
          if (count !== 0 || threadZeroAdmitted.get(root)) {
            threadUnread[root] = {notification_count: count, highlight_count: 0};
          }
        }
      }

      if (!hasRoomUpdate && Object.keys(threadUnread).length === 0) continue;
      join[room.id] = {
        timeline,
        ...(stateAfterField
          ? {[stateAfterField]: {events: visibleStateAfter}}
          : {state: {events: visibleStateBefore}}),
        ephemeral: {events: ephemeral},
        account_data: {events: []},
        ...(Object.keys(unread).length > 0 ? {unread_notifications: unread} : {}),
        ...(Object.keys(threadUnread).length > 0
          ? {unread_thread_notifications: threadUnread}
          : {}),
        ...(includeSummary ? {summary: roomSummary(room)} : {}),
      };
      room.joinPending = false;
    }

    const accountDataEvents =
      directChangedAt !== null &&
      (initial || directChangedAt > since!) &&
      directChangedAt <= nextBatch
        ? [
            {
              type: 'm.direct',
              content: Object.fromEntries(
                Object.entries(direct).map(([userId, roomIds]) => [userId, [...roomIds]]),
              ),
            },
          ]
        : [];

    return json(200, {
      next_batch: String(nextBatch),
      rooms: {join, invite, leave},
      account_data: {events: accountDataEvents},
      presence: {events: []},
      to_device: {events: []},
    });
  }

  function messages(room: MockRoom, request: MockRequest, params: URLSearchParams): MockResponse {
    if (params.get('dir') !== 'b') return matrixError(400, 'M_INVALID_PARAM', 'Only dir=b');
    const from = Number((params.get('from') ?? '').replace(/^t/, ''));
    const limit = Number(params.get('limit') ?? 10);
    if (!Number.isInteger(from) || from < 0 || from > room.events.length) {
      return matrixError(400, 'M_INVALID_PARAM', 'Invalid from token');
    }
    const start = Math.max(0, from - limit);
    const chunk = room.events.slice(start, from).reverse();
    const filter = messageFilter(params.get('filter'));
    let state: MockEvent[] = [];
    if (filter.lazy_load_members === true) {
      const candidates = new Set(chunk.map((event) => event.sender));
      if (room.readUpTo && chunk.some((event) => event.event_id === room.readUpTo?.eventId)) {
        candidates.add(userId);
      }
      const witnessed = witnessMembers(
        request,
        room.id,
        candidates,
        from,
        filter.include_redundant_members === true,
      );
      const currentState = stateAt(room);
      state = [...witnessed].sort().flatMap((memberId) => {
        const event = currentState.get(stateKey('m.room.member', memberId));
        return event ? [event] : [];
      });
    }
    // Unlike sync events, Tuwunel's room-format events name their room. The
    // SDK requires it when it applies the member events to a RoomState.
    const inRoom = (event: MockEvent) => ({...event, room_id: room.id});
    return json(200, {
      start: `t${from}`,
      chunk: chunk.map(inRoom),
      state: state.map(inRoom),
      // No `end`: the start of the room is reached.
      ...(start > 0 ? {end: `t${start}`} : {}),
    });
  }

  function markRead(
    room: MockRoom,
    eventId: string | undefined,
    receiptType: 'm.read' | 'm.read.private' = 'm.read',
    force = false,
    threadId?: string,
  ): void {
    if (!force && eventId && room.readUpTo && room.readUpTo.threadId === threadId) {
      const previous = room.events.findIndex((event) => event.event_id === room.readUpTo?.eventId);
      const incoming = room.events.findIndex((event) => event.event_id === eventId);
      // Tuwunel allocates no new stream position for a receipt which does not
      // advance. Unknown ids retain the mock's permissive endpoint behavior.
      if (
        room.readUpTo.eventId === eventId ||
        (previous >= 0 && incoming >= 0 && incoming <= previous)
      ) {
        return;
      }
    }
    const at = ++stream;
    if (eventId) {
      room.readUpTo = {
        eventId,
        at,
        ...(receiptType === 'm.read' ? {} : {receiptType}),
        ...(threadId ? {threadId} : {}),
      };
    }
    if (threadId === undefined || threadId === 'main') {
      room.notificationReadAt = at;
      room.unread = 0;
      room.highlight = 0;
    }
    if (threadId === undefined) {
      // `/read_markers` is unthreaded and clears the room and every thread.
      room.threadUnread.clear();
      room.threadNotificationReadAt.clear();
    } else if (threadId !== 'main' && eventId !== threadId) {
      room.threadUnread.set(threadId, 0);
      room.threadNotificationReadAt.set(threadId, at);
    }
    room.changedAt = at;
    changed();
  }

  /** Marks a room read by another client, without logging a request. */
  function readElsewhere(roomId: string, eventId?: string): void {
    const room = roomById(roomId);
    // The explicit helper always performs the requested reset, even after a
    // synthetic setUnread which did not add a newer event.
    markRead(room, eventId ?? room.events.at(-1)?.event_id, 'm.read', true);
  }

  function parseBody(request: MockRequest): Record<string, unknown> {
    try {
      const body: unknown = JSON.parse(request.body ?? '{}');
      return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  /** Creates a room with Tuwunel's version-12 and preset defaults. */
  function createRoom(request: MockRequest): MockResponse {
    const body = parseBody(request);
    const sender = deviceOf(request)?.userId ?? userId;
    const roomVersion = typeof body.room_version === 'string' ? body.room_version : '12';
    const privilegedCreators = !preHydraRoomVersions.has(roomVersion);
    const preset =
      typeof body.preset === 'string'
        ? body.preset
        : body.visibility === 'public'
          ? 'public_chat'
          : 'private_chat';
    const invites = Array.isArray(body.invite)
      ? body.invite.filter((invite): invite is string => typeof invite === 'string')
      : [];

    let alias: string | null = null;
    if (body.room_alias_name !== undefined) {
      const aliasName = body.room_alias_name;
      if (
        typeof aliasName !== 'string' ||
        aliasName === '' ||
        aliasName.includes(':') ||
        /\s/.test(aliasName)
      ) {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid room alias name');
      }
      alias = `#${aliasName}:${serverName}`;
      if ([...rooms.values()].some((room) => room.alias === alias)) {
        return matrixError(400, 'M_ROOM_IN_USE', 'Room alias already exists');
      }
    }

    const creationContent = asRecord(body.creation_content);
    const additionalCreators: string[] = [];
    if (privilegedCreators && Array.isArray(creationContent.additional_creators)) {
      for (const creator of creationContent.additional_creators) {
        if (typeof creator === 'string') additionalCreators.push(creator);
      }
    }
    if (privilegedCreators && preset === 'trusted_private_chat') {
      additionalCreators.push(...invites);
    }

    // Ruma's defaults plus the protective event levels added by Tuwunel.
    const defaultEvents: Record<string, number> = {
      'm.room.power_levels': 100,
      'm.room.server_acl': 100,
      'm.room.encryption': 100,
      'm.room.history_visibility': 100,
      'm.room.tombstone': privilegedCreators ? 150 : 100,
      'org.matrix.msc3381.poll.response': 0,
      'm.poll.response': 0,
    };
    if (preset === 'public_chat') {
      Object.assign(defaultEvents, {
        'm.call.invite': 50,
        'm.call': 50,
        'm.call.member': 50,
        'org.matrix.msc3401.call': 50,
        'org.matrix.msc3401.call.member': 50,
      });
    }
    const defaultUsers: Record<string, number> = privilegedCreators ? {} : {[sender]: 100};
    if (!privilegedCreators && preset === 'trusted_private_chat') {
      for (const invite of invites) defaultUsers[invite] = 100;
    }
    const defaults: Record<string, unknown> = {
      ban: 50,
      events: defaultEvents,
      events_default: 0,
      invite: preset === 'public_chat' ? 50 : 0,
      kick: 50,
      redact: 50,
      state_default: 50,
      users: defaultUsers,
      users_default: 0,
      notifications: {room: 50},
    };
    // Deliberately shallow: an `events` or `users` override replaces the map.
    const powerLevels = {...defaults, ...asRecord(body.power_level_content_override)};
    if (privilegedCreators) {
      const users = asRecord(powerLevels.users);
      const creators = new Set([sender, ...additionalCreators]);
      if ([...creators].some((creator) => Object.hasOwn(users, creator))) {
        return matrixError(
          400,
          'M_INVALID_PARAM',
          'creator user IDs are not allowed in the `users` field',
        );
      }
    }

    const initialState: MockEventInput[] = [];
    if (body.initial_state !== undefined && !Array.isArray(body.initial_state)) {
      return matrixError(400, 'M_INVALID_PARAM', 'initial_state must be an array');
    }
    for (const value of (body.initial_state as unknown[] | undefined) ?? []) {
      const event = asRecord(value);
      if (typeof event.type !== 'string') {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid initial state event');
      }
      if (event.type === 'm.room.encryption') {
        return matrixError(403, 'M_FORBIDDEN', 'Encryption is disabled on this homeserver');
      }
      const content = asRecord(event.content);
      if (Object.keys(content).length === 0) continue;
      initialState.push({
        type: event.type,
        sender,
        state_key: typeof event.state_key === 'string' ? event.state_key : '',
        content,
      });
    }
    const hasInitial = (type: string) =>
      initialState.some((event) => event.type === type && event.state_key === '');
    const events: MockEventInput[] = [];
    if (!hasInitial('m.room.join_rules')) {
      events.push({
        type: 'm.room.join_rules',
        sender,
        state_key: '',
        content: {join_rule: preset === 'public_chat' ? 'public' : 'invite'},
      });
    }
    if (!hasInitial('m.room.history_visibility')) {
      events.push({
        type: 'm.room.history_visibility',
        sender,
        state_key: '',
        content: {history_visibility: 'shared'},
      });
    }
    if (preset !== 'public_chat' && !hasInitial('m.room.guest_access')) {
      events.push({
        type: 'm.room.guest_access',
        sender,
        state_key: '',
        content: {guest_access: 'can_join'},
      });
    }
    events.push(...initialState);
    if (body.name !== undefined) {
      if (typeof body.name !== 'string') {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid room name');
      }
      events.push({type: 'm.room.name', sender, state_key: '', content: {name: body.name}});
    }
    if (body.topic !== undefined) {
      if (typeof body.topic !== 'string') {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid room topic');
      }
      events.push({type: 'm.room.topic', sender, state_key: '', content: {topic: body.topic}});
    }

    const roomId = `!room${++createdRoomCounter}:${serverName}`;
    const isDirect = body.is_direct === true;
    const members: Record<string, string | MockMemberInput> = {
      [sender]: {
        membership: 'join',
        sender,
        isDirect,
        ...(accounts.has(sender) ? {displayName: accounts.get(sender)} : {}),
      },
    };
    for (const invite of invites) {
      members[invite] = {
        membership: 'invite',
        sender,
        isDirect,
        ...(accounts.has(invite) ? {displayName: accounts.get(invite)} : {}),
      };
    }
    addRoom({
      id: roomId,
      ...(alias ? {alias} : {}),
      creator: sender,
      roomVersion,
      additionalCreators,
      members,
      powerLevels,
      events,
    });
    createdRooms.push(roomId);
    return json(200, {room_id: roomId});
  }

  /** The requests of the chat; null if the path is none of them. */
  function clientApi(request: MockRequest, path: string, url: URL): MockResponse | null {
    const {method} = request;
    if (method === 'GET' && path === '/_matrix/client/versions') {
      return json(200, {
        versions: [
          'v1.1',
          'v1.2',
          'v1.3',
          'v1.4',
          'v1.5',
          'v1.6',
          'v1.7',
          'v1.8',
          'v1.9',
          'v1.10',
          'v1.11',
        ],
        unstable_features: {},
      });
    }
    const authenticated =
      path.startsWith('/_matrix/client/v3/') || path.startsWith('/_matrix/client/v1/media/');
    if (!authenticated || path === '/_matrix/client/v3/account/whoami') return null;
    if (!deviceOf(request)) return matrixError(401, 'M_UNKNOWN_TOKEN', 'Unknown access token');

    const rest = path.startsWith('/_matrix/client/v3/')
      ? path.slice('/_matrix/client/v3'.length)
      : path.slice('/_matrix/client/v1'.length);
    const segments = rest.split('/').slice(1).map(decodeURIComponent);

    if (
      method === 'GET' &&
      segments[0] === 'directory' &&
      segments[1] === 'room' &&
      segments.length === 3
    ) {
      const room = [...rooms.values()].find((candidate) => candidate.alias === segments[2]);
      return room
        ? json(200, {room_id: room.id, servers: [serverName]})
        : matrixError(404, 'M_NOT_FOUND', 'Room with alias not found');
    }
    if (method === 'POST' && rest === '/createRoom') return createRoom(request);
    if (
      segments[0] === 'user' &&
      segments[1] === userId &&
      segments[2] === 'account_data' &&
      segments[3] === 'm.direct'
    ) {
      if (method === 'GET') {
        return directChangedAt === null
          ? matrixError(404, 'M_NOT_FOUND', 'No such account data')
          : json(200, direct);
      }
      if (method === 'PUT') {
        setDirect(parseBody(request) as Record<string, string[]>);
        return json(200, {});
      }
    }
    if (method === 'GET' && segments[0] === 'profile' && segments.length === 2) {
      const displayName = accounts.get(segments[1]);
      return displayName === undefined
        ? matrixError(404, 'M_NOT_FOUND', 'Profile was not found')
        : json(200, {displayname: displayName});
    }
    if (method === 'GET' && rest === '/sync') return syncResponse(request, url.searchParams);
    if (method === 'GET' && rest === '/pushrules/') {
      return json(200, defaultPushRules(userId, mutedRooms));
    }
    if (method === 'GET' && rest === '/capabilities') return json(200, {capabilities: {}});
    if (method === 'POST' && segments[0] === 'user' && segments[2] === 'filter') {
      filters.push(parseBody(request));
      return json(200, {filter_id: String(filters.length - 1)});
    }
    if (method === 'GET' && segments[0] === 'media') {
      const content = media.get(`${segments[2]}/${segments[3]}`);
      if (!content) return matrixError(404, 'M_NOT_FOUND', 'No such medium');
      return {status: 200, headers: {...cors, 'Content-Type': content.type}, body: content.body};
    }
    if (method === 'POST' && segments[0] === 'join') {
      const room = rooms.get(segments[1]);
      if (room?.membership !== 'invite') return matrixError(403, 'M_FORBIDDEN', 'Not invited');
      room.membership = 'join';
      // The historical events are already stored. The next sync supplies a
      // limited timeline and its prev_batch instead of replaying invite state.
      append(room, {
        type: 'm.room.member',
        sender: userId,
        state_key: userId,
        content: {membership: 'join', displayname: userId.slice(1).split(':')[0]},
      });
      room.joinPending = true;
      room.leaveAt = undefined;
      room.notificationReadAt = stream;
      room.changedAt = stream;
      changed();
      return json(200, {room_id: room.id});
    }
    if (segments[0] !== 'rooms') return null;

    const room = rooms.get(segments[1]);
    const action = segments[2];
    if (!room) return matrixError(404, 'M_NOT_FOUND', 'Unknown room');
    if (method === 'POST' && action === 'leave') {
      if (room.membership === 'join') {
        append(room, {type: 'm.room.member', state_key: userId, content: {membership: 'leave'}});
      }
      room.membership = 'leave';
      room.changedAt = ++stream;
      room.leaveAt = room.changedAt;
      changed();
      return json(200, {});
    }
    if (method === 'POST' && action === 'forget') {
      rooms.delete(room.id);
      return json(200, {});
    }
    if (room.membership !== 'join') return matrixError(403, 'M_FORBIDDEN', 'Not in the room');
    const sender = deviceOf(request)?.userId ?? userId;
    const state = stateAt(room);
    const powerLevels = powerLevelsAt(state);
    const senderLevel = powerLevelOf(powerLevels, sender);

    if (method === 'POST' && action === 'invite') {
      const target = parseBody(request).user_id;
      if (typeof target !== 'string' || target === '') {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid user id');
      }
      if (
        membershipOf(room, sender, state) !== 'join' ||
        senderLevel < integerOr(powerLevels.content.invite, 0)
      ) {
        return matrixError(403, 'M_FORBIDDEN', 'Not allowed to invite');
      }
      const displayName = accounts.get(target);
      append(room, {
        type: 'm.room.member',
        sender,
        state_key: target,
        content: {
          membership: 'invite',
          ...(displayName !== undefined ? {displayname: displayName} : {}),
        },
      });
      room.changedAt = stream;
      changed();
      return json(200, {});
    }
    if (method === 'POST' && action === 'kick') {
      const target = parseBody(request).user_id;
      if (typeof target !== 'string' || target === '') {
        return matrixError(400, 'M_INVALID_PARAM', 'Invalid user id');
      }
      const targetMembership = membershipOf(room, target, state);
      if (
        membershipOf(room, sender, state) !== 'join' ||
        senderLevel < integerOr(powerLevels.content.kick, 50) ||
        (targetMembership !== 'join' && targetMembership !== 'invite') ||
        senderLevel <= powerLevelOf(powerLevels, target)
      ) {
        return matrixError(403, 'M_FORBIDDEN', 'Not allowed to kick');
      }
      append(room, {
        type: 'm.room.member',
        sender,
        state_key: target,
        content: {membership: 'leave'},
      });
      if (target === userId) {
        room.membership = 'leave';
        room.leaveAt = stream;
      }
      room.changedAt = stream;
      changed();
      return json(200, {});
    }
    if (action === 'state' && typeof segments[3] === 'string') {
      const eventType = segments[3];
      const key = segments[4] ?? '';
      if (method === 'GET') {
        const event = state.get(stateKey(eventType, key));
        return event
          ? json(200, event.content)
          : matrixError(404, 'M_NOT_FOUND', 'State event not found');
      }
      if (method === 'PUT') {
        if (eventType === 'm.room.encryption') {
          return matrixError(403, 'M_FORBIDDEN', 'Encryption is disabled on this homeserver');
        }
        const content = parseBody(request);
        if (eventType === 'm.room.power_levels' && powerLevels.privilegedCreators) {
          const users = asRecord(content.users);
          if ([...powerLevels.creators].some((creator) => Object.hasOwn(users, creator))) {
            return matrixError(
              400,
              'M_INVALID_PARAM',
              'creator user IDs are not allowed in the `users` field',
            );
          }
        }
        if (
          membershipOf(room, sender, state) !== 'join' ||
          senderLevel < requiredEventLevel(powerLevels, eventType) ||
          (eventType === 'm.room.power_levels' &&
            !powerLevelsChangeAllowed(powerLevels, content, senderLevel))
        ) {
          return matrixError(403, 'M_FORBIDDEN', 'Not allowed to send this state event');
        }
        const event = append(room, {type: eventType, sender, state_key: key, content});
        room.changedAt = stream;
        changed();
        return json(200, {event_id: event.event_id});
      }
    }
    if (method === 'GET' && action === 'messages') {
      return messages(room, request, url.searchParams);
    }
    if (method === 'GET' && action === 'members') {
      // Current member state, optionally at the numeric next_batch token the
      // SDK passes as `at`, with both filters supported by Tuwunel.
      const at = url.searchParams.get('at');
      const atStream = at && /^\d+$/.test(at) ? Number(at) : null;
      const current = new Map<string, MockEvent>();
      for (let index = 0; index < room.events.length; index++) {
        const event = room.events[index];
        if (atStream !== null && room.streamPositions[index] > atStream) continue;
        if (event.type === 'm.room.member' && typeof event.state_key === 'string') {
          current.set(event.state_key, event);
        }
      }
      const membership = url.searchParams.get('membership');
      const notMembership = url.searchParams.get('not_membership');
      const chunk = [...current.values()]
        .filter((event) => !membership || event.content.membership === membership)
        .filter((event) => !notMembership || event.content.membership !== notMembership)
        .map((event) => ({...event, room_id: room.id}));
      return json(200, {chunk});
    }
    if (method === 'PUT' && action === 'send') {
      // Like Tuwunel: encryption is switched off at the server.
      if (segments[3] === 'm.room.encrypted') {
        return matrixError(403, 'M_FORBIDDEN', 'Encryption is disabled on this homeserver.');
      }
      const eventType = segments[3];
      if (
        membershipOf(room, sender, state) !== 'join' ||
        senderLevel < requiredTimelineEventLevel(powerLevels, eventType)
      ) {
        return matrixError(403, 'M_FORBIDDEN', 'Not allowed to send this event');
      }
      const event = append(room, {type: eventType, content: parseBody(request)}, segments[4]);
      if (event.sender === userId && event.type !== 'm.reaction') {
        // Tuwunel stages the sender's own read together with the event, but a
        // reaction neither notifies nor marks the room as read.
        room.notificationReadAt = stream;
        room.unread = 0;
        room.highlight = 0;
        room.threadUnread.clear();
        room.threadNotificationReadAt.clear();
      }
      room.changedAt = stream;
      changed();
      return json(200, {event_id: event.event_id});
    }
    if (method === 'POST' && action === 'read_markers') {
      const body = parseBody(request);
      const publicRead = typeof body['m.read'] === 'string' ? body['m.read'] : undefined;
      const privateRead =
        typeof body['m.read.private'] === 'string' ? body['m.read.private'] : undefined;
      if (publicRead !== undefined || privateRead !== undefined) {
        markRead(
          room,
          publicRead ?? privateRead,
          publicRead === undefined && privateRead !== undefined ? 'm.read.private' : 'm.read',
        );
      }
      return json(200, {});
    }
    if (method === 'POST' && action === 'receipt') {
      const body = parseBody(request);
      const threadId = typeof body.thread_id === 'string' ? body.thread_id : undefined;
      markRead(
        room,
        segments[4],
        segments[3] === 'm.read.private' ? 'm.read.private' : 'm.read',
        false,
        threadId,
      );
      return json(200, {});
    }
    return null;
  }

  function answer(request: MockRequest): MockResponse {
    const url = new URL(request.url);
    if (!request.url.startsWith(`${baseUrl}/`)) {
      return json(404, {errcode: 'M_NOT_FOUND', error: 'Not the mocked homeserver'});
    }
    const path = url.pathname.slice(new URL(baseUrl).pathname.replace(/\/$/, '').length);
    if (request.method === 'OPTIONS') return {status: 204, headers: cors, body: ''};

    const failure = [...failures.keys()].find((suffix) => path.endsWith(suffix));
    if (failure) {
      const response = failures.get(failure);
      failures.delete(failure);
      return response;
    }
    const patternFailure = patternFailures.findIndex(({pattern}) => pattern.test(path));
    if (patternFailure !== -1) return patternFailures.splice(patternFailure, 1)[0].response;

    if (request.method === 'GET' && path === '/_matrix/client/v1/auth_metadata') {
      return json(200, {
        issuer: `${baseUrl}/`,
        authorization_endpoint: `${oidc}/authorize`,
        token_endpoint: `${oidc}/token`,
        registration_endpoint: `${oidc}/registration`,
        revocation_endpoint: `${oidc}/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query', 'fragment'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (request.method === 'POST' && path === '/_tuwunel/oidc/registration') {
      return register(request);
    }
    if (request.method === 'GET' && path === '/_tuwunel/oidc/authorize') {
      const result = authorize(request.url);
      if ('error' in result) return result.error;
      return {status: 302, headers: {...cors, Location: result.location}, body: ''};
    }
    if (request.method === 'POST' && path === '/_tuwunel/oidc/token') return token(request);
    if (request.method === 'POST' && path === '/_tuwunel/oidc/revoke') return revoke(request);
    if (request.method === 'GET' && path === '/_matrix/client/v3/account/whoami') {
      return whoami(request);
    }
    return (
      clientApi(request, path, url) ??
      json(404, {errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request'})
    );
  }

  /** Answers a request at once. */
  function handle(request: MockRequest): MockResponse {
    requests.push(request);
    return answer(request);
  }

  /**
   * Like `handle`, but a `/sync` that has nothing new waits (long poll): until
   * something happens, until the time the request allows (`timeout`, at most
   * `syncHoldMs`) has passed, or until `signal` aborts. Supplying `syncHoldMs`
   * also disables Tuwunel's five-second minimum so tests can use short polls.
   */
  async function respond(request: MockRequest, signal?: AbortSignal | null): Promise<MockResponse> {
    requests.push(request);
    let isSync = false;
    try {
      const url = new URL(request.url);
      isSync = request.method === 'GET' && url.pathname.endsWith('/_matrix/client/v3/sync');
      if (isSync) {
        openSyncs += 1;
        maxOpenSyncs = Math.max(maxOpenSyncs, openSyncs);
      }
      if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError');
      const since = url.searchParams.get('since');
      const requestedTimeout = Number(url.searchParams.get('timeout') ?? 30_000);
      const maximum = options.syncHoldMs ?? 90_000;
      const minimum = options.syncHoldMs === undefined ? 5_000 : 0;
      const timeout = Math.max(
        minimum,
        Math.min(Number.isFinite(requestedTimeout) ? requestedTimeout : 0, maximum),
      );
      if (isSync && since !== null && Number(since) >= stream && timeout > 0 && !unreachable) {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(done, timeout);
          const cleanup = () => {
            clearTimeout(timer);
            waiting.delete(done);
            signal?.removeEventListener('abort', abort);
          };
          function done() {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          }
          function abort() {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new DOMException('The request was aborted', 'AbortError'));
          }
          waiting.add(done);
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, {once: true});
        });
      }
      if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError');
      return answer(request);
    } finally {
      if (isSync) openSyncs -= 1;
    }
  }

  /** The mock as `fetch`. */
  async function fetchMock(input: string | URL, init?: RequestInit): Promise<Response> {
    const failed = () => new TypeError('fetch failed');
    const aborted = () => new DOMException('The request was aborted', 'AbortError');
    // Like `fetch`: an aborted request is not sent at all.
    if (init?.signal?.aborted) throw aborted();
    if (unreachable) throw failed();
    const response = await respond(
      {
        method: init?.method ?? 'GET',
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? init.body : null,
      },
      init?.signal,
    );
    if (init?.signal?.aborted) throw aborted();
    if (unreachable) throw failed();
    return new Response(response.status === 204 ? null : response.body, {
      status: response.status,
      headers: response.headers,
    });
  }

  return {
    baseUrl,
    userId,
    handle,
    respond,
    fetch: fetchMock,
    addRoom,
    addInvite,
    addEvent,
    addEdit,
    reactions,
    readElsewhere,
    roomState,
    members: memberStates,
    setDirect,
    addAccount,
    /** Current m.direct content, for assertions; change it with setDirect. */
    direct,
    /** Ids returned by createRoom, for assertions. */
    createdRooms,
    /** Rooms by id, to look at what the server holds. */
    rooms,
    /** Stores a medium for `mxc://<server>/<id>`. */
    addMedia(server: string, id: string, type: string, body: string) {
      media.set(`${server}/${id}`, {type, body});
    },
    /**
     * Adds or removes a room-specific `dont_notify` push rule. Set this before
     * the client starts, which loads `/pushrules/` before its first sync.
     */
    setRoomMuted(roomId: string, muted = true) {
      roomById(roomId);
      if (muted) mutedRooms.add(roomId);
      else mutedRooms.delete(roomId);
    },
    /**
     * Sets and explicitly publishes the unread counter of a room. Unlike a
     * natural counter-only database change, this test helper is allowed to
     * wake a quiet sync and includes zero values as well.
     */
    setUnread(roomId: string, count: number) {
      const room = rooms.get(roomId);
      if (!room) throw new Error(`the mock has no room ${roomId}`);
      room.unread = count;
      room.unreadPublishedAt = ++stream;
      room.changedAt = stream;
      changed();
    },
    /** Number of `/sync` requests currently inside `respond`. */
    openSyncs: () => openSyncs,
    /** Highest number of simultaneous `/sync` requests observed so far. */
    maxOpenSyncs: () => maxOpenSyncs,
    /**
     * Lets every request fail as if there were no network, or ends that. As
     * `fetch` the mock fails by itself; whoever answers requests with `respond`
     * (the harness) asks `isUnreachable` and lets the request fail.
     */
    setUnreachable(value: boolean) {
      unreachable = value;
      changed();
    },
    isUnreachable: () => unreachable,
    authorize,
    requests,
    /** Devices (sessions) the server knows. */
    devices,
    clients,
    /** Makes the next request whose path ends with `pathSuffix` fail with this answer. */
    failNext(pathSuffix: string, status: number, body: unknown = {error: 'server_error'}) {
      failures.set(pathSuffix, json(status, body));
    },
    /** Makes the next request whose path matches `pattern` fail with this answer. */
    failNextMatching(pattern: RegExp, status: number, body: unknown = {error: 'server_error'}) {
      patternFailures.push({pattern, response: json(status, body)});
    },
    /** Forgets all registered clients, as if the server had lost them. */
    forgetClients() {
      clients.clear();
    },
  };
}

export type MockHomeserver = ReturnType<typeof createMockHomeserver>;
