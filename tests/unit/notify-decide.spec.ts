import {describe, expect, it} from 'vitest';
import {FILE_REFERENCE_FIELD} from '../../src/files/reference';
import {
  candidatesFromNews,
  decideNotification,
  notificationKey,
  shouldClaimOpenRoomSuppression,
  type NotificationCandidate,
  type NotificationSituation,
} from '../../src/notify/decide';
import {
  applySync,
  createEmptySyncCountsState,
  type SyncNews,
  type SyncTimelineEvent,
} from '../../src/notify/syncCounts';
import type {Gettext} from '../../src/ui/messageText';

const alice = '@alice:matrix.example.org';
const bob = '@bob:matrix.example.org';
const roomId = '!room:matrix.example.org';

const $gettext: Gettext = (msgid, parameters = {}) =>
  msgid.replace(/%\{([^}]+)\}/g, (_match, key: string) => parameters[key] ?? '');

function candidate(patch: Partial<NotificationCandidate> = {}): NotificationCandidate {
  return {
    kind: 'message',
    roomId,
    roomName: 'Project',
    eventId: '$event',
    senderId: bob,
    senderName: 'Bob',
    text: 'Hello',
    own: false,
    counted: true,
    ...patch,
  };
}

function situation(
  patch: Partial<NotificationSituation> = {},
): NotificationSituation {
  return {
    enabled: true,
    permission: 'granted',
    windowFocused: false,
    documentVisible: true,
    openRoomId: null,
    ...patch,
  };
}

function event(
  id: string,
  options: {
    sender?: string;
    senderName?: string;
    type?: string;
    content?: Record<string, unknown>;
  } = {},
): SyncTimelineEvent {
  return {
    event_id: id,
    type: options.type ?? 'm.room.message',
    sender: options.sender ?? bob,
    ...(options.senderName !== undefined ? {senderName: options.senderName} : {}),
    origin_server_ts: 1_700_000_000_000,
    content: options.content ?? {msgtype: 'm.text', body: `Text ${id}`},
  };
}

