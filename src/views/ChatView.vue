<script setup lang="ts">
import {
  computed,
  getCurrentInstance,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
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
import ChatNotice from '../components/ChatNotice.vue';
import NewConversation from '../components/NewConversation.vue';
import RoomConversation from '../components/RoomConversation.vue';
import RoomList, {type InviteStatus} from '../components/RoomList.vue';
import {useStore} from '../composables/useStore';
import type {ChatConfigResult} from '../config';
import {type ChatClient, startChatClient} from '../matrix/client';
import {emptyChatState} from '../matrix/types';
import {elementHomeUrl, elementRoomUrl} from '../ui/element';
import type {UserSearchFn} from '../ui/userSearch';

const props = defineProps<{
  /** Checked configuration of the app. */
  config: ChatConfigResult;
  /** Id of the signed-in OpenCloud user; the session at the homeserver belongs to them. */
  userId?: string;
  /** Address of the return page of the sign-in (`signin-callback.html`). */
  redirectUri?: string;
  /** Id of the room that is open, from the route; reloading and "back" keep it. */
  roomId?: string;
  /** User search of OpenCloud, offered only when the host provides it. */
  searchUsers?: UserSearchFn;
  /** Minimum query length from the sharing capabilities of OpenCloud. */
  searchMinLength?: number;
}>();

/** What is wrong with the address of the homeserver, if the chat can't be used. */
const problem = computed(() => (props.config.ok === false ? props.config.homeserverUrlProblem : null));
const homeserverUrl = computed(() =>
  props.config.ok === true ? props.config.config.homeserverUrl : null,
);
/** Base address of Element Web; without it nothing points there. */
const elementWebUrl = computed(() =>
  props.config.ok === true ? (props.config.config.elementWebUrl ?? null) : null,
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
const chatClient = shallowRef<ChatClient | null>(null);
const chat = useStore(() => chatClient.value?.state, emptyChatState);
/** The client has shown rooms once: if the homeserver fails later, they stay on the screen. */
const loadedOnce = ref(false);
const inviteStatus = reactive<Record<string, InviteStatus | undefined>>({});

function stopChat() {
  chatClient.value?.stop();
  chatClient.value = null;
  loadedOnce.value = false;
  for (const roomId of Object.keys(inviteStatus)) delete inviteStatus[roomId];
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
    emptyRoomName: $gettext('Unnamed room'),
    onSignedOut() {
      if (chatClient.value !== client) return;
      session.value = null;
      failure.value = 'signed-out';
    },
  });
  chatClient.value = client;
}

watch(
  () => chat.value.connection,
  (connection) => {
    if (connection === 'ready') loadedOnce.value = true;
  },
);

// The route says which room is open; the client holds its history.
const selectedRoomId = computed(() => props.roomId || null);
watch([chatClient, selectedRoomId], () => chatClient.value?.selectRoom(selectedRoomId.value), {
  immediate: true,
});

const selectedRoom = computed(() =>
  chat.value.rooms.find((room) => room.id === selectedRoomId.value),
);
/** History of the open room; null while there is none or the client still holds another one. */
const timeline = computed(() =>
  chat.value.timeline?.roomId === selectedRoomId.value ? chat.value.timeline : null,
);
const elementUrl = computed(() => (elementWebUrl.value ? elementHomeUrl(elementWebUrl.value) : null));
const selectedRoomElementUrl = computed(() =>
  elementWebUrl.value && selectedRoomId.value
    ? elementRoomUrl(elementWebUrl.value, selectedRoomId.value)
    : undefined,
);

// The router of OpenCloud Web, as every component has it; the route keeps its name.
const router = getCurrentInstance()?.proxy?.$router;
const roomList = useTemplateRef<{$el: HTMLElement}>('roomList');

async function answerInvite(roomId: string, accept: boolean) {
  const client = chatClient.value;
  if (!client || inviteStatus[roomId] === 'busy') return;
  const invite = chat.value.invites.find((entry) => entry.roomId === roomId);
  inviteStatus[roomId] = 'busy';
  const done = accept ? await client.acceptInvite(roomId) : await client.declineInvite(roomId);
  if (chatClient.value !== client) return;
  if (!done) {
    inviteStatus[roomId] = 'failed';
    return;
  }
  delete inviteStatus[roomId];
  // The buttons of the invitation are gone: the keyboard goes on at the list.
  roomList.value?.$el.focus();
  if (accept && invite?.isSpace === false) void router?.push({params: {roomId}});
}

/** Opens a DM only for the client and session that were current at the click. */
async function openConversation(userId: string) {
  const client = chatClient.value;
  const currentSession = session.value;
  if (!client || !currentSession) return {roomId: null, current: false};
  let roomId: string | null;
  try {
    roomId = await client.openDirect(userId);
  } catch {
    roomId = null;
  }
  const current = chatClient.value === client && session.value === currentSession;
  // The room can make the empty state disappear and unmount the search before
  // its promise continuation runs. Navigate here, while this client is current.
  if (current && roomId) void router?.push({params: {roomId}});
  return {roomId, current};
}

