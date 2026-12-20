import type {Page} from '@playwright/test';
import {chatUrl, expect, expectOnlyFailedRequests, homeserverUrl, signIn, test} from './fixtures';

const bob = '@bob:matrix.example.org';
const elementWebUrl = 'https://element.example.org';

const rooms = (page: Page) => page.getByTestId('matrix-chat-room');
const room = (page: Page, name: string) => rooms(page).filter({hasText: name});
const messages = (page: Page) => page.getByTestId('matrix-chat-message');
const message = (page: Page, text: string) => messages(page).filter({hasText: text});
const field = (page: Page) => page.getByRole('textbox', {name: 'Message'});

/** `count` messages of Bob, "Message 1" being the oldest. */
const manyMessages = (count: number) =>
  Array.from({length: count}, (_, index) => ({sender: bob, body: `Message ${index + 1}`}));

/** Distance of the history from its end, in pixels. */
const distanceFromEnd = (page: Page) =>
  page
    .getByTestId('matrix-chat-history')
    .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

test.describe('room list', () => {
  test('shows name, latest message, time and unread counter of the rooms', async ({
    page,
    homeserver,
  }) => {
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [{sender: bob, body: 'First'}, {sender: bob, body: 'Lunch\nat twelve?'}],
      unread: 2,
    });
    homeserver.addRoom({id: '!b:x', name: 'Beta', events: [{body: 'My own words'}]});
    await page.goto(chatUrl());
    await signIn(page);

    await expect(page.getByRole('navigation', {name: 'Rooms'})).toBeVisible();
    // Latest activity first.
    await expect(rooms(page)).toHaveCount(2);
    await expect(rooms(page).nth(0)).toContainText('Beta');
    await expect(rooms(page).nth(0)).toContainText('You: My own words');
    await expect(rooms(page).nth(1)).toContainText('Alpha');
    await expect(rooms(page).nth(1)).toContainText('Bob: Lunch at twelve?');
    await expect(rooms(page).nth(1).locator('time')).toHaveAttribute('datetime', /^20\d\d-/);

    const unread = room(page, 'Alpha').getByTestId('matrix-chat-unread');
    await expect(unread).toHaveText(/^2\s*2 unread messages$/);
    await expect(room(page, 'Beta').getByTestId('matrix-chat-unread')).toHaveCount(0);

    // The counter follows the homeserver.
    homeserver.addEvent('!a:x', {sender: bob, body: 'Hello?'});
    await expect(unread).toContainText('3 unread messages');
    await expect(rooms(page).nth(0)).toContainText('Bob: Hello?');
    await expect(page.getByTestId('matrix-chat-no-room-selected')).toContainText('No room selected');
  });

  test('keeps the open room in the address: reload and "back" work', async ({page, homeserver}) => {
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [{sender: bob, body: 'Hi Alice'}],
      unread: 1,
    });
    homeserver.addRoom({id: '!b:x', name: 'Beta', events: [{body: 'Words in Beta'}]});
    await page.goto(chatUrl());
    await signIn(page);

    await room(page, 'Alpha').click();
    await expect(page).toHaveURL(/#\/!a:x$/);
    await expect(room(page, 'Alpha')).toHaveAttribute('aria-current', 'page');
    await expect(room(page, 'Beta')).not.toHaveAttribute('aria-current');
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
    await expect(message(page, 'Hi Alice')).toContainText('Bob');

    // Looking at the room marks it as read.
    await expect(room(page, 'Alpha').getByTestId('matrix-chat-unread')).toHaveCount(0);
    await expect
      .poll(() => homeserver.requests.filter((request) => request.url.endsWith('/read_markers')))
      .toHaveLength(1);

    await page.reload();
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
    await expect(message(page, 'Hi Alice')).toBeVisible();

    await room(page, 'Beta').click();
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Beta');
    await expect(message(page, 'Words in Beta')).toBeVisible();
    await expect(message(page, 'Hi Alice')).toHaveCount(0);

    await page.goBack();
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');
    await page.goBack();
    await expect(page.getByTestId('matrix-chat-no-room-selected')).toBeVisible();
  });

  test('tells when the room of the address is not there', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    await page.goto(chatUrl());
    await signIn(page);
    await page.goto(`${chatUrl()}#/!gone:x`);
    await expect(page.getByTestId('matrix-chat-room-missing')).toContainText(
      'This room is not available',
    );
    await page.getByRole('link', {name: 'All rooms'}).click();
    await expect(page.getByTestId('matrix-chat-no-room-selected')).toBeVisible();
  });

  test('accepts an invitation: the room opens', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    await page.goto(chatUrl());
    await signIn(page);

    const invite = page.getByTestId('matrix-chat-invite');
    await expect(invite).toContainText('Planning');
    await expect(invite).toContainText('Bob invites you');
    await page.getByRole('button', {name: 'Accept the invitation to Planning'}).click();
    await expect(invite).toHaveCount(0);
    await expect(rooms(page)).toHaveCount(2);
    await expect(page).toHaveURL(/#\/!inv:x$/);
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Planning');
    expect(homeserver.rooms.get('!inv:x').membership).toBe('join');
  });

  test('accepts an invitation and fills the history without a click on Load older', async ({
    page,
    homeserver,
  }) => {
    homeserver.addInvite({
      id: '!inv:x',
      name: 'Planning',
      inviter: bob,
      inviterName: 'Bob',
      events: manyMessages(70),
    });
    await page.goto(chatUrl());
    await signIn(page);
    await page.getByRole('button', {name: 'Accept the invitation to Planning'}).click();

    await expect(page).toHaveURL(/#\/!inv:x$/);
    await expect(message(page, 'Message 70')).toBeVisible();
    await expect(message(page, 'Message 41')).toBeVisible();
    await expect(message(page, 'Message 40')).toHaveCount(0);
    expect(await distanceFromEnd(page)).toBeLessThan(2);
    const requests = homeserver.requests.filter(
      (request) => request.method === 'GET' && /\/messages\?/.test(request.url),
    );
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0].url).searchParams.get('limit')).toBe('30');
  });

  test('declines an invitation: it is gone', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    homeserver.addInvite({id: '!inv2:x', name: 'Party', inviter: bob, inviterName: 'Bob'});
    await page.goto(chatUrl());
    await signIn(page);

    await expect(page.getByTestId('matrix-chat-invite')).toHaveCount(2);
    await page.getByRole('button', {name: 'Decline the invitation to Planning'}).click();
    await expect(page.getByTestId('matrix-chat-invite')).toHaveCount(1);
    await expect(page.getByTestId('matrix-chat-invite')).toContainText('Party');
    await expect(rooms(page)).toHaveCount(1);
    expect(homeserver.rooms.get('!inv:x')?.membership ?? 'leave').toBe('leave');
  });

  test('tells when an invitation can not be answered', async ({page, homeserver, pageErrors}) => {
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    await page.goto(chatUrl());
    await signIn(page);
    homeserver.failNextMatching(/\/join\//, 403, {errcode: 'M_FORBIDDEN', error: 'No'});
    await page.getByRole('button', {name: 'Accept the invitation to Planning'}).click();
    await expect(page.getByTestId('matrix-chat-invite').getByRole('alert')).toHaveText(
      'That did not work. Please try again.',
    );
    expectOnlyFailedRequests(pageErrors);
    await page.getByRole('button', {name: 'Accept the invitation to Planning'}).click();
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Planning');
  });

  test('uses neutral member names and the translated fallback in German', async ({
    page,
    homeserver,
  }) => {
    const carol = '@carol:matrix.example.org';
    homeserver.addRoom({
      id: '!group:x',
      members: {
        [bob]: {membership: 'invite'},
        [carol]: {membership: 'invite', displayName: 'Carol'},
      },
    });
    homeserver.addRoom({id: '!empty:x'});
    homeserver.addInvite({id: '!inv:x', inviter: bob, inviterName: 'Bob'});
    await page.goto(chatUrl({lang: 'de'}));
    await signIn(page);

    const names = page.locator('.matrix-chat-room-name');
    await expect(names).toHaveText(['Raum ohne Namen', 'bob, Carol']);
    expect((await names.allTextContents()).join(' ')).not.toMatch(
      /Empty room|Inviting|\band\b|\bothers\b/,
    );
    await expect(page.getByTestId('matrix-chat-invite')).toContainText('Bob');
    await expect(page.getByTestId('matrix-chat-invite')).not.toContainText('Empty room');
  });
});

