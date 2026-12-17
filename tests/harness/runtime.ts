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
  };
}

/**
 * Stands for the runtime of OpenCloud Web: mounts a view of the app with what
 * the host provides to it: the translation mechanism and the configuration of
 * the app, checked and passed as a route prop like in `src/index.ts`.
 */
export function mountInRuntime(view: Component, options: HarnessOptions, target: string): App {
  const app = createApp(view, {config: parseChatConfig(options.applicationConfig)});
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
