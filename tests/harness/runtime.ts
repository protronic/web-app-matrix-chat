import {type App, type Component, createApp} from 'vue';
import {createGettext} from 'vue3-gettext';
import translations from '../../l10n/translations.json';
import {parseChatConfig} from '../../src/config';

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
  };
}

/**
 * Stands for the runtime of OpenCloud Web: mounts a view of the app with what
 * the host provides to it: the translation mechanism and, as route props like
 * in `src/index.ts`, the checked configuration of the app, the signed-in user
 * and the return page of the sign-in (served from `public/` like in OpenCloud).
 */
export function mountInRuntime(view: Component, options: HarnessOptions, target: string): App {
  const app = createApp(view, {
    config: parseChatConfig(options.applicationConfig),
    userId: options.userId,
    redirectUri: new URL('signin-callback.html', window.location.href.split(/[?#]/)[0]).href,
  });
  app.use(
    createGettext({
      defaultLanguage: options.language,
      translations,
      silent: true,
    }),
  );
  document.documentElement.lang = options.language;
  app.mount(target);
  return app;
}
