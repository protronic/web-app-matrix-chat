import {type App, type Component, createApp} from 'vue';
import {createGettext} from 'vue3-gettext';
import translations from '../../l10n/translations.json';

/**
 * What a test can set through the address of the harness page. Later parts
 * (app configuration, mocked homeserver, signed-in user) add their options here.
 */
export type HarnessOptions = {
  /** Language of the interface (`?lang=de`), English by default. */
  language: string;
};

export function readHarnessOptions(search: string): HarnessOptions {
  const params = new URLSearchParams(search);
  return {
    language: params.get('lang') ?? 'en',
  };
}

/**
 * Stands for the runtime of OpenCloud Web: mounts a view of the app with what
 * the host provides to it. So far that is the translation mechanism only.
 */
export function mountInRuntime(view: Component, options: HarnessOptions, target: string): App {
  const app = createApp(view);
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
