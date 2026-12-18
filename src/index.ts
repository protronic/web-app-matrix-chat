import {
  type ApplicationInformation,
  type AppMenuItemExtension,
  type Extension,
  type SidebarPanelExtension,
  defineWebApplication,
  useCapabilityStore,
  useClientService,
  useConfigStore,
  useUserStore,
} from '@opencloud-eu/web-pkg';
import {computed, defineAsyncComponent, markRaw, watch} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import {useGettext} from 'vue3-gettext';
import translations from '../l10n/translations.json';
import {appId, appPath, chatRouteName} from './app';
import {browserDeps} from './auth/browser';
import {followOwner} from './auth/session';
import {parseChatConfig} from './config';
import {cachedResourceLookup, graphResourceLookup} from './files/lookup';
import {graphSpaceDirectory, type GraphGet} from './space/graphDirectory';
import {graphUserSearch} from './ui/userSearch';
import {panelSpace, type SpacePanelItem} from './ui/spacePanel';

const SpaceChatPanel = defineAsyncComponent(() => import('./components/SpaceChatPanel.vue'));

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
    const userStore = useUserStore();
    const clientService = useClientService();
    const capabilityStore = useCapabilityStore();
    const configStore = useConfigStore();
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

    // The session at the homeserver belongs to the OpenCloud user. This runs with
    // every page of OpenCloud, also when the chat is not open: OpenCloud Web has
    // no hook for the sign-out, but it empties the user store before it leaves
    // for the identity provider. `sync`, so that the revocation is sent before that.
    watch(
      () => userStore.user?.id,
      (id, previousId) => void followOwner(browserDeps(), id, previousId),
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

    // Entries in the app menu and in the files sidebar of a project space.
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
            userId: userStore.user?.id,
            space: panelSpace(context),
            directory: spaceDirectory,
          }),
          isVisible: (context) => panelSpace(context) !== null,
        },
      } as SidebarPanelExtension<SpacePanelItem, SpacePanelItem, SpacePanelItem>;
      return [menuItem, sidebarPanel];
    });

    return {
      appInfo,
      routes,
      translations,
      extensions,
    };
  },
});
