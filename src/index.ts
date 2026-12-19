import {
  type ActionExtension,
  type ApplicationInformation,
  type AppMenuItemExtension,
  type CustomComponentExtension,
  type Extension,
  type FileAction,
  type SidebarPanelExtension,
  FilePickerModal,
  createFileRouteOptions,
  createLocationSpaces,
  defineWebApplication,
  useCapabilityStore,
  useClientService,
  useConfigStore,
  useMessages,
  useModals,
  useRouter,
  useSpacesStore,
  useUserStore,
} from '@opencloud-eu/web-pkg';
import {computed, defineAsyncComponent, markRaw, shallowRef, watch} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import {useGettext} from 'vue3-gettext';
import translations from '../l10n/translations.json';
import {appId, appPath, chatRouteName} from './app';
import HeaderChatIndicator from './components/HeaderChatIndicator.vue';
import {browserDeps} from './auth/browser';
import {followOwner} from './auth/session';
import {parseChatConfig} from './config';
import {cachedResourceLookup, graphResourceLookup} from './files/lookup';
import {
  shareActionVisible,
  shareReferences,
  shareSpace,
  type ShareResourceLike,
} from './files/share';
import {createBrowserNotifications} from './notify/browserNotifications';
import {createNotificationClaims} from './notify/dedupe';
import {
  createHeaderUnread,
  type HeaderUnreadState,
  type UnreadLink,
} from './notify/headerUnread';
import {createBrowserNotifier} from './notify/notifier';
import {graphSpaceDirectory, type GraphGet} from './space/graphDirectory';
import {graphUserSearch} from './ui/userSearch';
import {panelSpace, type SpacePanelItem} from './ui/spacePanel';

const SpaceChatPanel = defineAsyncComponent(() => import('./components/SpaceChatPanel.vue'));
const ShareToChat = defineAsyncComponent(() => import('./components/ShareToChat.vue'));

/** Result reported by the lazily loaded share dialog. */
type ShareResult = {roomId: string; roomName: string; count: number};
type PickFile = (options?: {spaceId?: string}) => Promise<ShareResourceLike | null>;

/**
 * Address of the static return page of the sign-in (`public/signin-callback.html`),
 * the redirect URI at the homeserver. The extension SDK puts the scripts of the
 * app into `js/` and the files from `public/` next to that folder, so in
 * OpenCloud this is `https://<host>/assets/apps/matrix-chat/signin-callback.html`.
 */
export const redirectUri = new URL(/* @vite-ignore */ '../signin-callback.html', import.meta.url)
  .href;

