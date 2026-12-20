import type {Page} from '@playwright/test';
import type {MockHomeserver} from '../mocks/homeserver';
import type {MockSpaceDirectory} from '../mocks/spaceDirectory';
import type {StreamStatus} from '../../src/matrix/types';
import {MARKDOWN_MAX_LENGTH} from '../../src/ui/markdown';
import {STREAM_STALE_MS} from '../../src/ui/streamStatus';
import {
  chatUrl,
  expect,
  expectOnlyFailedRequests,
  signIn,
  test,
} from './fixtures';

const alice = '@alice:matrix.example.org';
const agent = '@mindroom:matrix.example.org';
const bob = '@bob:matrix.example.org';
const roomId = '!agent:x';
const spaceId = 'storage$ABC-123';
const spaceRoom = '!agent-space:x';
const alias = '#oc-space-abc-123:matrix.example.org';

const panelUrl = (options: Record<string, string> = {}) =>
  chatUrl({panel: 'space', spaceId, spaceName: 'Project', ...options});
const message = (page: Page, id: string) =>
  page.locator(`[data-testid="matrix-chat-message"][data-message-id="${id}"]`);
const stream = (page: Page, id: string) =>
  message(page, id).getByTestId('matrix-chat-message-stream');
const cancel = (page: Page, id: string) =>
  message(page, id).getByTestId('matrix-chat-message-cancel');

type AgentContentOptions = {
  msgtype?: 'm.text' | 'm.notice';
  status?: StreamStatus;
  model?: string;
  formatted?: boolean;
};

function agentContent(body: string, options: AgentContentOptions = {}): Record<string, unknown> {
  return {
    msgtype: options.msgtype ?? 'm.text',
    body,
    ...(options.formatted === false ? {} : {format: 'org.matrix.custom.html'}),
    ...(options.status === undefined
      ? {}
      : {'io.mindroom.stream_status': options.status}),
    ...(options.model === undefined
      ? {}
      : {'io.mindroom.ai_run': {model: {display_name: options.model}}}),
  };
}

function addAgentRoom(homeserver: MockHomeserver, id = roomId) {
  homeserver.addRoom({
    id,
    name: 'Agent room',
    creator: agent,
    members: {[agent]: 'MindRoom'},
  });
}

async function openRoom(page: Page, id = roomId, options: Record<string, string> = {}) {
  await page.goto(`${chatUrl(options)}#/${id}`);
  await signIn(page);
}

function configureSpace(spaces: MockSpaceDirectory) {
  spaces.addUser({id: 'alice-id', username: 'alice', displayName: 'Alice'});
  spaces.addUser({id: 'bob-id', username: 'bob', displayName: 'Bob'});
  spaces.setSpace(spaceId, {
    members: [
      {userId: 'alice-id', role: 'manager'},
      {userId: 'bob-id', role: 'viewer'},
    ],
  });
}

const markdown = [
  '- one',
  '  - nested',
  '- two',
  '',
  '1. first',
  '2. second',
  '',
  '```js',
  'const value = "**not bold**";',
  '```',
  '',
  '| left | right |',
  '| :--- | ----: |',
  '| a | b |',
  '',
  '**bold** and *italic* and [Text](https://example.org/x)',
].join('\n');

const wideMarkdown = [
  '- list item',
  '  - nested item',
  '',
  '```text',
  'a very long code line which must scroll inside its own block instead of widening the sidebar 0123456789',
  '```',
  '',
  '| a wide heading which should stay inside the table scroller | another wide heading |',
  '| --- | --- |',
  '| a wide table cell which should not widen the panel | another wide table cell |',
].join('\n');

