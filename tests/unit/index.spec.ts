import type {AppMenuItemExtension} from '@opencloud-eu/web-pkg';
import {describe, expect, it, vi} from 'vitest';
import {unref} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import type {UserSearchFn} from '../../src/ui/userSearch';

const userStore: {user: {id: string} | null} = {user: {id: 'alice'}};
const listUsers = vi.fn(async (_options?: unknown, _requestOptions?: unknown) => []);
const clientService = {graphAuthenticated: {users: {listUsers}}};
const capabilityStore = {sharingSearchMinLength: 4};

vi.mock('@opencloud-eu/web-pkg', () => ({
  defineWebApplication: (app: unknown) => app,
  useUserStore: () => userStore,
  useClientService: () => clientService,
  useCapabilityStore: () => capabilityStore,
}));
vi.mock('vue3-gettext', () => ({
  useGettext: () => ({$gettext: (msgid: string) => msgid}),
}));

const {default: app} = await import('../../src/index');

/** The props the route passes to the view right now. */
const viewProps = (routes: unknown, params: Record<string, string> = {}) =>
  (
    (routes as RouteRecordRaw[])[0].props as (route: {
      params: Record<string, string>;
    }) => Record<string, unknown>
  )({params});

describe('app definition', () => {
  const setup = () => app.setup({applicationConfig: {}});

  it('registers the app as matrix-chat', () => {
    expect(setup().appInfo).toMatchObject({id: 'matrix-chat', name: 'Chat'});
  });

  it('has one route for the chat that requires a signed-in user', () => {
    const {routes} = setup();
    expect(routes).toHaveLength(1);
    expect(routes).toMatchObject([
      {path: '/:roomId?', name: 'matrix-chat-chat', meta: {authContext: 'user', title: 'Chat'}},
    ]);
  });

  it('passes the checked configuration from apps.yaml to the view', () => {
    const {routes} = app.setup({
      applicationConfig: {homeserverUrl: 'https://matrix.example.org/'},
    });
    userStore.user = {id: 'alice'};
    expect(viewProps(routes)).toEqual({
      config: {ok: true, config: {homeserverUrl: 'https://matrix.example.org'}},
      redirectUri: expect.stringMatching(/\/signin-callback\.html$/),
      userId: 'alice',
      roomId: undefined,
      searchUsers: expect.any(Function),
      searchMinLength: 4,
    });
  });

  it('provides a lazy Graph user search and the sharing minimum length', async () => {
    listUsers.mockClear();
    const props = viewProps(setup().routes);
    expect(props.searchMinLength).toBe(4);
    expect(listUsers).not.toHaveBeenCalled();

    const signal = new AbortController().signal;
    await (props.searchUsers as UserSearchFn)('den', signal);
    expect(listUsers).toHaveBeenCalledWith(
      {search: '"den"', orderBy: ['displayName']},
      {signal},
    );
  });

  it('passes the room of the address to the view', () => {
    expect(viewProps(setup().routes, {roomId: '!room:matrix.example.org'})).toMatchObject({
      roomId: '!room:matrix.example.org',
    });
    expect(viewProps(setup().routes, {roomId: ''})).toMatchObject({roomId: ''});
  });

  it('tells the view when the configuration is missing', () => {
    expect(viewProps(setup().routes)).toMatchObject({
      config: {ok: false, homeserverUrlProblem: 'missing'},
    });
  });

  it('adds the entry "Chat" to the app menu for a signed-in user', () => {
    userStore.user = {id: 'alice'};
    const items = unref(setup().extensions) as AppMenuItemExtension[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({type: 'appMenuItem', path: '/matrix-chat'});
    expect(items[0].label()).toBe('Chat');
  });

  it('has no app menu entry without a user', () => {
    userStore.user = null;
    expect(unref(setup().extensions)).toEqual([]);
  });

  it('passes its translations to OpenCloud Web', () => {
    expect(Object.keys(setup().translations)).toContain('de');
  });
});