/** "Try again": a client that never got an answer starts anew, a running one asks at once. */
function onRetryConnection() {
  if (!session.value) return;
  if (loadedOnce.value) chatClient.value?.reconnect();
  else startChat(session.value);
}

/** The current time for "today" and "yesterday", renewed every minute. */
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;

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
onMounted(() => {
  window.addEventListener('storage', onStorage);
  clock = setInterval(() => (now.value = Date.now()), 60_000);
});
onBeforeUnmount(() => {
  window.removeEventListener('storage', onStorage);
  clearInterval(clock);
  stopChat();
});
</script>

<template>
  <main class="matrix-chat" data-testid="matrix-chat">
    <header class="matrix-chat-header">
      <h1 class="matrix-chat-title">{{ $gettext('Chat') }}</h1>
      <div v-if="session && !problem" class="matrix-chat-account" data-testid="matrix-chat-signed-in">
        <span class="matrix-chat-account-name">
          {{ $gettext('Signed in as') }}
          <strong data-testid="matrix-chat-user-id">{{ session.userId }}</strong>
        </span>
        <oc-button
          v-if="elementUrl"
          type="a"
          appearance="outline"
          size="small"
          :href="elementUrl"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="matrix-chat-open-element"
        >
          <oc-icon name="external-link" fill-type="line" size="small" />
          {{ $gettext('Open Element') }}
        </oc-button>
        <oc-button appearance="outline" size="small" data-testid="matrix-chat-sign-out" @click="onSignOut">
          {{ $gettext('Sign out') }}
        </oc-button>
      </div>
    </header>

    <div v-if="problem" class="matrix-chat-state" data-testid="matrix-chat-not-configured" role="status">
      <chat-notice icon="chat-off" :title="$gettext('The chat is not set up yet.')">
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
      </chat-notice>
    </div>

    <div v-else-if="!session" class="matrix-chat-state" data-testid="matrix-chat-signed-out">
      <chat-notice icon="login-box" :title="$gettext('Sign in to the chat')">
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
        <template #actions>
          <oc-button
            appearance="filled"
            data-testid="matrix-chat-sign-in"
            :disabled="signingIn"
            @click="onSignIn"
          >
            {{ $gettext('Sign in') }}
          </oc-button>
        </template>
      </chat-notice>
    </div>

    <div
      v-else
      class="matrix-chat-state"
      data-testid="matrix-chat-connection"
      :data-state="chat.connection"
    >
      <div
        v-if="chat.connection === 'unreachable'"
        class="matrix-chat-unreachable"
        :class="{'matrix-chat-unreachable-banner': loadedOnce}"
        data-testid="matrix-chat-unreachable"
        role="alert"
      >
        <chat-notice
          v-if="!loadedOnce"
          icon="wifi-off"
          :title="$gettext('The Matrix homeserver cannot be reached.')"
        >
          <p>{{ $gettext('The chat keeps trying. You can also try again right now.') }}</p>
          <template #actions>
            <oc-button appearance="filled" data-testid="matrix-chat-retry" @click="onRetryConnection">
              {{ $gettext('Try again') }}
            </oc-button>
          </template>
        </chat-notice>
        <template v-else>
          <span>
            {{ $gettext('The Matrix homeserver cannot be reached. The chat keeps trying.') }}
          </span>
          <oc-button
            appearance="outline"
            size="small"
            data-testid="matrix-chat-retry"
            @click="onRetryConnection"
          >
            {{ $gettext('Try again') }}
          </oc-button>
        </template>
      </div>

      <div
        v-if="chat.connection !== 'ready' && !loadedOnce"
        v-show="chat.connection !== 'unreachable'"
        class="matrix-chat-loading"
        data-testid="matrix-chat-loading"
        role="status"
      >
        <oc-spinner size="large" :aria-label="$gettext('Loading the chat …')" />
        <p aria-hidden="true">{{ $gettext('Loading the chat …') }}</p>
      </div>

      <chat-notice
        v-else-if="chat.rooms.length === 0 && chat.invites.length === 0"
        icon="chat-new"
        :title="$gettext('No rooms yet')"
        data-testid="matrix-chat-no-rooms"
      >
        <p>
          {{ $gettext('You are not in any room yet. Invitations to rooms will show up here.') }}
        </p>
        <new-conversation
          v-if="searchUsers && session && chatClient"
          class="matrix-chat-new-conversation-empty"
          :search="searchUsers"
          :own-user-id="userId"
          :matrix-user-id="session.userId"
          :min-length="searchMinLength"
          :open-direct="openConversation"
        />
        <p v-if="elementUrl" data-testid="matrix-chat-element-hint">
          {{
            $gettext(
              'Threads, calls, settings and creating rooms are available in Element, the complete chat client.',
            )
          }}
        </p>
        <template v-if="elementUrl" #actions>
          <oc-button
            type="a"
            appearance="outline"
            :href="elementUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <oc-icon name="external-link" fill-type="line" size="small" />
            {{ $gettext('Open Element') }}
          </oc-button>
        </template>
      </chat-notice>

      <div
        v-else
        class="matrix-chat-layout"
        :class="{'matrix-chat-layout-room': selectedRoomId !== null}"
      >
        <aside class="matrix-chat-sidebar">
          <new-conversation
            v-if="searchUsers && session && chatClient"
            :search="searchUsers"
            :own-user-id="userId"
            :matrix-user-id="session.userId"
            :min-length="searchMinLength"
            :open-direct="openConversation"
          />
          <room-list
            ref="roomList"
            class="matrix-chat-sidebar-list"
            tabindex="-1"
            :rooms="chat.rooms"
            :invites="chat.invites"
            :selected-room-id="selectedRoomId ?? undefined"
            :invite-status="inviteStatus"
            :now="now"
            @accept="answerInvite($event, true)"
            @decline="answerInvite($event, false)"
          />
          <p v-if="elementUrl" class="matrix-chat-element-hint" data-testid="matrix-chat-element-hint">
            {{
              $gettext(
                'Threads, calls, settings and creating rooms are available in Element, the complete chat client.',
              )
            }}
            <a :href="elementUrl" target="_blank" rel="noopener noreferrer">
              {{ $gettext('Open Element') }}
            </a>
          </p>
        </aside>
        <div class="matrix-chat-main">
          <room-conversation
            v-if="timeline"
            :room-name="selectedRoom?.name ?? ''"
            :timeline="timeline"
            :peer-without-account="timeline.peerWithoutAccount"
            :element-room-url="selectedRoomElementUrl"
            :now="now"
            @load-older="chatClient?.loadOlder()"
            @send="chatClient?.sendText($event)"
            @retry="chatClient?.retry($event)"
            @discard="chatClient?.discard($event)"
            @read="chatClient?.markRead()"
          />
          <chat-notice
            v-else-if="selectedRoomId === null"
            icon="chat-1"
            :title="$gettext('No room selected')"
            data-testid="matrix-chat-no-room-selected"
          >
            <p>{{ $gettext('Select a room from the list to read and write messages.') }}</p>
          </chat-notice>
          <chat-notice
            v-else
            icon="question"
            :title="$gettext('This room is not available')"
            data-testid="matrix-chat-room-missing"
          >
            <p>{{ $gettext('The room does not exist, or you are not a member of it.') }}</p>
            <template #actions>
              <oc-button type="router-link" appearance="outline" :to="{params: {roomId: null}}">
                {{ $gettext('All rooms') }}
              </oc-button>
            </template>
          </chat-notice>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.matrix-chat {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  color: var(--oc-role-on-surface, inherit);
  background-color: var(--oc-role-surface, transparent);
}