test.describe('history', () => {
  test('shows sender, time, day dividers and the kinds of messages', async ({page, homeserver}) => {
    const now = Date.now();
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: [
        {sender: bob, body: 'An old one', origin_server_ts: Date.UTC(2024, 4, 17, 10, 0)},
        {sender: bob, body: 'From Bob', origin_server_ts: now - 60_000},
        {body: 'From me', origin_server_ts: now - 50_000},
        {
          sender: bob,
          content: {msgtype: 'm.image', body: 'cat.png', url: 'mxc://matrix.example.org/cat'},
          origin_server_ts: now - 40_000,
        },
        {sender: bob, type: 'm.call.invite', content: {}, origin_server_ts: now - 30_000},
        {
          sender: bob,
          content: {msgtype: 'org.example.custom', body: 'what'},
          origin_server_ts: now - 20_000,
        },
      ],
    });
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    const days = page.getByTestId('matrix-chat-day');
    // The room was created on a day of its own (the clock of the mock).
    await expect(days).toHaveText([/^\w+, \w+ \d+, 20\d\d$/, 'Friday, May 17, 2024', 'Today']);

    await expect(message(page, 'From Bob')).toContainText('Bob');
    await expect(message(page, 'From Bob').locator('time')).toHaveText(/^\d\d:\d\d( [AP]M)?$/);
    await expect(message(page, 'From Bob')).not.toHaveClass(/matrix-chat-message-own/);
    // Own messages are told apart.
    await expect(message(page, 'From me')).toHaveClass(/matrix-chat-message-own/);
    await expect(message(page, 'From me')).toContainText('You');

    // Other kinds are one line; without Element Web nothing points there.
    const hints = page.getByTestId('matrix-chat-message-hint');
    await expect(hints).toHaveText([
      'Image – not shown here',
      'Call – calls are possible in Element only',
      'Unsupported message',
    ]);
    await expect(page.getByTestId('matrix-chat-history').locator('img')).toHaveCount(0);
    await expect(message(page, 'alice joined the room')).toBeVisible();
    // Nothing of the media was asked of the homeserver.
    expect(homeserver.requests.filter((request) => request.url.includes('/media/'))).toEqual([]);
  });

  test('loads older messages and keeps the position', async ({page, homeserver}) => {
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: manyMessages(60),
    });
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    // The latest messages, and the end of the history is in view.
    await expect(message(page, 'Message 60')).toBeInViewport();
    await expect(messages(page).first()).toContainText('Message 41');
    await expect(message(page, 'Message 40')).toHaveCount(0);

    const loadOlder = page.getByRole('button', {name: 'Load older messages'});
    await loadOlder.scrollIntoViewIfNeeded();
    const first = page.getByText('Message 41', {exact: true});
    const before = (await first.boundingBox()).y;
    await loadOlder.click();
    await expect(message(page, 'Message 11')).toHaveCount(1);
    // What the user was looking at has not moved.
    expect(Math.abs((await first.boundingBox()).y - before)).toBeLessThan(2);
    await expect(first).toBeInViewport();

    await loadOlder.click();
    await expect(page.getByText('Message 1', {exact: true})).toHaveCount(1);
    await expect(page.getByTestId('matrix-chat-history-beginning')).toBeVisible();
    await expect(loadOlder).toHaveCount(0);
  });

  test('follows new messages only when the user is at the end', async ({page, homeserver}) => {
    homeserver.addRoom({
      id: '!a:x',
      name: 'Alpha',
      members: {[bob]: 'Bob'},
      events: manyMessages(30),
    });
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);
    await expect(message(page, 'Message 30')).toBeInViewport();

    // At the end: the new message comes into view and is read.
    homeserver.addEvent('!a:x', {sender: bob, body: 'Fresh news'});
    await expect(message(page, 'Fresh news')).toBeInViewport();
    expect(await distanceFromEnd(page)).toBeLessThan(2);
    await expect(room(page, 'Alpha').getByTestId('matrix-chat-unread')).toHaveCount(0);
    // Screen readers hear who wrote.
    await expect(page.locator('.oc-hidden-announcer')).toHaveText('New message from Bob');

    // Further up: the history stays where it is.
    const history = page.getByTestId('matrix-chat-history');
    await history.evaluate((element) => (element.scrollTop = 200));
    await expect(message(page, 'Fresh news')).not.toBeInViewport();
    homeserver.addEvent('!a:x', {sender: bob, body: 'Even more news'});
    await expect(message(page, 'Even more news')).toHaveCount(1);
    await expect(message(page, 'Even more news')).not.toBeInViewport();
    expect(await history.evaluate((element) => element.scrollTop)).toBe(200);
    await expect(room(page, 'Alpha').getByTestId('matrix-chat-unread')).toContainText('1');

    await page.getByRole('button', {name: 'New messages'}).click();
    await expect(message(page, 'Even more news')).toBeInViewport();
    await expect(room(page, 'Alpha').getByTestId('matrix-chat-unread')).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'New messages'})).toHaveCount(0);
  });

  test('shows HTML of a message as text and runs none of it; links are recognised', async ({
    page,
    homeserver,
  }) => {
    const html = '<img src="x" onerror="window.__xss = 1"><script>window.__xss = 2</script>';
    homeserver.addRoom({
      id: '!a:x',
      name: '<b>Alpha</b>',
      members: {[bob]: '<i>Bob</i>'},
      events: [
        {
          sender: bob,
          content: {
            msgtype: 'm.text',
            body: html,
            format: 'org.matrix.custom.html',
            formatted_body: `${html}<a href="javascript:window.__xss = 3">click</a>`,
          },
        },
        {
          sender: bob,
          body: 'See https://example.org/a?b=1&c=<2>. Not javascript:alert(1) or ftp://example.org/x\nSecond line (http://localhost:1/x_(y)).',
        },
      ],
    });
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    const texts = page.getByTestId('matrix-chat-message-text');
    // Declared Matrix formatting now uses the Markdown element tree. Raw HTML
    // in its body is still literal text, never a DOM element.
    await expect(page.getByTestId('matrix-chat-message-markdown')).toHaveText(html);
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('<b>Alpha</b>');
    await expect(messages(page).filter({hasText: html})).toContainText('<i>Bob</i>');
    const view = page.getByTestId('matrix-chat');
    for (const tag of ['img', 'script', 'b', 'i']) await expect(view.locator(tag)).toHaveCount(0);
    expect(await page.evaluate(() => (window as {__xss?: number}).__xss)).toBeUndefined();

    // `http` and `https` addresses are links in a new tab; everything else stays text.
    const links = texts.nth(0).getByRole('link');
    await expect(links).toHaveText(['https://example.org/a?b=1&c=', 'http://localhost:1/x_(y)']);
    await expect(links.nth(0)).toHaveAttribute('href', 'https://example.org/a?b=1&c=');
    for (const link of await links.all()) {
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    // The text is complete and keeps its line break.
    expect(await texts.nth(0).evaluate((element) => element.textContent)).toBe(
      'See https://example.org/a?b=1&c=<2>. Not javascript:alert(1) or ftp://example.org/x\nSecond line (http://localhost:1/x_(y)).',
    );
    expect(await texts.nth(0).evaluate((element) => getComputedStyle(element).whiteSpace)).toMatch(
      /^pre-wrap|^preserve/,
    );
  });
});