export default defineWebApplication({
  setup({applicationConfig}) {
    const {$gettext} = useGettext();
    // Classic app setup runs in app.runWithContext; web-pkg injects the host router here.
    const router = useRouter();
    const userStore = useUserStore();
    const clientService = useClientService();
    const capabilityStore = useCapabilityStore();
    const configStore = useConfigStore();
    const modalStore = useModals();
    const {dispatchModal, removeModal} = modalStore;
    const spacesStore = useSpacesStore();
    const {showMessage} = useMessages();
    const graphGet: GraphGet = async (path, options) => {
      const {data} = await clientService.httpAuthenticated.get<unknown>(
        new URL(path, configStore.serverUrl).href,
        {signal: options?.signal},
      );
      return data;
    };
    const spaceDirectory = graphSpaceDirectory(graphGet);
    const lookupResource = cachedResourceLookup(graphResourceLookup(graphGet));
    // Resolve the authenticated Graph client when a search runs, not during setup.
    const searchUsers = graphUserSearch((options, requestOptions) =>
      clientService.graphAuthenticated.users.listUsers(options, requestOptions),
    );

    // From `config` of the app in apps.yaml; the view explains what is missing or wrong.
    const config = parseChatConfig(applicationConfig);
    const openChat = (roomId?: string): void => {
      void router.push({name: chatRouteName, params: roomId ? {roomId} : {}});
    };

    const notificationRuntime =
      config.ok === true && config.config.notifications
        ? (() => {
            const deps = browserDeps();
            const notifier = createBrowserNotifier({
              storage: deps.storage,
              api: createBrowserNotifications(),
              claims: createNotificationClaims({storage: deps.storage}),
              windowFocused: () => document.hasFocus(),
              documentVisible: () => document.visibilityState === 'visible',
              focusWindow: () => window.focus(),
              $gettext,
              open: openChat,
            });
            const headerUnread = createHeaderUnread({
              deps,
              homeserverUrl: config.config.homeserverUrl,
              ownerId: userStore.user?.id,
              onNews: notifier.handleNews,
            });
            return {notifier, headerUnread};
          })()
        : undefined;
    const notifier = notificationRuntime?.notifier;
    const headerUnread = notificationRuntime?.headerUnread;
    const unread: UnreadLink | undefined = headerUnread;
    // Application setup has no component unmount hook; both live until the host unloads the app.
    const headerState = shallowRef<HeaderUnreadState>(
      headerUnread?.state.getSnapshot() ?? {
        visible: false,
        total: 0,
        singleUnreadRoomId: null,
      },
    );
    headerUnread?.state.subscribe((snapshot) => {
      headerState.value = snapshot;
    });

    const pickFile: PickFile = (options) =>
      new Promise((resolve) => {
        let settled = false;
        let stopWatching = () => {};
        const finish = (resource: ShareResourceLike | null) => {
          if (settled) return;
          settled = true;
          stopWatching();
          resolve(resource);
        };

        try {
          const space =
            options?.spaceId === undefined
              ? spacesStore.personalSpace
              : spacesStore.getSpace(options.spaceId);
          // A route into a space needs its loaded drive alias. Never fall back to
          // another space when the requested one is not available (yet).
          if (!space) {
            finish(null);
            return;
          }
          const parentFolderLink = createLocationSpaces(
            'files-spaces-generic',
            createFileRouteOptions(space, {path: '/', fileId: space.fileId}),
          );
          const modal = dispatchModal({
            elementClass: 'file-picker-modal',
            title: $gettext('Attach file from OpenCloud'),
            customComponent: markRaw(FilePickerModal),
            hideActions: true,
            focusTrapInitial: false,
            onCancel: () => finish(null),
            customComponentAttrs: () => ({
              // An empty filter allows every file type. The embedded files app
              // still navigates into folders but only reports files as picked.
              allowedFileTypes: [],
              parentFolderLink,
              callbackFn: ({resource}: {resource: ShareResourceLike}) => finish(resource),
            }),
          });

          // FilePickerModal removes itself after a pick and after an iframe
          // cancel. Observing the store also covers Escape, the close button and
          // removal by the host without an answer.
          stopWatching = watch(
            () => modalStore.modals.some(({id}) => id === modal.id),
            (isOpen) => {
              if (!isOpen) finish(null);
            },
            {flush: 'sync', immediate: true},
          );
          if (settled) stopWatching();
        } catch {
          // A missing or incomplete host space must not leave a pending picker.
          finish(null);
        }
      });

    // The session at the homeserver belongs to the OpenCloud user. This runs with
    // every page of OpenCloud, also when the chat is not open: OpenCloud Web has
    // no hook for the sign-out, but it empties the user store before it leaves
    // for the identity provider. `sync`, so that the revocation is sent before that.
    watch(
      () => userStore.user?.id,
      (id, previousId) =>
        void followOwner(browserDeps(), id, previousId)
          .catch(() => {
            // Storage is revalidated below even if claiming or revocation failed.
          })
          .finally(() => {
            headerUnread?.setOwner(id);
            headerUnread?.sessionChanged();
          }),
      {immediate: true, flush: 'sync'},
    );

    const appInfo: ApplicationInformation = {
      id: appId,
      name: $gettext('Chat'),
      icon: 'message-3',
    };

    const routes: RouteRecordRaw[] = [
      {
        // The open room is part of the address: reloading and "back" keep it.
        path: '/:roomId?',
        name: chatRouteName,
        // Loaded when the chat is opened, not with every page of OpenCloud.
        component: () => import('./views/ChatView.vue'),
        props: (route) => ({
          config,
          redirectUri,
          openCloudUrl: configStore.serverUrl,
          lookupResource,
          pickFile,
          unread,
          notifier,
          userId: userStore.user?.id,
          roomId: typeof route.params.roomId === 'string' ? route.params.roomId : undefined,
          searchUsers,
          searchMinLength: capabilityStore.sharingSearchMinLength,
        }),
        meta: {
          // The chat belongs to the signed-in OpenCloud user.
          authContext: 'user',
          title: $gettext('Chat'),
        },
      },
    ];

    // Entries in the app menu, files sidebar and file action menus.
    const extensions = computed<Extension[]>(() => {
      if (!userStore.user) return [];
      const menuItem: AppMenuItemExtension = {
        id: `app.${appId}.menuItem`,
        type: 'appMenuItem',
        label: () => $gettext('Chat'),
        icon: appInfo.icon,
        path: appPath,
      };
      const sidebarPanel = {
        id: `app.${appId}.spaceChatPanel`,
        type: 'sidebarPanel',
        extensionPointIds: ['global.files.sidebar'],
        panel: {
          name: 'chat',
          icon: 'chat-1',
          title: () => $gettext('Chat'),
          // OpenCloud does not load this component on pages without the panel.
          component: markRaw(SpaceChatPanel),
          componentAttrs: (context) => ({
            config,
            redirectUri,
            openCloudUrl: configStore.serverUrl,
            lookupResource,
            pickFile,
            unread,
            notifier,
            userId: userStore.user?.id,
            space: panelSpace(context),
            directory: spaceDirectory,
          }),
          isVisible: (context) => panelSpace(context) !== null,
        },
      } as SidebarPanelExtension<SpacePanelItem, SpacePanelItem, SpacePanelItem>;
      const shareAction: FileAction = {
        name: 'share-to-chat',
        // Keep the action with the other sharing actions in the context menu.
        category: 'secondary',
        icon: appInfo.icon ?? 'message-3',
        label: () => $gettext('Share in chat'),
        isVisible: ({space, resources}) =>
          shareActionVisible({
            space,
            // The share logic validates the untrusted host objects at runtime.
            resources: (resources ?? []) as unknown as ShareResourceLike[],
            hasUser: !!userStore.user,
            configOk: config.ok,
            embedded: configStore.options?.embed?.enabled === true,
            baseUrl: configStore.serverUrl,
          }),
        handler: ({space, resources}) => {
          const selectedResources = (resources ?? []) as unknown as ShareResourceLike[];
          const references = shareReferences(configStore.serverUrl, selectedResources);
          if (references.length === 0) return;

          const modal = dispatchModal({
            title: $gettext('Share in chat'),
            hideActions: true,
            customComponent: markRaw(ShareToChat),
            customComponentAttrs: () => ({
              references,
              space: shareSpace(space),
              config,
              unread,
              notifier,
              userId: userStore.user?.id,
              redirectUri,
              openCloudUrl: configStore.serverUrl,
              close: (result?: ShareResult) => {
                removeModal(modal.id);
                if (!result) return;

                showMessage({
                  title: $gettext('Shared in chat: %{room}', {room: result.roomName}),
                  actions: [
                    {
                      name: 'open-chat',
                      icon: appInfo.icon ?? 'message-3',
                      label: () => $gettext('Open chat'),
                      isVisible: () => true,
                      route: () => ({
                        name: chatRouteName,
                        params: {roomId: result.roomId},
                      }),
                    },
                  ],
                });
              },
            }),
          });
        },
      };
      const shareToChat: ActionExtension = {
        id: `app.${appId}.shareToChat`,
        type: 'action',
        extensionPointIds: ['global.files.context-actions', 'global.files.batch-actions'],
        action: shareAction,
      };
      const result: Extension[] = [menuItem, sidebarPanel, shareToChat];
      if (config.ok === true && config.config.notifications && headerState.value.visible) {
        const headerIndicator: CustomComponentExtension = {
          id: `app.${appId}.headerIndicator`,
          type: 'customComponent',
          extensionPointIds: ['app.runtime.header.right'],
          content: markRaw(HeaderChatIndicator),
          componentProps: () => ({
            total: headerState.value.total,
            singleUnreadRoomId: headerState.value.singleUnreadRoomId,
            open: openChat,
          }),
        };
        result.push(headerIndicator);
      }
      return result;
    });

    return {
      appInfo,
      routes,
      translations,
      extensions,
    };
  },
});