.matrix-chat-header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--oc-role-outline-variant, #bfc8cc);
}

.matrix-chat-title {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 600;
}

.matrix-chat-account {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  align-items: center;
  min-width: 0;
}

.matrix-chat-account-name {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-state {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.matrix-chat-failure {
  color: var(--oc-role-error, #ba1a1a);
}

.matrix-chat-unreachable {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.matrix-chat-unreachable-banner {
  flex: none;
  flex-flow: row wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 1rem;
  color: var(--oc-role-on-error-container, #410002);
  background-color: var(--oc-role-error-container, #ffdad6);
}

.matrix-chat-loading {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
  align-items: center;
  justify-content: center;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-loading p {
  margin: 0;
}

.matrix-chat-layout {
  display: flex;
  flex: 1;
  min-height: 0;
}

.matrix-chat-sidebar {
  display: flex;
  flex: none;
  flex-direction: column;
  width: 20rem;
  min-height: 0;
  border-right: 1px solid var(--oc-role-outline-variant, #bfc8cc);
}

.matrix-chat-sidebar-list {
  flex: 1;
}

.matrix-chat-sidebar-list:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: -2px;
}

.matrix-chat-new-conversation-empty {
  width: min(100%, 24rem);
  margin: 1rem auto 0;
  text-align: left;
  border-bottom: 0;
}

.matrix-chat-element-hint {
  padding: 0.75rem 1rem;
  margin: 0;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
  border-top: 1px solid var(--oc-role-outline-variant, #bfc8cc);
}

.matrix-chat-element-hint a {
  color: inherit;
  text-decoration: underline;
}

.matrix-chat-element-hint a:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: 2px;
}

.matrix-chat-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

/* Narrow windows: the rooms or the conversation, not both. */
@media (max-width: 48rem) {
  .matrix-chat-sidebar {
    width: auto;
    flex: 1;
    border-right: 0;
  }

  .matrix-chat-layout-room .matrix-chat-sidebar,
  .matrix-chat-layout:not(.matrix-chat-layout-room) .matrix-chat-main {
    display: none;
  }
}
</style>
