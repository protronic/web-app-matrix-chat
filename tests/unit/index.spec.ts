import type {
  ActionExtension,
  AppMenuItemExtension,
  Extension,
  SidebarPanelExtension,
} from '@opencloud-eu/web-pkg';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {reactive, unref} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import type {ShareResourceLike} from '../../src/files/share';
import type {SpacePanelItem} from '../../src/ui/spacePanel';
import type {UserSearchFn} from '../../src/ui/userSearch';

const project = {
  id: 'storage$ABC-123',
  name: 'Project',
  driveType: 'project',
  driveAlias: 'project/project',
  fileId: 'storage$ABC-123!root',
};
const personalSpace = {
  id: 'storage$PERSONAL-123',
  name: 'Personal',
  driveType: 'personal',
  driveAlias: 'personal/alice',
  fileId: 'storage$PERSONAL-123!root',
};
const file = {id: 'storage$ABC-123!file', name: 'File.txt', type: 'file', isFolder: false};
const folder = {id: 'storage$ABC-123!folder', name: 'Folder', isFolder: true};
const filePickerModal = {name: 'FilePickerModal'};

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
const configStore = {
  serverUrl: 'https://cloud.example.org/',
  options: {embed: {enabled: false}},
};
const getSpace = vi.fn((id: string) => (id === project.id ? project : undefined));
const spacesStore: {
  personalSpace: typeof personalSpace | null;
  getSpace: typeof getSpace;
} = {personalSpace, getSpace};
const createFileRouteOptions = vi.fn(
  (
    space: {driveAlias: string},
    target: {path?: string; fileId?: string | number} = {},
  ) => ({
    params: {driveAliasAndItem: `${space.driveAlias}${target.path ?? ''}`},
    query: {
      ...(target.fileId === undefined ? {} : {fileId: String(target.fileId)}),
    },
  }),
);
const createLocationSpaces = vi.fn((name: string, location: Record<string, unknown>) => ({
  name,
  ...location,
}));

type MockModal = Record<string, unknown> & {id: string};
const modals = reactive<MockModal[]>([]);
const dispatchModal = vi.fn((options: Record<string, unknown>) => {
  const modal = {...options, id: 'modal-id'};
  modals.push(modal);
  return modal;
});
const removeModal = vi.fn((id: string) => {
  const index = modals.findIndex((modal) => modal.id === id);
  if (index >= 0) modals.splice(index, 1);
});
const modalStore = {modals, dispatchModal, removeModal};
const showMessage = vi.fn((_options: Record<string, unknown>) => ({id: 'message-id'}));