test('renders formatted Markdown as elements and leaves the same unformatted body as text', async ({
  page,
  homeserver,
}, testInfo) => {
  addAgentRoom(homeserver);
  const formattedEvent = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent(markdown),
  });
  const plainEvent = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now() + 1,
    content: agentContent(markdown, {formatted: false}),
  });
  await openRoom(page);

  const formatted = message(page, formattedEvent.event_id);
  const rendered = formatted.getByTestId('matrix-chat-message-markdown');
  await expect(rendered).toBeVisible();
  await expect(rendered.locator('ul')).toHaveCount(2);
  await expect(rendered.locator('ol')).toHaveCount(1);
  await expect(rendered.locator('li').first()).toContainText('one');
  await expect(rendered.locator('pre code')).toContainText('const value');
  await expect(rendered.locator('table')).toBeVisible();
  await expect(rendered.locator('strong')).toHaveText('bold');
  await expect(rendered.locator('em')).toHaveText('italic');
  const link = rendered.locator('a[href="https://example.org/x"]');
  await expect(link).toHaveText('Text');
  await expect(link).toHaveAttribute('title', 'https://example.org/x');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  const plain = message(page, plainEvent.event_id);
  await expect(plain.getByTestId('matrix-chat-message-text')).toContainText('**bold**');
  await expect(plain.getByTestId('matrix-chat-message-text')).toContainText('| left | right |');
  await expect(plain.locator('strong, em, table, pre, ul, ol')).toHaveCount(0);
  await expect(plain.getByTestId('matrix-chat-message-markdown')).toHaveCount(0);

  await formatted.screenshot({path: testInfo.outputPath('markdown-view-light.png')});
  await page.goto(`${chatUrl({theme: 'dark'})}#/${roomId}`);
  await expect(message(page, formattedEvent.event_id).getByTestId('matrix-chat-message-markdown')).toBeVisible();
  await message(page, formattedEvent.event_id).screenshot({
    path: testInfo.outputPath('markdown-view-dark.png'),
  });
});

test('keeps task checkbox and wrapped text on one hanging-indent line', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const body = `- [ ] ${'This task has enough words to wrap onto several lines while keeping its text aligned. '.repeat(3).trim()}`;
  const event = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent(body),
  });
  await openRoom(page);

  const rendered = message(page, event.event_id).getByTestId('matrix-chat-message-markdown');
  const task = rendered.locator('li.matrix-chat-markdown-task').first();
  await expect(task).toBeVisible();
  await rendered.evaluate((element) => {
    (element as HTMLElement).style.width = '180px';
  });

  const layout = await task.evaluate((element) => {
    const checkbox = element.querySelector('.matrix-chat-markdown-checkbox');
    const content = element.querySelector('.matrix-chat-markdown-task-content');
    const textNode = content?.querySelector('p')?.firstChild;
    if (!checkbox || !content || !textNode || textNode.nodeType !== Node.TEXT_NODE) {
      throw new Error('Task layout is incomplete');
    }
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const rect = (value: DOMRect) => ({
      left: value.left,
      right: value.right,
      top: value.top,
      bottom: value.bottom,
      width: value.width,
      height: value.height,
    });
    const rectangles = Array.from(range.getClientRects())
      .filter((line) => line.width > 0 && line.height > 0)
      .map(rect);
    return {
      checkbox: rect(checkbox.getBoundingClientRect()),
      contentLeft: content.getBoundingClientRect().left,
      rectangles,
    };
  });

  // Pre-wrap ranges also return separate rectangles for spaces. Group them by
  // vertical line and compare the leftmost text edge of each line.
  const lines = [...new Set(layout.rectangles.map((rectangle) => rectangle.top))].map((top) => {
    const row = layout.rectangles.filter((rectangle) => rectangle.top === top);
    return {
      left: Math.min(...row.map((rectangle) => rectangle.left)),
      top,
      bottom: Math.max(...row.map((rectangle) => rectangle.bottom)),
    };
  });
  expect(lines.length).toBeGreaterThan(1);
  const first = lines[0]!;
  // The first text line and the checkbox occupy the same vertical line.
  expect(first.top).toBeLessThan(layout.checkbox.bottom);
  expect(first.bottom).toBeGreaterThan(layout.checkbox.top);
  // Every wrapped line starts in the text column, not below the checkbox.
  expect(layout.contentLeft).toBeGreaterThanOrEqual(layout.checkbox.right);
  for (const line of lines) {
    expect(Math.abs(line.left - layout.contentLeft)).toBeLessThanOrEqual(1);
  }
});

