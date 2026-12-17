<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue';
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
import {type ChatClient, startChatClient} from '../matrix/client';
import {type ChatState, emptyChatState} from '../matrix/types';

const props = defineProps<{
  /** Checked configuration of the app. */
  config: ChatConfigResult;
  /** Id of the signed-in OpenCloud user; the session at the homeserver belongs to them. */
  userId?: string;
  /** Address of the return page of the sign-in (`signin-callback.html`). */
  redirectUri?: string;
}>();

/** What is wrong with the address of the homeserver, if the chat can't be used. */
const problem = computed(() => (props.config.ok === false ? props.config.homeserverUrlProblem : null));
const homeserverUrl = computed(() =>
  props.config.ok === true ? props.config.config.homeserverUrl : null,
);

const {$gettext} = useGettext();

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

/** The Matrix client of the session; it runs only while this view shows a session. */
let chatClient: ChatClient | null = null;
const chat = shallowRef<ChatState>(emptyChatState);

function stopChat() {
  chatClient?.stop();
  chatClient = null;
  chat.value = emptyChatState;
}

/** Starts the client for this session; an earlier one is stopped and its data dropped. */
function startChat(current: ChatSession) {
  stopChat();
  const client = startChatClient({
    homeserverUrl: current.homeserverUrl,
    userId: current.userId,
    deviceId: current.deviceId,
    accessToken: tokenSource.accessToken,
    fetch: deps.fetch,
    onSignedOut() {
      if (chatClient !== client) return;
      session.value = null;
      failure.value = 'signed-out';
    },
  });
  chatClient = client;
  chat.value = client.state.getSnapshot();
  client.state.subscribe((state) => {
    if (chatClient === client) chat.value = state;
  });
}

// Same account and device: a renewed token is no reason to start again.
watch(
  () => (session.value ? `${session.value.userId}|${session.value.deviceId}` : null),
  () => (session.value ? startChat(session.value) : stopChat()),
);

/** Takes over the stored session if it belongs to this user and homeserver, and renews it if needed. */
async function loadSession() {
  if (!props.userId || !homeserverUrl.value) {
    session.value = null;
    return;
  }
  const stored = await claimSession(deps, props.userId, homeserverUrl.value);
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
}

async function onSignIn() {
  if (signingIn.value || !props.userId || !props.redirectUri || !homeserverUrl.value) return;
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
      redirectUri: props.redirectUri,
      origin: window.location.origin,
      ownerId: props.userId,
      clientName: 'OpenCloud Chat',
      popup,
      target: window,
    });
  } catch (error) {
    failure.value = authErrorCode(error);
  } finally {
    signingIn.value = false;
  }
}

async function onSignOut() {
  session.value = null;
  failure.value = null;
  await discardSession(deps);
}

/** Another tab signed in or out. */
function onStorage(event: StorageEvent) {
  if (event.key === null || event.key === sessionStorageKey) void loadSession();
}

watch([() => props.userId, homeserverUrl], () => void loadSession(), {immediate: true});
onMounted(() => window.addEventListener('storage', onStorage));
onBeforeUnmount(() => {
  window.removeEventListener('storage', onStorage);
  stopChat();
});
</script>

<template>
  <main class="matrix-chat" data-testid="matrix-chat">
    <h1 class="matrix-chat-title">{{ $gettext('Chat') }}</h1>
    <div
      v-if="problem"
      class="matrix-chat-not-configured"
      data-testid="matrix-chat-not-configured"
      role="status"
    >
      <p>{{ $gettext('The chat is not set up yet.') }}</p>
      <p v-if="problem === 'missing'">
        {{
          $gettext(
            'The address of the Matrix homeserver is missing. An administrator has to enter it as "homeserverUrl" in the configuration of the app "matrix-chat" (apps.yaml), for example https://matrix.example.org.',
          )
        }}
      </p>
      <p v-else>
        {{
          $gettext(
            'The address of the Matrix homeserver is not valid. An administrator has to enter it as "homeserverUrl" in the configuration of the app "matrix-chat" (apps.yaml): a complete address starting with https:// and without user name, password, query or fragment, for example https://matrix.example.org.',
          )
        }}
      </p>
    </div>
    <div v-else-if="session" class="matrix-chat-signed-in" data-testid="matrix-chat-signed-in">
      <p>
        {{ $gettext('Signed in as') }}
        <strong data-testid="matrix-chat-user-id">{{ session.userId }}</strong>
      </p>
      <!-- Placeholder until the interface with room list and history follows (1.5). -->
      <p data-testid="matrix-chat-connection" :data-state="chat.connection" role="status">
        <template v-if="chat.connection === 'ready'">
          {{
            $gettext('Rooms: %{rooms}, invitations: %{invites}', {
              rooms: String(chat.rooms.length),
              invites: String(chat.invites.length),
            })
          }}
        </template>
        <template v-else-if="chat.connection === 'unreachable'">
          {{ $gettext('The Matrix homeserver cannot be reached. The chat keeps trying.') }}
        </template>
        <template v-else>{{ $gettext('Loading the chat …') }}</template>
      </p>
      <button
        type="button"
        class="matrix-chat-button"
        data-testid="matrix-chat-sign-out"
        @click="onSignOut"
      >
        {{ $gettext('Sign out') }}
      </button>
    </div>
    <div v-else class="matrix-chat-signed-out" data-testid="matrix-chat-signed-out">
      <p>
        {{
          $gettext(
            'Signing in to the chat opens a small window and uses the OpenCloud account. No password is needed.',
          )
        }}
      </p>
      <p v-if="failureText" class="matrix-chat-failure" data-testid="matrix-chat-failure" role="alert">
        {{ failureText }}
      </p>
      <p v-if="signingIn" data-testid="matrix-chat-signing-in" role="status">
        {{ $gettext('Signing in … Please finish the sign-in in the window that has opened.') }}
      </p>
      <button
        type="button"
        class="matrix-chat-button matrix-chat-button-primary"
        data-testid="matrix-chat-sign-in"
        :disabled="signingIn"
        @click="onSignIn"
      >
        {{ $gettext('Sign in') }}
      </button>
    </div>
  </main>
</template>

<style scoped>
.matrix-chat {
  box-sizing: border-box;
  height: 100%;
  padding: 1.5rem;
  overflow: auto;
  color: var(--oc-role-on-surface, inherit);
  background-color: var(--oc-role-surface, transparent);
}

.matrix-chat-title {
  margin: 0 0 0.5rem;
  font-size: 1.5rem;
  font-weight: 600;
}

.matrix-chat-not-configured p {
  max-width: 40rem;
  margin: 0 0 0.5rem;
}

.matrix-chat-signed-in p,
.matrix-chat-signed-out p {
  max-width: 40rem;
  margin: 0 0 0.75rem;
}

/* Plain buttons for now; the interface with the components of OpenCloud follows (1.5). */
.matrix-chat-button {
  padding: 0.5rem 1rem;
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--oc-role-outline, currentColor);
  border-radius: 0.5rem;
}

.matrix-chat-button-primary {
  color: var(--oc-role-on-primary, #fff);
  background-color: var(--oc-role-primary, #20434f);
  border-color: transparent;
}

.matrix-chat-button:disabled {
  cursor: default;
  opacity: 0.6;
}

.matrix-chat-failure {
  color: var(--oc-role-error, #b3261e);
}
</style>