describe('decideNotification', () => {
  it('requires the opt-in and granted permission', () => {
    expect(decideNotification(candidate(), situation({enabled: false}), $gettext)).toBeNull();
    for (const permission of ['default', 'denied', 'unsupported'] as const) {
      expect(
        decideNotification(candidate(), situation({permission}), $gettext),
      ).toBeNull();
    }
    expect(decideNotification(candidate(), situation(), $gettext)).toMatchObject({
      title: 'Project',
      body: 'Bob: Hello',
      silent: true,
      roomId,
    });
  });

  it('ignores own and uncounted events', () => {
    expect(decideNotification(candidate({own: true}), situation(), $gettext)).toBeNull();
    expect(
      decideNotification(candidate({counted: false}), situation(), $gettext),
    ).toBeNull();
  });

  it('suppresses only a focused, visible window with this room open', () => {
    const focused = {windowFocused: true, documentVisible: true};
    expect(
      decideNotification(candidate(), situation({...focused, openRoomId: roomId}), $gettext),
    ).toBeNull();
    expect(
      decideNotification(
        candidate(),
        situation({...focused, openRoomId: '!other:matrix.example.org'}),
        $gettext,
      ),
    ).not.toBeNull();
    expect(
      decideNotification(candidate(), situation({...focused, openRoomId: null}), $gettext),
    ).not.toBeNull();
    expect(
      decideNotification(
        candidate(),
        situation({windowFocused: true, documentVisible: false, openRoomId: roomId}),
        $gettext,
      ),
    ).not.toBeNull();
    expect(
      decideNotification(
        candidate(),
        situation({windowFocused: false, documentVisible: true, openRoomId: roomId}),
        $gettext,
      ),
    ).not.toBeNull();
  });

  it('identifies only the open-foreground case for a silent cross-tab claim', () => {
    const open = situation({
      windowFocused: true,
      documentVisible: true,
      openRoomId: roomId,
    });
    expect(shouldClaimOpenRoomSuppression(candidate(), open)).toBe(true);
    expect(shouldClaimOpenRoomSuppression(candidate({own: true}), open)).toBe(false);
    expect(shouldClaimOpenRoomSuppression(candidate({counted: false}), open)).toBe(false);
    expect(
      shouldClaimOpenRoomSuppression(candidate(), situation({...open, enabled: false})),
    ).toBe(false);
    expect(
      shouldClaimOpenRoomSuppression(
        candidate(),
        situation({...open, windowFocused: false}),
      ),
    ).toBe(false);
    expect(
      shouldClaimOpenRoomSuppression(
        candidate({kind: 'invite', eventId: ''}),
        open,
      ),
    ).toBe(false);
  });

  it('uses neutral names, the Matrix id, and a neutral empty-message text', () => {
    expect(
      decideNotification(
        candidate({roomName: '', senderName: '', text: 'Hello'}),
        situation(),
        $gettext,
      ),
    ).toMatchObject({title: 'Chat', body: `${bob}: Hello`});
    expect(
      decideNotification(candidate({text: undefined}), situation(), $gettext)?.body,
    ).toBe('New message');
    expect(
      decideNotification(candidate({text: ' \n\t '}), situation(), $gettext)?.body,
    ).toBe('New message');
  });

  it('uses checked file and folder labels instead of the message body', () => {
    const file = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'} as const;
    const folder = {id: 'storage$space!docs', name: 'Documents', kind: 'folder'} as const;
    expect(
      decideNotification(candidate({file, text: 'ignored'}), situation(), $gettext)?.body,
    ).toBe('Bob: File: Report.pdf');
    expect(
      decideNotification(candidate({file: folder}), situation(), $gettext)?.body,
    ).toBe('Bob: Folder: Documents');
  });

  it('collapses whitespace, keeps HTML as plain text, and truncates to 120 characters', () => {
    const result = decideNotification(
      candidate({text: `  first\nsecond\t${'x'.repeat(140)}`}),
      situation(),
      $gettext,
    );
    expect(result?.body.startsWith('Bob: first second ')).toBe(true);
    expect(result?.body.endsWith('…')).toBe(true);
    expect(result?.body).toHaveLength(120);
    expect(result?.body).not.toContain('\n');

    const emoji = decideNotification(
      candidate({text: 'a'.repeat(113) + '😀😀'}),
      situation(),
      $gettext,
    )?.body;
    expect(emoji).toBe(`Bob: ${'a'.repeat(113)}…`);
    expect(emoji?.length).toBeLessThanOrEqual(120);

    expect(
      decideNotification(candidate({text: '<b>Hello</b>'}), situation(), $gettext)?.body,
    ).toBe('Bob: <b>Hello</b>');
  });

  it('builds invitation content which always opens the view without a room', () => {
    const invite = candidate({
      kind: 'invite',
      eventId: '',
      text: undefined,
      roomName: '',
    });
    const content = decideNotification(
      invite,
      situation({windowFocused: true, documentVisible: true, openRoomId: roomId}),
      $gettext,
    );
    expect(content).toMatchObject({
      title: 'Chat',
      body: 'Bob invited you to a conversation',
      roomId: null,
      silent: true,
    });
    expect(content?.tag).toBe(notificationKey(invite));
    expect(
      decideNotification(
        candidate({kind: 'invite', senderId: '', senderName: ''}),
        situation(),
        $gettext,
      )?.body,
    ).toBe('You were invited to a conversation');
  });

  it('keys messages by room and event, but invitations only by room', () => {
    const first = candidate({kind: 'invite', eventId: '$one'});
    const second = candidate({kind: 'invite', eventId: '$two'});
    expect(notificationKey(first)).toBe(notificationKey(second));
    expect(notificationKey(candidate({eventId: '$one'}))).not.toBe(
      notificationKey(candidate({eventId: '$two'})),
    );
    expect(notificationKey(candidate({roomId: '!other:x'}))).not.toBe(
      notificationKey(candidate()),
    );
  });
});

