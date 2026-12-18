import type {
  AppMenuItemExtension,
  Extension,
  SidebarPanelExtension,
} from '@opencloud-eu/web-pkg';
import {describe, expect, it, vi} from 'vitest';
import {unref} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import type {SpacePanelItem} from '../../src/ui/spacePanel';
import type {UserSearchFn} from '../../src/ui/userSearch';

const userStore: {user: {id: string} | null} = {user: {id: 'alice'}};
const listUsers = vi.fn(async (_options?: unknown, _requestOptions?: unknown) => []);
const httpGet = vi.fn(async (_url: string, _options?: unknown) => ({
  data: {'@libre.graph.permissions.roles.allowedValues': [], value: []},
}));
const clientService = {
  graphAuthenticated: {users: {listUsers}},
  httpAuthenticated: {get: httpGet},
};
const capabilityStore = {sharingSearchMinLength: 4};
const configStore = {serverUrl: 'https://cloud.example.org/'};

vi.mock('@opencloud-eu/web-pkg', () => ({
  defineWebApplication: (app: unknown) => app,
  useUserStore: () => userStore,
  useClientService: () => clientService,
  useCapabilityStore: () => capabilityStore,
  useConfigStore: () => configStore,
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

const setup = () => app.setup({applicationConfig: {}});
const extensions = (result: ReturnType<typeof setup>) => unref(result.extensions) as Extension[];
const menuItems = (result: ReturnType<typeof setup>) =>
  extensions(result).filter((extension) => extension.type === 'appMenuItem') as AppMenuItemExtension[];
const sidebarPanel = (result: ReturnType<typeof setup>) =>
  extensions(result).find((extension) => extension.type === 'sidebarPanel') as
    | SidebarPanelExtension<SpacePanelItem, SpacePanelItem, SpacePanelItem>
    | undefined;

const project = {id: 'storage$ABC-123', name: 'Project', driveType: 'project'};
const file = {id: 'storage$ABC-123!file', name: 'File.txt', type: 'file'};

describe('app definition', () => {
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
      openCloudUrl: 'https://cloud.example.org/',
      lookupResource: expect.any(Function),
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
    const items = menuItems(setup());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({type: 'appMenuItem', path: '/matrix-chat'});
    expect(items[0].label()).toBe('Chat');
  });

  it('has no extensions without a user', () => {
    userStore.user = null;
    expect(extensions(setup())).toEqual([]);
  });

  it('registers a lazy chat sidebar panel for one selected resource in a project space', () => {
    userStore.user = {id: 'alice'};
    const result = app.setup({
      applicationConfig: {homeserverUrl: 'https://matrix.example.org'},
    });
    const extension = sidebarPanel(result);
    expect(extension).toMatchObject({
      id: 'app.matrix-chat.spaceChatPanel',
      type: 'sidebarPanel',
      extensionPointIds: ['global.files.sidebar'],
      panel: {name: 'chat', icon: 'chat-1'},
    });
    expect(extension?.panel.title({items: [file]})).toBe('Chat');
    expect(extension?.panel.component).toBeDefined();

    const context = {root: project, items: [file]};
    expect(extension?.panel.isVisible(context)).toBe(true);
    expect(extension?.panel.componentAttrs?.(context)).toMatchObject({
      config: {ok: true, config: {homeserverUrl: 'https://matrix.example.org'}},
      openCloudUrl: 'https://cloud.example.org/',
      lookupResource: expect.any(Function),
      userId: 'alice',
      space: {id: project.id, name: project.name},
      directory: expect.any(Object),
    });
  });

  it('hides the panel for other drives and for no or multiple selections', () => {
    userStore.user = {id: 'alice'};
    const panel = sidebarPanel(setup())?.panel;
    expect(panel?.isVisible({root: {...project, driveType: 'personal'}, items: [file]})).toBe(false);
    expect(panel?.isVisible({root: {...project, driveType: 'share'}, items: [file]})).toBe(false);
    expect(panel?.isVisible({root: {...project, driveType: 'mountpoint'}, items: [file]})).toBe(false);
    expect(panel?.isVisible({root: project, items: []})).toBe(false);
    expect(panel?.isVisible({root: project, items: [file, file]})).toBe(false);
    expect(panel?.isVisible({root: project, items: [project]})).toBe(true);
  });

  it('wires the panel directory to authenticated Graph GETs with the abort signal', async () => {
    userStore.user = {id: 'alice'};
    httpGet.mockClear();
    const panel = sidebarPanel(setup())?.panel;
    const attrs = panel?.componentAttrs?.({root: project, items: [file]});
    const signal = new AbortController().signal;
    await attrs?.directory.listPermissions(project.id, {signal});
    expect(httpGet).toHaveBeenCalledWith(
      `https://cloud.example.org/graph/v1beta1/drives/${encodeURIComponent(project.id)}/root/permissions`,
      {signal},
    );
  });

  it('passes its translations to OpenCloud Web', () => {
    expect(Object.keys(setup().translations)).toContain('de');
  });
});