test('keeps hostile HTML and JavaScript links inert and visible', async ({page, homeserver}) => {
  addAgentRoom(homeserver);
  const body = [
    '<img src=x onerror=alert(1)>',
    '',
    '<script>alert(1)</script>',
    '',
    '[x](javascript:alert(1))',
  ].join('\n');
  const event = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent(body),
  });
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await openRoom(page);

  const rendered = message(page, event.event_id).getByTestId('matrix-chat-message-markdown');
  await expect(rendered).toBeVisible();
  await expect(rendered.locator('img, script')).toHaveCount(0);
  await expect(rendered.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(rendered).toContainText('<img src=x onerror=alert(1)>');
  await expect(rendered).toContainText('<script>alert(1)</script>');
  await expect(rendered).toContainText('[x](javascript:alert(1))');
  const preview = page
    .getByTestId('matrix-chat-room')
    .filter({hasText: 'Agent room'})
    .locator('.matrix-chat-room-preview');
  await expect(preview).toContainText('<img src=x onerror=alert(1)>');
  await expect(preview.locator('img, script, a[href^="javascript:"]')).toHaveCount(0);
  expect(dialogs).toEqual([]);
});

test('falls back to plain text above the Markdown length limit', async ({page, homeserver}) => {
  addAgentRoom(homeserver);
  const event = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent(`${'x'.repeat(MARKDOWN_MAX_LENGTH + 1)} **bold**`),
  });
  await openRoom(page);

  const item = message(page, event.event_id);
  await expect(item.getByTestId('matrix-chat-message-text')).toContainText('**bold**');
  await expect(item.getByTestId('matrix-chat-message-markdown')).toHaveCount(0);
});

test('shows pending, streaming and completed agent states without an edited marker', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const started = Date.now();
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: started,
    content: agentContent('Thinking...', {
      status: 'pending',
      model: 'Claude Sonnet 5.5',
    }),
  });
  await openRoom(page, roomId, {lang: 'de'});

  const item = message(page, original.event_id);
  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'responding');
  await expect(stream(page, original.event_id)).toHaveText('antwortet …');
  await expect(item.getByTestId('matrix-chat-message-model')).toHaveText('Claude Sonnet 5.5');
  await expect(cancel(page, original.event_id)).toHaveText('Antwort abbrechen');
  // The polite live region must survive edits with the same hint text.
  await stream(page, original.event_id).evaluate((element) => {
    element.setAttribute('data-agent-identity', 'stable');
  });

  homeserver.addEdit(
    roomId,
    original.event_id,
    agentContent('Die Zahl ist **4711**.', {
      msgtype: 'm.notice',
      status: 'streaming',
      model: 'Claude Sonnet 5.5',
    }),
    {origin_server_ts: started + 1000},
  );
  await expect(item.getByTestId('matrix-chat-message-markdown').locator('strong')).toHaveText('4711');
  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'responding');
  await expect(stream(page, original.event_id)).toHaveAttribute('data-agent-identity', 'stable');
  await expect(cancel(page, original.event_id)).toBeVisible();
  await expect(item.getByText('bearbeitet', {exact: true})).toHaveCount(0);

  homeserver.addEdit(
    roomId,
    original.event_id,
    agentContent('Fertig **jetzt**.', {
      status: 'completed',
      model: 'Claude Sonnet 5.5',
    }),
    {origin_server_ts: started + 2000},
  );
  await expect(item.getByTestId('matrix-chat-message-markdown').locator('strong')).toHaveText('jetzt');
  await expect(stream(page, original.event_id)).toHaveCount(0);
  await expect(cancel(page, original.event_id)).toHaveCount(0);
  await expect(item.getByTestId('matrix-chat-message-model')).toHaveText('Claude Sonnet 5.5');
  await expect(item.getByText('bearbeitet', {exact: true})).toHaveCount(0);
});

