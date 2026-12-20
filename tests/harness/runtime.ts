import designSystem from '@opencloud-eu/design-system';
import {type App, type Component, createApp, defineComponent, h} from 'vue';
import {
  createRouter,
  createWebHashHistory,
  type RouteRecordRaw,
  RouterView,
} from 'vue-router';
import {createGettext} from 'vue3-gettext';
import translations from '../../l10n/translations.json';
import {browserDeps} from '../../src/auth/browser';
import HeaderChatIndicator from '../../src/components/HeaderChatIndicator.vue';
import type {ShareResult} from '../../src/components/ShareToChat.vue';
import {useStore} from '../../src/composables/useStore';
import {parseChatConfig} from '../../src/config';
import type {PickFile} from '../../src/files/attach';
import {cachedResourceLookup, graphResourceLookup} from '../../src/files/lookup';
import {
  FILE_REFERENCE_FIELD,
  readFileReference,
  type FileReference,
} from '../../src/files/reference';
import type {ShareResourceLike} from '../../src/files/share';
import {createBrowserNotifications} from '../../src/notify/browserNotifications';
import {createNotificationClaims} from '../../src/notify/dedupe';
import {
  createHeaderUnread,
  type HeaderUnread,
  type HeaderUnreadState,
} from '../../src/notify/headerUnread';
import {createBrowserNotifier} from '../../src/notify/notifier';
import {graphSpaceDirectory, type GraphGet} from '../../src/space/graphDirectory';
import {graphUserSearch} from '../../src/ui/userSearch';
import {themes} from './themes';

declare global {
  interface Window {
    /** Options of every mocked file-picker call, in call order. */
    __harnessPickFileCalls: Array<{spaceId?: string}>;
  }
}

export type HarnessPickFileResult = ShareResourceLike | null | 'error';

/**
 * What a test can set through the address of the harness page. Later parts
 * (app configuration, mocked homeserver, signed-in user) add their options here.
 *
 * `?pickFile=<JSON array>` enables the mocked OpenCloud file picker. Each click
 * consumes one entry: an object is returned as the picked resource, `null` cancels
 * and the string `"error"` rejects. An exhausted sequence cancels as well. Calls
 * are recorded in `window.__harnessPickFileCalls`, including the optional spaceId.
 * Without this query the view and space panel receive no pickFile prop and show
 * no attach button.
 *
 * `?panel=header` shows a mocked OpenCloud top bar above the router outlet. With
 * an empty fragment it starts on `#/harness-files`; the chat route remains
 * available and receives the same unread link as the header indicator. The
 * optional `?notifications=<value>` is passed through as app configuration, so
 * `notifications=false` disables the header and its background sync. The space panel
 * also accepts `?assistantUser=…` and `?assistantMatrixIds=<JSON array>`.
 */
export type HarnessOptions = {
  /** Language of the interface (`?lang=de`), English by default. */
  language: string;
  /**
   * Configuration of the app as OpenCloud Web would pass it from apps.yaml:
   * `?homeserverUrl=…`, `?elementWebUrl=…`, `?notifications=…` and `?assistantUser=…`.
   * `?assistantMatrixIds=…` is decoded as JSON. A key that is not given is not set.
   */
  applicationConfig: Record<string, unknown>;
  /** Id of the signed-in OpenCloud user (`?user=…`), `alice-id` by default. */
  userId: string;
  /** Minimum query length (`?searchMinLength=…`), three by default in the view. */
  searchMinLength?: number;
  /** Theme of OpenCloud (`?theme=dark`), the light one by default. */
  theme: keyof typeof themes;
  /** Show the space panel, the share dialog or the mocked top bar with the router below. */
  panel: 'space' | 'share' | 'header' | null;
  /** Space passed to the panel or share dialog (`?spaceId=…&spaceName=…`). */
  spaceId: string;
  spaceName: string;
  /** Drive type for the share dialog; `none` passes no space (`?spaceDriveType=…`). */
  spaceDriveType: string;
  /** Checked file references for the share dialog (`?refs=<JSON array>`). */
  references: FileReference[];
  /** Sequential mocked picker results; null means that no picker is provided. */
  pickFile: HarnessPickFileResult[] | null;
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

/** A present but malformed picker option enables a picker which only cancels. */
function readPickFileResults(raw: string | null): HarnessPickFileResult[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((candidate): HarnessPickFileResult => {
      if (candidate === null || candidate === 'error') return candidate;
      if (typeof candidate === 'object' && !Array.isArray(candidate)) {
        return candidate as ShareResourceLike;
      }
      return null;
    });
  } catch {
    return [];
  }
}

export function readHarnessOptions(search: string): HarnessOptions {
  const params = new URLSearchParams(search);
  const applicationConfig: Record<string, unknown> = {};
  for (const key of ['homeserverUrl', 'elementWebUrl', 'notifications', 'assistantUser']) {
    if (params.has(key)) applicationConfig[key] = params.get(key);
  }
  const rawAssistantMatrixIds = params.get('assistantMatrixIds');
  if (rawAssistantMatrixIds !== null) {
    try {
      applicationConfig.assistantMatrixIds = JSON.parse(rawAssistantMatrixIds) as unknown;
    } catch {
      // The production parser safely disables the feature for this invalid value.
      applicationConfig.assistantMatrixIds = rawAssistantMatrixIds;
    }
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
    panel: panel === 'space' || panel === 'share' || panel === 'header' ? panel : null,
    spaceId: params.get('spaceId') ?? 'storage$ABC-123',
    spaceName: params.get('spaceName') ?? 'Project',
    spaceDriveType: params.get('spaceDriveType') ?? 'project',
    references: readShareReferences(params.get('refs')),
    pickFile: readPickFileResults(params.get('pickFile')),
  };
}