vi.mock('@opencloud-eu/web-pkg', () => ({
  FilePickerModal: filePickerModal,
  createFileRouteOptions,
  createLocationSpaces,
  defineWebApplication: (app: unknown) => app,
  useUserStore: () => userStore,
  useClientService: () => clientService,
  useCapabilityStore: () => capabilityStore,
  useConfigStore: () => configStore,
  useModals: () => modalStore,
  useSpacesStore: () => spacesStore,
  useMessages: () => ({showMessage}),
}));
vi.mock('vue3-gettext', () => ({
  useGettext: () => ({
    $gettext: (msgid: string, values: Record<string, unknown> = {}) =>
      msgid.replace(/%\{([^}]+)\}/g, (placeholder, key: string) =>
        Object.hasOwn(values, key) ? String(values[key]) : placeholder,
      ),
  }),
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
const shareExtension = (result: ReturnType<typeof setup>) =>
  extensions(result).find((extension) => extension.id === 'app.matrix-chat.shareToChat') as
    | ActionExtension
    | undefined;

type ModalOptions = {
  title: string;
  hideActions: boolean;
  customComponent: unknown;
  customComponentAttrs: () => Record<string, unknown>;
  elementClass?: string;
  focusTrapInitial?: boolean;
  onCancel?: () => void;
};
type PickFile = (options?: {
  spaceId?: string;
}) => Promise<ShareResourceLike | null>;
type PickerAttrs = {
  allowedFileTypes: string[];
  parentFolderLink: unknown;
  callbackFn: (data: {resource: ShareResourceLike}) => void;
};
type ShareAttrs = {
  references: Array<{id: string; name: string; kind: string}>;
  space: unknown;
  config: unknown;
  userId?: string;
  redirectUri?: string;
  openCloudUrl: string;
  close: (result?: {roomId: string; roomName: string; count: number}) => void;
};
type MessageOptions = {
  title: string;
  actions?: Array<{
    name: string;
    label: () => string;
    isVisible: () => boolean;
    route: () => unknown;
  }>;
};

const modalOptions = () =>
  dispatchModal.mock.calls.at(-1)?.[0] as unknown as ModalOptions | undefined;
const shareAttrs = () =>
  modalOptions()?.customComponentAttrs() as unknown as ShareAttrs | undefined;
const pickerAttrs = () =>
  modalOptions()?.customComponentAttrs() as unknown as PickerAttrs | undefined;
const messageOptions = () =>
  showMessage.mock.calls.at(-1)?.[0] as unknown as MessageOptions | undefined;

beforeEach(() => {
  userStore.user = {id: 'alice'};
  configStore.options.embed.enabled = false;
  spacesStore.personalSpace = personalSpace;
  modals.splice(0);
  dispatchModal.mockClear();
  removeModal.mockClear();
  showMessage.mockClear();
  getSpace.mockClear();
  createFileRouteOptions.mockClear();
  createLocationSpaces.mockClear();
});

const openShare = (resources: unknown[] = [file]): ShareAttrs => {
  const result = app.setup({
    applicationConfig: {homeserverUrl: 'https://matrix.example.org'},
  });
  shareExtension(result)?.action.handler?.({space: project, resources});
  const attrs = shareAttrs();
  expect(attrs).toBeDefined();
  return attrs!;
};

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
      config: {
        ok: true,
        config: {homeserverUrl: 'https://matrix.example.org', notifications: true},
      },
      redirectUri: expect.stringMatching(/\/signin-callback\.html$/),
      openCloudUrl: 'https://cloud.example.org/',
      lookupResource: expect.any(Function),
      pickFile: expect.any(Function),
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

  it('registers the share action at the context and batch action extension points', () => {
    const extension = shareExtension(
      app.setup({applicationConfig: {homeserverUrl: 'https://matrix.example.org'}}),
    );
    expect(extension).toMatchObject({
      id: 'app.matrix-chat.shareToChat',
      type: 'action',
      extensionPointIds: ['global.files.context-actions', 'global.files.batch-actions'],
      action: {name: 'share-to-chat', category: 'secondary', icon: 'message-3'},
    });
    expect(extension?.action.label()).toBe('Share in chat');
  });

  it('shows the share action for files, folders and valid multiple selections', () => {
    const action = shareExtension(
      app.setup({applicationConfig: {homeserverUrl: 'https://matrix.example.org'}}),
    )?.action;
    expect(action?.isVisible({space: project, resources: [file]})).toBe(true);
    expect(action?.isVisible({space: project, resources: [folder]})).toBe(true);
    expect(action?.isVisible({space: project, resources: [file, folder]})).toBe(true);
  });

  it('hides the share action for trash, public links and a project space itself', () => {
    const action = shareExtension(
      app.setup({applicationConfig: {homeserverUrl: 'https://matrix.example.org'}}),
    )?.action;
    expect(action?.isVisible({space: project, resources: [{...file, ddate: 'yesterday'}]})).toBe(
      false,
    );
    expect(
      action?.isVisible({space: {...project, driveType: 'public'}, resources: [file]}),
    ).toBe(false);
    expect(
      action?.isVisible({
        space: project,
        resources: [{...folder, type: 'space', driveType: 'project'}],
      }),
    ).toBe(false);
  });

  it('hides the share action in embedded mode and with invalid configuration', () => {
    const action = shareExtension(
      app.setup({applicationConfig: {homeserverUrl: 'https://matrix.example.org'}}),
    )?.action;
    configStore.options.embed.enabled = true;
    expect(action?.isVisible({space: project, resources: [file]})).toBe(false);

    configStore.options.embed.enabled = false;
    const invalidAction = shareExtension(setup())?.action;
    expect(invalidAction?.isVisible({space: project, resources: [file]})).toBe(false);
  });

  it('opens the lazy share dialog with references, space and session properties', () => {
    const linkedFile = {
      ...file,
      id: 'storage$ABC-123!fallback',
      privateLink: 'https://cloud.example.org/f/storage$ABC-123!from-link?download=1',
    };
    const attrs = openShare([linkedFile]);

    expect(dispatchModal).toHaveBeenCalledTimes(1);
    expect(modalOptions()).toMatchObject({
      title: 'Share in chat',
      hideActions: true,
      customComponent: expect.anything(),
    });
    expect(attrs).toMatchObject({
      references: [{id: 'storage$ABC-123!from-link', name: 'File.txt', kind: 'file'}],
      space: {id: project.id, name: project.name, driveType: project.driveType},
      config: {ok: true, config: {homeserverUrl: 'https://matrix.example.org'}},
      userId: 'alice',
      redirectUri: expect.stringMatching(/\/signin-callback\.html$/),
      openCloudUrl: 'https://cloud.example.org/',
      close: expect.any(Function),
    });
  });

  it('does not open the share dialog when no references can be formed', () => {
    const action = shareExtension(
      app.setup({applicationConfig: {homeserverUrl: 'https://matrix.example.org'}}),
    )?.action;
    action?.handler?.({space: project, resources: []});
    action?.handler?.({space: project, resources: [{...file, id: 'invalid'}]});
    expect(dispatchModal).not.toHaveBeenCalled();
  });

  it('closes the share dialog without a confirmation when no result is reported', () => {
    const attrs = openShare();
    attrs.close();
    expect(removeModal).toHaveBeenCalledWith('modal-id');
    expect(showMessage).not.toHaveBeenCalled();
  });

  it('closes the share dialog and confirms with a link to the room', () => {
    const attrs = openShare();
    const result = {
      roomId: '!room:matrix.example.org',
      roomName: '<b>Room</b>',
      count: 1,
    };
    attrs.close(result);

    expect(removeModal).toHaveBeenCalledWith('modal-id');
    expect(showMessage).toHaveBeenCalledTimes(1);
    expect(messageOptions()?.title).toBe('Shared in chat: <b>Room</b>');
    const openChat = messageOptions()?.actions?.[0];
    expect(openChat?.label()).toBe('Open chat');
    expect(openChat?.isVisible()).toBe(true);
    expect(openChat?.route()).toEqual({
      name: 'matrix-chat-chat',
      params: {roomId: result.roomId},
    });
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
      pickFile: expect.any(Function),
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

  it('opens the host file picker in the personal space from the view', async () => {
    const pickFile = viewProps(setup().routes).pickFile as PickFile;
    const picking = pickFile();

    expect(dispatchModal).toHaveBeenCalledTimes(1);
    expect(modalOptions()).toMatchObject({
      elementClass: 'file-picker-modal',
      title: 'Attach file from OpenCloud',
      hideActions: true,
      focusTrapInitial: false,
      onCancel: expect.any(Function),
    });
    expect(modalOptions()?.customComponent).toBe(filePickerModal);
    expect(createFileRouteOptions).toHaveBeenCalledWith(personalSpace, {
      path: '/',
      fileId: personalSpace.fileId,
    });
    expect(createLocationSpaces).toHaveBeenCalledWith('files-spaces-generic', {
      params: {driveAliasAndItem: 'personal/alice/'},
      query: {fileId: personalSpace.fileId},
    });

    const attrs = pickerAttrs()!;
    expect(attrs).toMatchObject({
      allowedFileTypes: [],
      parentFolderLink: {
        name: 'files-spaces-generic',
        params: {driveAliasAndItem: 'personal/alice/'},
        query: {fileId: personalSpace.fileId},
      },
    });

    const resource = {...file, privateLink: 'https://cloud.example.org/f/host-object'};
    attrs.callbackFn({resource});
    // A late cancel or second pick must not replace the first result.
    modalOptions()?.onCancel?.();
    attrs.callbackFn({resource: folder});
    // FilePickerModal removes the modal immediately after callbackFn.
    removeModal('modal-id');
    await expect(picking).resolves.toBe(resource);
  });

  it('opens the file picker in the requested space from the sidebar panel', async () => {
    const result = setup();
    const panel = sidebarPanel(result)?.panel;
    const attrs = panel?.componentAttrs?.({root: project, items: [file]});
    const pickFile = attrs?.pickFile as PickFile;
    const picking = pickFile({spaceId: project.id});

    expect(getSpace).toHaveBeenCalledWith(project.id);
    expect(createFileRouteOptions).toHaveBeenCalledWith(project, {
      path: '/',
      fileId: project.fileId,
    });
    expect(pickerAttrs()?.parentFolderLink).toMatchObject({
      name: 'files-spaces-generic',
      params: {driveAliasAndItem: 'project/project/'},
      query: {fileId: project.fileId},
    });

    modalOptions()?.onCancel?.();
    // ModalWrapper removes the modal after calling onCancel.
    removeModal('modal-id');
    await expect(picking).resolves.toBeNull();
  });

  it('resolves null when the picker modal is removed without an answer', async () => {
    const pickFile = viewProps(setup().routes).pickFile as PickFile;
    const picking = pickFile();
    const attrs = pickerAttrs()!;

    // This is how FilePickerModal handles an iframe cancel; onCancel is not called.
    removeModal('modal-id');
    await expect(picking).resolves.toBeNull();

    attrs.callbackFn({resource: file});
    await expect(picking).resolves.toBeNull();
  });

  it('resolves null without opening a picker when no personal space is loaded', async () => {
    spacesStore.personalSpace = null;
    const pickFile = viewProps(setup().routes).pickFile as PickFile;

    await expect(pickFile()).resolves.toBeNull();
    expect(dispatchModal).not.toHaveBeenCalled();
    expect(createFileRouteOptions).not.toHaveBeenCalled();
  });

  it('does not fall back to another space when the requested space is unavailable', async () => {
    getSpace.mockReturnValueOnce(undefined);
    const pickFile = viewProps(setup().routes).pickFile as PickFile;

    await expect(pickFile({spaceId: 'storage$MISSING'})).resolves.toBeNull();
    expect(getSpace).toHaveBeenCalledWith('storage$MISSING');
    expect(dispatchModal).not.toHaveBeenCalled();
    expect(createFileRouteOptions).not.toHaveBeenCalled();
  });

  it('passes its translations to OpenCloud Web', () => {
    expect(Object.keys(setup().translations)).toContain('de');
  });
});