test('sends one stop reaction on a double click and shows cancellation after the edit', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const started = Date.now();
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: started,
    content: agentContent('Thinking...', {status: 'pending'}),
  });
  await openRoom(page);

  const button = cancel(page, original.event_id);
  await expect(button).toBeVisible();
  await button.dblclick();
  await expect.poll(() => homeserver.reactions(roomId)).toHaveLength(1);
  expect(homeserver.reactions(roomId)[0]).toMatchObject({
    relatesTo: original.event_id,
    key: '🛑',
  });
  await expect(button).toBeDisabled();

  homeserver.addEdit(
    roomId,
    original.event_id,
    agentContent('Stopped', {status: 'cancelled'}),
    {origin_server_ts: started + 1000},
  );
  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'cancelled');
  await expect(stream(page, original.event_id)).toHaveText('cancelled');
  await expect(button).toHaveCount(0);
  expect(homeserver.reactions(roomId)).toHaveLength(1);
});

test('shows the stream hint but no cancel button without reaction permission', async ({
  page,
  homeserver,
}) => {
  homeserver.addRoom({
    id: roomId,
    name: 'Agent room',
    creator: agent,
    members: {[agent]: 'MindRoom', [alice]: {powerLevel: 0}},
    powerLevels: {events_default: 0, events: {'m.reaction': 1}},
  });
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent('Thinking...', {status: 'pending'}),
  });
  await openRoom(page);

  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'responding');
  await expect(cancel(page, original.event_id)).toHaveCount(0);
});

test('hides stale responding hints and shows approval and error hints without a button', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const now = Date.now();
  const stale = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: now - STREAM_STALE_MS - 1000,
    content: agentContent('Stale', {status: 'streaming'}),
  });
  const approval = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: now - 1000,
    content: agentContent('Approval', {status: 'approval_pending'}),
  });
  const error = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: now,
    content: agentContent('Error', {status: 'error'}),
  });
  await openRoom(page);

  await expect(stream(page, stale.event_id)).toHaveCount(0);
  await expect(cancel(page, stale.event_id)).toHaveCount(0);
  await expect(stream(page, approval.event_id)).toHaveAttribute('data-stream', 'awaiting-approval');
  await expect(stream(page, approval.event_id)).toHaveText('is waiting for approval');
  await expect(cancel(page, approval.event_id)).toHaveCount(0);
  await expect(stream(page, error.event_id)).toHaveAttribute('data-stream', 'error');
  await expect(stream(page, error.event_id)).toHaveText('Error');
  await expect(cancel(page, error.event_id)).toHaveCount(0);
});

test('shows a short error and re-enables cancellation after a failed reaction', async ({
  page,
  homeserver,
  pageErrors,
}) => {
  addAgentRoom(homeserver);
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent('Thinking...', {status: 'pending'}),
  });
  await openRoom(page);
  homeserver.failNextMatching(/\/send\/m\.reaction\//, 403, {
    errcode: 'M_FORBIDDEN',
    error: 'Not allowed',
  });

  const button = cancel(page, original.event_id);
  await button.click();
  await expect(message(page, original.event_id).getByRole('alert')).toHaveText('Cancelling failed');
  await expect(button).toBeEnabled();
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  expectOnlyFailedRequests(pageErrors);

  await button.click();
  await expect.poll(() => homeserver.reactions(roomId)).toHaveLength(1);
  await expect(button).toBeDisabled();
  await expect(message(page, original.event_id).getByRole('alert')).toHaveCount(0);
});

test('keeps the edited marker on an ordinary edited message', async ({page, homeserver}) => {
  addAgentRoom(homeserver);
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent('Before', {formatted: false}),
  });
  await openRoom(page);
  homeserver.addEdit(
    roomId,
    original.event_id,
    {msgtype: 'm.text', body: 'After **bold**'},
    {origin_server_ts: Date.now() + 1000},
  );

  const item = message(page, original.event_id);
  await expect(item.getByTestId('matrix-chat-message-text')).toHaveText('After **bold**');
  await expect(item.getByText('edited', {exact: true})).toBeVisible();
  await expect(stream(page, original.event_id)).toHaveCount(0);
});

