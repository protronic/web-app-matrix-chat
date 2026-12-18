import designSystem from '@opencloud-eu/design-system';
import {type App, type Component, createApp} from 'vue';
import {createRouter, createWebHashHistory, RouterView} from 'vue-router';
import {createGettext} from 'vue3-gettext';
import translations from '../../l10n/translations.json';
import type {ShareResult} from '../../src/components/ShareToChat.vue';
import {parseChatConfig} from '../../src/config';
import {cachedResourceLookup, graphResourceLookup} from '../../src/files/lookup';
import {
  FILE_REFERENCE_FIELD,
  readFileReference,
  type FileReference,
} from '../../src/files/reference';
import {graphSpaceDirectory, type GraphGet} from '../../src/space/graphDirectory';
import {graphUserSearch} from '../../src/ui/userSearch';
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
  /** Minimum query length (`?searchMinLength=…`), three by default in the view. */
  searchMinLength?: number;
  /** Theme of OpenCloud (`?theme=dark`), the light one by default. */
  theme: keyof typeof themes;
  /** Show the project-space panel or the file-share dialog instead of the full chat. */
  panel: 'space' | 'share' | null;
  /** Space passed to the panel or share dialog (`?spaceId=…&spaceName=…`). */
  spaceId: string;
  spaceName: string;
  /** Drive type for the share dialog; `none` passes no space (`?spaceDriveType=…`). */
  spaceDriveType: string;
  /** Checked file references for the share dialog (`?refs=<JSON array>`). */
  references: FileReference[];
};

const defaultReference: FileReference = {
  id: 'storage$space!report',
  name: 'Report.pdf',
  kind: 'file',
};

/** Reads and validates the same reference shape which the dialog receives from its host. */
function readShareReferences(raw: string | null): FileReference[] {
  if (raw === null) return [{...defaultReference}];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const references: FileReference[] = [];
    for (const candidate of parsed) {
      const reference = readFileReference({[FILE_REFERENCE_FIELD]: candidate});
      if (reference) references.push(reference);
    }
    return references;
  } catch {
    return [];
  }
}

export function readHarnessOptions(search: string): HarnessOptions {
  const params = new URLSearchParams(search);
  const applicationConfig: Record<string, unknown> = {};
  for (const key of ['homeserverUrl', 'elementWebUrl']) {
    if (params.has(key)) applicationConfig[key] = params.get(key);
  }
  const rawMinLength = params.get('searchMinLength');
  const parsedMinLength = rawMinLength === null ? Number.NaN : Number(rawMinLength);
  const panel = params.get('panel');
  return {
    language: params.get('lang') ?? 'en',
    applicationConfig,
    userId: params.get('user') ?? 'alice-id',
    searchMinLength:
      Number.isInteger(parsedMinLength) && parsedMinLength > 0 ? parsedMinLength : undefined,
    theme: params.get('theme') === 'dark' ? 'dark' : 'light',
    panel: panel === 'space' || panel === 'share' ? panel : null,
    spaceId: params.get('spaceId') ?? 'storage$ABC-123',
    spaceName: params.get('spaceName') ?? 'Project',
    spaceDriveType: params.get('spaceDriveType') ?? 'project',
    references: readShareReferences(params.get('refs')),
  };
}

/**
 * Stands for the runtime of OpenCloud Web: mounts a view of the app with what
 * the host provides to it: the translation mechanism, the components of the
 * design system with the colours of the theme, the router and, as route props
 * like in `src/index.ts`, the checked configuration of the app, the signed-in
 * user, the return page of the sign-in (served from `public/` like in
 * OpenCloud), Graph lookups for spaces and file cards, and the room of the
 * address. The route is in the fragment (`#/<room id>`), the options of the
 * harness stay in the query.
 */
export function mountInRuntime(
  view: Component,
  options: HarnessOptions,
  target: string,
  closeShare: (result?: ShareResult) => void = () => {},
): App {
  const config = parseChatConfig(options.applicationConfig);
  const redirectUri = new URL('signin-callback.html', window.location.href.split(/[?#]/)[0]).href;
  // The same Graph search as OpenCloud, but against the harness origin. The
  // directory fixture answers these requests; AbortSignal follows the search.
  const searchUsers = graphUserSearch(async (listOptions, requestOptions) => {
    const params = new URLSearchParams();
    if (listOptions.search !== undefined) params.set('$search', listOptions.search);
    if (listOptions.orderBy !== undefined) {
      params.set('$orderby', listOptions.orderBy.join(','));
    }
    const response = await fetch(`/graph/v1.0/users?${params}`, {
      headers: {Accept: 'application/json'},
      signal: requestOptions?.signal,
    });
    if (!response.ok) throw new Error(`The user directory answered with ${response.status}`);
    const payload = (await response.json()) as {
      value?: Array<{
        id?: string;
        displayName?: string;
        onPremisesSamAccountName?: string;
      }>;
    };
    return payload.value ?? [];
  });
  // Space membership and file cards use the same Graph adapters as OpenCloud,
  // against this origin. Like axios, failures carry the status for the resource
  // lookup; the space directory keeps its existing error text.
  const fetchGraph = async (
    path: string,
    requestOptions: {signal?: AbortSignal} | undefined,
    directory: string,
  ): Promise<unknown> => {
    const response = await fetch(new URL(path, window.location.origin).href, {
      headers: {Accept: 'application/json'},
      signal: requestOptions?.signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error(`The ${directory} answered with ${response.status}`), {
        response: {status: response.status},
      });
    }
    return (await response.json()) as unknown;
  };
  const graphGet: GraphGet = (path, requestOptions) =>
    fetchGraph(path, requestOptions, 'Graph');
  const spaceDirectory = graphSpaceDirectory((path, requestOptions) =>
    fetchGraph(path, requestOptions, 'space directory'),
  );
  const lookupResource = cachedResourceLookup(graphResourceLookup(graphGet));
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
          openCloudUrl: window.location.origin,
          userId: options.userId,
          ...(options.panel === 'space'
            ? {
                lookupResource,
                space: {id: options.spaceId, name: options.spaceName},
                directory: spaceDirectory,
              }
            : options.panel === 'share'
              ? {
                  references: options.references,
                  space:
                    options.spaceDriveType === 'none'
                      ? null
                      : {
                          id: options.spaceId,
                          name: options.spaceName,
                          driveType: options.spaceDriveType,
                        },
                  close: closeShare,
                }
              : {
                  lookupResource,
                  roomId: typeof route.params.roomId === 'string' ? route.params.roomId : undefined,
                  searchUsers,
                  searchMinLength: options.searchMinLength,
                }),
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
