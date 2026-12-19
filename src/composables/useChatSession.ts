import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue';
import {useGettext} from 'vue3-gettext';
import {browserDeps} from '../auth/browser';
import {type AuthErrorCode, authErrorCode} from '../auth/errors';
import {signIn} from '../auth/login';
import {
  type ChatSession,
  claimSession,
  createTokenSource,
  discardSession,
  sessionStorageKey,
} from '../auth/session';
import type {ChatConfigResult} from '../config';

export type ChatSessionOptions = {
  config: MaybeRefOrGetter<ChatConfigResult>;
  userId: MaybeRefOrGetter<string | undefined>;
  redirectUri: MaybeRefOrGetter<string | undefined>;
  /** Called after a same-tab operation could have changed the stored session. */
  onSessionChange?: () => void;
};

/** Session and popup sign-in shared by the chat view and the space sidebar panel. */
export function useChatSession(options: ChatSessionOptions) {
  const {$gettext} = useGettext();
  const problem = computed(() => {
    const config = toValue(options.config);
    return config.ok === false ? config.homeserverUrlProblem : null;
  });
  const homeserverUrl = computed(() => {
    const config = toValue(options.config);
    return config.ok === true ? config.config.homeserverUrl : null;
  });

  const deps = browserDeps();
  const tokenSource = createTokenSource(deps);
  const session = shallowRef<ChatSession | null>(null);
  const signingIn = ref(false);
  /** Why the last sign-in failed or the session ended, shown until the next attempt. */
  const failure = ref<AuthErrorCode | null>(null);

  const failureText = computed(() => {
    switch (failure.value) {
      case null:
        return '';
      case 'popup-blocked':
        return $gettext(
          'The browser has blocked the sign-in window. Please allow pop-ups for this page and try again.',
        );
      case 'popup-closed':
        return $gettext('The sign-in window was closed before the sign-in was finished.');
      case 'timeout':
        return $gettext('The sign-in took too long and was cancelled.');
      case 'denied':
        return $gettext('The sign-in was refused.');
      case 'unavailable':
        return $gettext('The Matrix homeserver cannot be reached. Please try again later.');
      case 'signed-out':
        return $gettext('The chat session has expired. Please sign in again.');
      default:
        return $gettext('The sign-in failed. Please try again.');
    }
  });

  /** Takes over the stored session if it belongs to this user and homeserver, and renews it if needed. */
  async function loadSession() {
    try {
      const userId = toValue(options.userId);
      if (!userId || !homeserverUrl.value) {
        session.value = null;
        return;
      }
      const stored = await claimSession(deps, userId, homeserverUrl.value);
      session.value = stored;
      if (!stored) return;
      try {
        await tokenSource.accessToken();
      } catch (error) {
        // Not reachable right now: the session stays, the next request tries again.
        if (authErrorCode(error) !== 'signed-out') return;
        session.value = null;
        failure.value = 'signed-out';
      }
    } finally {
      // Claiming can revoke another owner's session and renewal can end this one.
      options.onSessionChange?.();
    }
  }

  async function onSignIn() {
    const userId = toValue(options.userId);
    const redirectUri = toValue(options.redirectUri);
    if (signingIn.value || !userId || !redirectUri || !homeserverUrl.value) return;
    failure.value = null;
    // Before anything asynchronous: browsers only allow a popup directly in the click.
    const popup = window.open('', 'matrix-chat-signin', 'popup,width=520,height=720');
    if (!popup) {
      failure.value = 'popup-blocked';
      return;
    }
    signingIn.value = true;
    try {
      session.value = await signIn(deps, {
        homeserverUrl: homeserverUrl.value,
        redirectUri,
        origin: window.location.origin,
        ownerId: userId,
        clientName: 'OpenCloud Chat',
        popup,
        target: window,
      });
      options.onSessionChange?.();
    } catch (error) {
      failure.value = authErrorCode(error);
    } finally {
      signingIn.value = false;
    }
  }

  async function onSignOut() {
    session.value = null;
    failure.value = null;
    // discardSession removes the stored session synchronously before its first await.
    const discarding = discardSession(deps);
    options.onSessionChange?.();
    await discarding;
  }

  /** Marks the current session as ended; the owner of the client checks its identity first. */
  function handleSignedOut() {
    session.value = null;
    failure.value = 'signed-out';
    options.onSessionChange?.();
  }

  /** Another tab signed in or out. */
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === sessionStorageKey) void loadSession();
  }

  watch([() => toValue(options.userId), homeserverUrl], () => void loadSession(), {
    immediate: true,
  });
  onMounted(() => window.addEventListener('storage', onStorage));
  onBeforeUnmount(() => window.removeEventListener('storage', onStorage));

  return {
    problem,
    homeserverUrl,
    deps,
    tokenSource,
    session,
    signingIn,
    failure,
    failureText,
    loadSession,
    onSignIn,
    onSignOut,
    handleSignedOut,
  };
}