test.describe('writing', () => {
  test('shows a sent message at once', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}});
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    // The homeserver takes its time with the answer.
    let release: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`${homeserverUrl}/**/send/m.room.message/**`, async (route) => {
      await held;
      await route.fallback();
    });

    const send = page.getByRole('button', {name: 'Send'});
    await expect(send).toBeDisabled();
    await field(page).fill('Hello Bob');
    await send.click();

    const sent = message(page, 'Hello Bob');
    await expect(sent).toHaveAttribute('data-status', 'sending');
    await expect(sent).toContainText('Sending …');
    await expect(sent).toHaveClass(/matrix-chat-message-own/);
    // The field is empty again and keeps the focus.
    await expect(field(page)).toHaveValue('');
    await expect(field(page)).toBeFocused();

    release();
    await expect(sent).toHaveAttribute('data-status', 'sent');
    await expect(sent).toHaveCount(1);
    await expect(room(page, 'Alpha')).toContainText('You: Hello Bob');
    expect(homeserver.rooms.get('!a:x').events.at(-1).content).toMatchObject({
      msgtype: 'm.text',
      body: 'Hello Bob',
    });
  });

  test('offers to send a failed message again or to discard it', async ({
    page,
    homeserver,
    pageErrors,
  }) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}});
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    const refuse = () =>
      homeserver.failNextMatching(/\/send\/m\.room\.message\//, 403, {
        errcode: 'M_FORBIDDEN',
        error: 'Not allowed',
      });
    refuse();
    await field(page).fill('Does this arrive?');
    await field(page).press('Enter');
    const failed = message(page, 'Does this arrive?');
    await expect(failed).toHaveAttribute('data-status', 'failed');
    await expect(failed.getByRole('alert')).toHaveText('Not sent');

    refuse();
    await failed.getByRole('button', {name: 'Send again'}).click();
    await expect.poll(() => pageErrors.length).toBe(2);
    await expect(failed).toHaveAttribute('data-status', 'failed');
    expectOnlyFailedRequests(pageErrors);

    await failed.getByRole('button', {name: 'Send again'}).click();
    await expect(failed).toHaveAttribute('data-status', 'sent');

    refuse();
    await field(page).fill('Never mind');
    await field(page).press('Enter');
    await message(page, 'Never mind').getByRole('button', {name: 'Discard'}).click();
    await expect(message(page, 'Never mind')).toHaveCount(0);
    expectOnlyFailedRequests(pageErrors);
  });

  test('chooses a room and sends with the keyboard only', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events: [{body: 'a'}]});
    homeserver.addRoom({id: '!b:x', name: 'Beta', members: {[bob]: 'Bob'}, events: [{body: 'b'}]});
    await page.goto(chatUrl());
    await signIn(page);
    await expect(rooms(page)).toHaveCount(2);

    /** Presses Tab until the element has the focus. */
    const tabTo = async (target: ReturnType<Page['locator']>) => {
      for (let presses = 0; presses < 30; presses++) {
        if (await target.evaluate((element) => element === document.activeElement)) return;
        await page.keyboard.press('Tab');
      }
      throw new Error('Tab does not reach the element');
    };
    const sendRequests = () =>
      homeserver.requests.filter((request) => request.url.includes('/send/m.room.message/'));

    await tabTo(room(page, 'Alpha'));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('matrix-chat-room-title')).toHaveText('Alpha');

    await tabTo(field(page));
    // Nothing to send: Enter does nothing.
    await page.keyboard.press('Enter');
    await page.keyboard.type('   ');
    await page.keyboard.press('Enter');
    await expect(field(page)).toHaveValue('   ');
    await field(page).press('Control+a');
    await page.keyboard.press('Delete');

    await page.keyboard.type('First line');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second line');
    await expect(field(page)).toHaveValue('First line\nsecond line');
    expect(sendRequests()).toHaveLength(0);
    await page.keyboard.press('Enter');

    const sent = page.getByTestId('matrix-chat-message-text').filter({hasText: 'First line'});
    await expect(sent).toHaveText('First line\nsecond line', {useInnerText: true});
    await expect(field(page)).toHaveValue('');
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('And another one');
    await page.keyboard.press('Enter');
    await expect(message(page, 'And another one')).toHaveAttribute('data-status', 'sent');
    expect(sendRequests()).toHaveLength(2);
    expect(homeserver.rooms.get('!a:x').events.at(-2).content).toMatchObject({
      body: 'First line\nsecond line',
    });
  });
});