const harnessFiles = defineComponent({
  name: 'HarnessFiles',
  setup: () => () =>
    h(
      'div',
      {class: 'harness-files-placeholder', 'data-testid': 'harness-files'},
      'Files',
    ),
});

const hiddenHeaderState: HeaderUnreadState = {
  visible: false,
  total: 0,
  singleUnreadRoomId: null,
};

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
  const gettext = createGettext({
    defaultLanguage: options.language,
    translations,
    silent: true,
  });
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

  window.__harnessPickFileCalls = [];
  let pickIndex = 0;
  const pickFile: PickFile | undefined =
    options.pickFile === null
      ? undefined
      : async (pickOptions) => {
          const call: {spaceId?: string} = {};
          if (pickOptions?.spaceId !== undefined) call.spaceId = pickOptions.spaceId;
          window.__harnessPickFileCalls.push(call);
          const result = options.pickFile?.[pickIndex] ?? null;
          pickIndex += 1;
          if (result === 'error') throw new Error('The mocked file picker failed');
          return result;
        };

  function openChat(roomId?: string): void {
    void router.push({
      name: 'matrix-chat-chat',
      params: roomId ? {roomId} : {},
    });
  }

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
            $gettext: gettext.$gettext,
            open: openChat,
          });
          return {deps, notifier};
        })()
      : undefined;
  const notifier = notificationRuntime?.notifier;
  const headerUnread: HeaderUnread | undefined =
    options.panel === 'header' && notificationRuntime && config.ok === true
      ? createHeaderUnread({
          deps: notificationRuntime.deps,
          homeserverUrl: config.config.homeserverUrl,
          ownerId: options.userId,
          onNews: notificationRuntime.notifier.handleNews,
        })
      : undefined;

  // The header is present on files pages too. Start there instead of mounting
  // ChatView merely because the hash router would otherwise choose its index route.
  if (options.panel === 'header' && window.location.hash === '') {
    const url = new URL(window.location.href);
    url.hash = '/harness-files';
    window.history.replaceState(window.history.state, '', url.href);
  }

  const routes: RouteRecordRaw[] = [
    ...(options.panel === 'header'
      ? [{path: '/harness-files', name: 'harness-files', component: harnessFiles}]
      : []),
    {
      path: '/:roomId?',
      name: 'matrix-chat-chat',
      component: view,
      props: (route) => ({
        config,
        redirectUri,
        openCloudUrl: window.location.origin,
        userId: options.userId,
        notifier,
        ...(options.panel === 'space'
          ? {
              lookupResource,
              ...(pickFile ? {pickFile} : {}),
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
                ...(pickFile ? {pickFile} : {}),
                ...(headerUnread ? {unread: headerUnread} : {}),
                roomId: typeof route.params.roomId === 'string' ? route.params.roomId : undefined,
                searchUsers,
                searchMinLength: options.searchMinLength,
              }),
      }),
    },
  ];
  const router = createRouter({
    history: createWebHashHistory(),
    routes,
  });
  const root =
    options.panel === 'header'
      ? defineComponent({
          name: 'HarnessHeaderRuntime',
          setup() {
            const headerState = useStore(() => headerUnread?.state, hiddenHeaderState);
            return () =>
              h('div', {class: 'harness-header-layout'}, [
                h(
                  'header',
                  {
                    id: 'harness-topbar',
                    'aria-label': 'Top bar',
                    'data-testid': 'harness-topbar',
                  },
                  [
                    h(
                      'a',
                      {
                        class: 'harness-topbar-files',
                        href: '#/harness-files',
                        'data-testid': 'harness-files-link',
                      },
                      'Files',
                    ),
                    h(
                      'div',
                      {
                        class: 'harness-topbar-right',
                        'data-testid': 'harness-topbar-right',
                      },
                      [
                        headerState.value.visible
                          ? h(HeaderChatIndicator, {
                              total: headerState.value.total,
                              singleUnreadRoomId: headerState.value.singleUnreadRoomId,
                              open: (roomId?: string) => {
                                void router.push({
                                  name: 'matrix-chat-chat',
                                  params: roomId ? {roomId} : {},
                                });
                              },
                            })
                          : null,
                      ],
                    ),
                  ],
                ),
                h(
                  'div',
                  {id: 'harness-router-view', 'data-testid': 'harness-router-view'},
                  [h(RouterView)],
                ),
              ]);
          },
        })
      : RouterView;
  const app = createApp(root);
  app.use(gettext);
  // The icons are served by the harness (`vite.harness.config.ts`), in OpenCloud by the host.
  app.use(designSystem, {iconUrlPrefix: '/', tokens: {roles: themes[options.theme]}});
  app.use(router);
  app.onUnmount(() => {
    headerUnread?.dispose();
  });
  document.documentElement.lang = options.language;
  app.mount(target);
  return app;
}
