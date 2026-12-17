import {
  type ApplicationInformation,
  type AppMenuItemExtension,
  defineWebApplication,
  useUserStore,
} from '@opencloud-eu/web-pkg';
import {computed} from 'vue';
import type {RouteRecordRaw} from 'vue-router';
import {useGettext} from 'vue3-gettext';
import translations from '../l10n/translations.json';
import {appId, appPath, chatRouteName} from './app';
import {parseChatConfig} from './config';

export default defineWebApplication({
  setup({applicationConfig}) {
    const {$gettext} = useGettext();
    const userStore = useUserStore();

    // From `config` of the app in apps.yaml; the view explains what is missing or wrong.
    const config = parseChatConfig(applicationConfig);

    const appInfo: ApplicationInformation = {
      id: appId,
      name: $gettext('Chat'),
      icon: 'message-3',
    };

    const routes: RouteRecordRaw[] = [
      {
        path: '/',
        name: chatRouteName,
        // Loaded when the chat is opened, not with every page of OpenCloud.
        component: () => import('./views/ChatView.vue'),
        props: {config},
        meta: {
          // The chat belongs to the signed-in OpenCloud user.
          authContext: 'user',
          title: $gettext('Chat'),
        },
      },
    ];

    // Entry in the app menu (the app switcher in the top bar).
    const extensions = computed<AppMenuItemExtension[]>(() => {
      if (!userStore.user) return [];
      return [
        {
          id: `app.${appId}.menuItem`,
          type: 'appMenuItem',
          label: () => $gettext('Chat'),
          icon: appInfo.icon,
          path: appPath,
        },
      ];
    });

    return {
      appInfo,
      routes,
      translations,
      extensions,
    };
  },
});