test('shows a running formatted answer in the space tab without horizontal overflow', async ({
  page,
  homeserver,
  spaces,
}, testInfo) => {
  configureSpace(spaces);
  homeserver.addRoom({
    id: spaceRoom,
    alias,
    name: 'Project',
    creator: alice,
    roomVersion: '12',
    members: {[bob]: 'Bob'},
  });
  const original = homeserver.addEvent(spaceRoom, {
    sender: bob,
    origin_server_ts: Date.now(),
    content: agentContent(wideMarkdown, {
      status: 'streaming',
      model: 'Claude Sonnet 5.5',
    }),
  });
  await page.goto(panelUrl());
  await signIn(page);
  await expect(page.getByTestId('matrix-chat-space-panel')).toHaveAttribute('data-state', 'member');

  const item = message(page, original.event_id);
  await expect(item.getByTestId('matrix-chat-message-markdown').locator('ul').first()).toBeVisible();
  await expect(item.getByTestId('matrix-chat-message-markdown').locator('pre')).toBeVisible();
  await expect(item.getByTestId('matrix-chat-message-markdown').locator('table')).toBeVisible();
  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'responding');
  await expect(cancel(page, original.event_id)).toBeVisible();
  const dimensions = await page.getByTestId('matrix-chat-history').evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(dimensions.scrollWidth <= dimensions.clientWidth).toBe(true);
  await page.getByTestId('matrix-chat-space-panel').screenshot({
    path: testInfo.outputPath('markdown-space.png'),
  });
});

test('shows formatted room-list previews as plain text with the existing ellipsis bound', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent(
      `**bold** and [Text](https://example.org/x) ${'long preview '.repeat(30)}`,
    ),
  });
  await openRoom(page);
  await expect(message(page, original.event_id).getByTestId('matrix-chat-message-markdown')).toBeVisible();

  const preview = page
    .getByTestId('matrix-chat-room')
    .filter({hasText: 'Agent room'})
    .locator('.matrix-chat-room-preview');
  await expect(preview).toContainText('bold and Text');
  await expect(preview).not.toContainText('**');
  await expect(preview).not.toContainText('[Text]');
  await expect(preview.locator('strong, a, table')).toHaveCount(0);
  const bounds = await preview.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      overflow: style.overflow,
      textOverflow: style.textOverflow,
      whiteSpace: style.whiteSpace,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    };
  });
  expect(bounds).toMatchObject({overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'});
  expect(bounds.scrollWidth).toBeGreaterThan(bounds.clientWidth);
});

test('ignores MindRoom timeline and state events in the same room', async ({
  page,
  homeserver,
}) => {
  addAgentRoom(homeserver);
  const ordinary = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now(),
    content: agentContent('Ordinary message', {formatted: false}),
  });
  await openRoom(page);
  await expect(message(page, ordinary.event_id)).toBeVisible();
  const before = await page.getByTestId('matrix-chat-message').count();

  homeserver.addEvent(roomId, {
    type: 'io.mindroom.active_runs',
    sender: agent,
    origin_server_ts: Date.now() + 1,
    content: {body: 'active runs must not appear'},
  });
  homeserver.addEvent(roomId, {
    type: 'io.mindroom.thread_mode',
    sender: agent,
    state_key: '',
    origin_server_ts: Date.now() + 2,
    content: {body: 'thread mode must not appear'},
  });
  // A later ordinary event proves that the sync containing both technical
  // events has been rendered, without relying on a fixed sleep.
  const after = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: Date.now() + 3,
    content: agentContent('After technical events', {formatted: false}),
  });
  await expect(message(page, after.event_id)).toBeVisible();
  await expect(page.getByText('active runs must not appear')).toHaveCount(0);
  await expect(page.getByText('thread mode must not appear')).toHaveCount(0);
  await expect(page.getByTestId('matrix-chat-message')).toHaveCount(before + 1);
});

test('lets the shared minute clock expire a responding hint', async ({page, homeserver}) => {
  const started = Date.now();
  await page.clock.install({time: new Date(started)});
  addAgentRoom(homeserver);
  const original = homeserver.addEvent(roomId, {
    sender: agent,
    origin_server_ts: started,
    content: agentContent('Thinking...', {status: 'streaming'}),
  });
  await openRoom(page);
  await expect(stream(page, original.event_id)).toHaveAttribute('data-stream', 'responding');
  await expect(cancel(page, original.event_id)).toBeVisible();

  await page.clock.fastForward(STREAM_STALE_MS + 60_000);
  await expect(stream(page, original.event_id)).toHaveCount(0);
  await expect(cancel(page, original.event_id)).toHaveCount(0);
});