test.describe('states', () => {
  test('shows that the chat is loading', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    let release: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`${homeserverUrl}/_matrix/client/v3/sync**`, async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(chatUrl());
    const popupOpened = page.waitForEvent('popup');
    await page.getByRole('button', {name: 'Sign in'}).click();
    await popupOpened;

    await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute(
      'data-state',
      'loading',
    );
    await expect(page.getByTestId('matrix-chat-loading')).toContainText('Loading the chat …');
    await expect(rooms(page)).toHaveCount(0);
    release();
    await expect(rooms(page)).toHaveCount(1);
    await expect(page.getByTestId('matrix-chat-loading')).toHaveCount(0);
  });

  test('tells when there are no rooms', async ({page, homeserver}) => {
    await page.goto(chatUrl());
    await signIn(page);
    const notice = page.getByTestId('matrix-chat-no-rooms');
    await expect(notice).toContainText('No rooms yet');
    await expect(page.getByTestId('matrix-chat-rooms')).toHaveCount(0);

    // An invitation is something to show.
    homeserver.addInvite({id: '!inv:x', name: 'Planning', inviter: bob, inviterName: 'Bob'});
    await expect(page.getByTestId('matrix-chat-invite')).toHaveCount(1);
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId('matrix-chat-rooms')).toContainText('You are not in any room yet.');
  });

  test('offers "Try again" when the homeserver can not be reached', async ({
    page,
    homeserver,
    pageErrors,
  }) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha'});
    await page.goto(chatUrl());
    await signIn(page);

    homeserver.setUnreachable(true);
    await page.reload();
    const unreachable = page.getByTestId('matrix-chat-unreachable');
    await expect(unreachable).toContainText('The Matrix homeserver cannot be reached.');
    await expect(page.getByTestId('matrix-chat-connection')).toHaveAttribute(
      'data-state',
      'unreachable',
    );
    await expect(rooms(page)).toHaveCount(0);
    await expect(page.getByTestId('matrix-chat-loading')).toBeHidden();

    homeserver.setUnreachable(false);
    await page.getByRole('button', {name: 'Try again'}).click();
    await expect(rooms(page)).toHaveCount(1);
    await expect(unreachable).toHaveCount(0);
    expectOnlyFailedRequests(pageErrors);
  });

  test('keeps the rooms on the screen when the homeserver fails later', async ({
    page,
    homeserver,
    pageErrors,
  }) => {
    test.slow();
    homeserver.addRoom({id: '!a:x', name: 'Alpha', events: [{body: 'Still here'}]});
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);

    homeserver.setUnreachable(true);
    const unreachable = page.getByTestId('matrix-chat-unreachable');
    await expect(unreachable).toContainText('The chat keeps trying.', {timeout: 30_000});
    await expect(rooms(page)).toHaveCount(1);
    await expect(message(page, 'Still here')).toBeVisible();

    homeserver.setUnreachable(false);
    await unreachable.getByRole('button', {name: 'Try again'}).click();
    await expect(unreachable).toHaveCount(0);
    await expect(rooms(page)).toHaveCount(1);
    expectOnlyFailedRequests(pageErrors);
  });
});