describe('candidatesFromNews', () => {
  it('takes only the newest n foreign messages and excludes own events first', () => {
    const news: SyncNews = {
      rooms: [
        {
          type: 'room' as const,
          roomId,
          roomName: 'Project',
          previousUnreadCount: 4,
          unreadCount: 6,
          events: [
            event('$old', {senderName: 'Bob'}),
            event('$own', {sender: alice}),
            event('$middle', {senderName: 'Bob'}),
            event('$state', {type: 'm.room.member'}),
            event('$new', {senderName: 'Bob'}),
          ],
        },
      ],
      invites: [],
    };
    expect(candidatesFromNews(news, alice).map((item) => item.eventId)).toEqual([
      '$middle',
      '$new',
    ]);

    const one: SyncNews = {
      ...news,
      rooms: news.rooms.map((room) => ({
        ...room,
        previousUnreadCount: 5,
        unreadCount: 6,
      })),
    };
    expect(candidatesFromNews(one, alice).map((item) => item.eventId)).toEqual(['$new']);
  });

  it('reads only supported text bodies and defensively checks file references', () => {
    const reference = {id: 'storage$space!report', name: 'Report.pdf', kind: 'file'};
    const events = [
      event('$text', {content: {msgtype: 'm.text', body: 'Text'}}),
      event('$notice', {content: {msgtype: 'm.notice', body: 'Notice'}}),
      event('$emote', {content: {msgtype: 'm.emote', body: 'Waves'}}),
      event('$image', {content: {msgtype: 'm.image', body: 'Not text'}}),
      event('$file', {
        content: {
          msgtype: 'm.text',
          body: 'Report.pdf\nhttps://invalid.example/from-message',
          [FILE_REFERENCE_FIELD]: reference,
        },
      }),
      event('$bad-file', {
        content: {
          msgtype: 'm.text',
          body: 'Bad',
          [FILE_REFERENCE_FIELD]: {...reference, id: 'not-a-resource-id'},
        },
      }),
    ];
    const result = candidatesFromNews(
      {
        rooms: [
          {
            type: 'room',
            roomId,
            previousUnreadCount: 0,
            unreadCount: events.length,
            events,
          },
        ],
        invites: [],
      },
      alice,
    );
    expect(result.map((item) => item.text)).toEqual([
      'Text',
      'Notice',
      'Waves',
      undefined,
      'Report.pdf\nhttps://invalid.example/from-message',
      'Bad',
    ]);
    expect(result[4]?.file).toEqual(reference);
    expect(result[5]?.file).toBeUndefined();
    expect(
      decideNotification(result[4] as NotificationCandidate, situation(), $gettext)?.body,
    ).toBe(`${bob}: File: Report.pdf`);
  });

  it('converts invitations with an empty event id and inviter fallback data', () => {
    expect(
      candidatesFromNews(
        {
          rooms: [],
          invites: [
            {
              type: 'invite',
              roomId: '!invite:x',
              inviterId: bob,
              inviterName: 'Robert',
              isSpace: false,
            },
          ],
        },
        alice,
      ),
    ).toEqual([
      {
        kind: 'invite',
        roomId: '!invite:x',
        roomName: '',
        eventId: '',
        senderId: bob,
        senderName: 'Robert',
        own: false,
        counted: true,
      },
    ]);
  });

  it('does not notify from the first sync answer, which only sets the baseline', () => {
    const oldEvent = event('$old');
    const first = applySync(
      createEmptySyncCountsState(),
      {
        next_batch: 's1',
        rooms: {
          join: {
            [roomId]: {
              unread_notifications: {notification_count: 1},
              timeline: {events: [oldEvent]},
            },
          },
          invite: {
            '!invite:x': {
              invite_state: {
                events: [
                  {
                    type: 'm.room.member',
                    sender: bob,
                    state_key: alice,
                    content: {membership: 'invite'},
                  },
                ],
              },
            },
          },
        },
      },
      {userId: alice},
    );
    expect(first.ok).toBe(true);
    expect(first.news).toEqual({rooms: [], invites: []});
    expect(candidatesFromNews(first.news, alice)).toEqual([]);

    const second = applySync(
      first.state,
      {
        next_batch: 's2',
        rooms: {
          join: {
            [roomId]: {
              unread_notifications: {notification_count: 2},
              timeline: {events: [event('$new')]},
            },
          },
        },
      },
      {userId: alice},
    );
    expect(candidatesFromNews(second.news, alice).map((item) => item.eventId)).toEqual([
      '$new',
    ]);
  });
});
