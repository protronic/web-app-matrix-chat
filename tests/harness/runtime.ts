import designSystem from '@opencloud-eu/design-system';
import {type App, type Component, createApp} from 'vue';
import {createRouter, createWebHashHistory, RouterView} from 'vue-router';
import {createGettext} from 'vue3-gettext';
import translations from '../../l10n/translations.json';
import {parseChatConfig} from '../../src/config';
import {themes} from './themes';

/**
 * What a test can set through the address of the harness page. Later parts
 * (app configuration, mocked homeserver, signed-in user) add their options here.
 */
export type HarnessOptions = {
  /** Language of the interface (`?lang=de`), English by default. */
  language: string;
  /**
   * Configuration of the app as OpenCloud Web would pass it from apps.yaml:
   * `?homeserverUrl=…` and `?elementWebUrl=…`. A key that is not given is not set.
   */
  applicationConfig: Record<string, unknown>;
  /** Id of the signed-in OpenCloud user (`?user=…`), `alice-id` by default. */
  userId: string;
  /** Theme of OpenCloud (`?theme=dark`), the light one by default. */
  theme: keyof typeof themes;
};

export function readHarnessOptions(search: string): HarnessOptions {
  const params = new URLSearchParams(search);
  const applicationConfig: Record<string, unknown> = {};
  for (const key of ['homeserverUrl', 'elementWebUrl']) {
    if (params.has(key)) applicationConfig[key] = params.get(key);
  }
  return {
    language: params.get('lang') ?? 'en',
    applicationConfig,
    userId: params.get('user') ?? 'alice-id',
    theme: params.get('theme') === 'dark' ? 'dark' : 'light',
  };
}

/**
 * Stands for the runtime of OpenCloud Web: mounts a view of the app with what
 * the host provides to it: the translation mechanism, the components of the
 * design system with the colours of the theme, the router and, as route props
 * like in `src/index.ts`, the checked configuration of the app, the signed-in
 * user, the return page of the sign-in (served from `public/` like in
 * OpenCloud) and the room of the address. The route is in the fragment
 * (`#/<room id>`), the options of the harness stay in the query.
 */
export function mountInRuntime(view: Component, options: HarnessOptions, target: string): App {
  const config = parseChatConfig(options.applicationConfig);
  const redirectUri = new URL('signin-callback.html', window.location.href.split(/[?#]/)[0]).href;
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      {
        path: '/:roomId?',
        name: 'matrix-chat-chat',
        component: view,
        props: (route) => ({
          config,
          redirectUri,
          userId: options.userId,
          roomId: typeof route.params.roomId === 'string' ? route.params.roomId : undefined,
        }),
      },
    ],
  });
  const app = createApp(RouterView);
  app.use(
    createGettext({
      defaultLanguage: options.language,
      translations,
      silent: true,
    }),
  );
  // The icons are served by the harness (`vite.harness.config.ts`), in OpenCloud by the host.
  app.use(designSystem, {iconUrlPrefix: '/', tokens: {roles: themes[options.theme]}});
  app.use(router);
  document.documentElement.lang = options.language;
  app.mount(target);
  return app;
}