test.describe('Element Web', () => {
  const events = [
    {sender: bob, body: 'Hi'},
    {sender: bob, content: {msgtype: 'm.file', body: 'plan.pdf', url: 'mxc://matrix.example.org/f'}},
  ];

  test('has no link to Element when its address is not configured', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events});
    await page.goto(`${chatUrl()}#/!a:x`);
    await signIn(page);
    await expect(page.getByTestId('matrix-chat-message-hint')).toHaveText('File – not shown here');
    await expect(page.getByTestId('matrix-chat')).not.toContainText('Element');
    await expect(page.locator('a[target="_blank"]')).toHaveCount(0);
  });

  test('links to Element in general and for the room when it is configured', async ({
    page,
    homeserver,
  }) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events});
    await page.goto(`${chatUrl({elementWebUrl: `${elementWebUrl}/`})}#/!a:x`);
    await signIn(page);

    const general = page.getByTestId('matrix-chat-open-element');
    await expect(general).toHaveText('Open Element');
    await expect(general).toHaveAttribute('href', `${elementWebUrl}/`);
    await expect(page.getByTestId('matrix-chat-element-hint')).toContainText(
      'Threads, calls, settings and creating rooms are available in Element',
    );

    const roomLink = page.getByTestId('matrix-chat-room-in-element');
    await expect(roomLink).toHaveText('Open in Element');
    await expect(roomLink).toHaveAttribute('href', `${elementWebUrl}/#/room/!a:x`);
    const hintLink = page.getByTestId('matrix-chat-message-hint').getByRole('link');
    await expect(hintLink).toHaveAttribute('href', `${elementWebUrl}/#/room/!a:x`);

    // All of them open in a new tab that knows nothing of this one.
    for (const link of [general, roomLink, hintLink]) {
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  test('points to Element when there are no rooms', async ({page, homeserver}) => {
    expect(homeserver.rooms.size).toBe(0);
    await page.goto(chatUrl({elementWebUrl}));
    await signIn(page);
    const notice = page.getByTestId('matrix-chat-no-rooms');
    await expect(notice).toContainText('creating rooms are available in Element');
    await expect(notice.getByRole('link', {name: 'Open Element'})).toHaveAttribute(
      'href',
      `${elementWebUrl}/`,
    );
  });
});

test.describe('narrow window', () => {
  test.use({viewport: {width: 480, height: 800}});

  test('shows the rooms or the conversation', async ({page, homeserver}) => {
    homeserver.addRoom({id: '!a:x', name: 'Alpha', members: {[bob]: 'Bob'}, events: [{body: 'a'}]});
    await page.goto(chatUrl());
    await signIn(page);

    await expect(room(page, 'Alpha')).toBeVisible();
    await expect(page.getByTestId('matrix-chat-no-room-selected')).toBeHidden();
    await room(page, 'Alpha').click();
    await expect(page.getByTestId('matrix-chat-room-title')).toBeVisible();
    await expect(field(page)).toBeVisible();
    await expect(page.getByTestId('matrix-chat-rooms')).toBeHidden();

    await page.getByRole('link', {name: 'All rooms'}).click();
    await expect(room(page, 'Alpha')).toBeVisible();
    await expect(page.getByTestId('matrix-chat-conversation')).toHaveCount(0);
  });
});

test('shows the German texts and the dark theme', async ({page, homeserver}) => {
  homeserver.addRoom({
    id: '!a:x',
    name: 'Alpha',
    members: {[bob]: 'Bob'},
    events: [{sender: bob, body: 'Hallo', origin_server_ts: Date.now() - 60_000}],
    unread: 1,
  });
  homeserver.addInvite({id: '!inv:x', name: 'Planung', inviter: bob, inviterName: 'Bob'});
  await page.goto(`${chatUrl({lang: 'de', theme: 'dark', elementWebUrl})}#/!a:x`);
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', {name: 'Anmelden'}).click();
  await popupOpened;

  await expect(page.getByRole('navigation', {name: 'Räume'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Einladung in Planung annehmen'})).toHaveText(
    'Annehmen',
  );
  await expect(page.getByRole('button', {name: 'Einladung in Planung ablehnen'})).toHaveText(
    'Ablehnen',
  );
  await expect(page.getByTestId('matrix-chat-day').last()).toHaveText('Heute');
  await expect(page.getByRole('textbox', {name: 'Nachricht'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Senden'})).toBeDisabled();
  await expect(page.getByTestId('matrix-chat-room-in-element')).toHaveText('In Element öffnen');
  await expect(page.getByTestId('matrix-chat-element-hint')).toContainText('Threads, Anrufe');
  // The colours come from the theme.
  expect(
    await page.getByTestId('matrix-chat').evaluate((element) => getComputedStyle(element).color),
  ).toBe('rgb(225, 227, 228)');
});
