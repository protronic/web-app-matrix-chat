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
import type {ChatSession} from '../auth/session';
import ChatNotice from '../components/ChatNotice.vue';
import type {FileCardContext} from '../components/FileCard.vue';
import NewConversation from '../components/NewConversation.vue';
import RoomConversation from '../components/RoomConversation.vue';
import RoomList, {type InviteStatus} from '../components/RoomList.vue';
import {useChatSession} from '../composables/useChatSession';
import {useLiveUnread} from '../composables/useLiveUnread';
import {useStore} from '../composables/useStore';
import type {ChatConfigResult} from '../config';
import {
  pickAttachment,
  sendAttachments,
  type PickFile,
} from '../files/attach';
import type {ResourceLookup} from '../files/lookup';
import type {FileReference} from '../files/reference';
import {type ChatClient, startChatClient} from '../matrix/client';
import {emptyChatState} from '../matrix/types';
import type {NotificationPermissionState} from '../notify/decide';
import type {UnreadLink} from '../notify/headerUnread';
import type {BrowserNotifierLink} from '../notify/notifier';
import {elementHomeUrl, elementRoomUrl} from '../ui/element';
import {deriveNotificationSwitch} from '../ui/notificationSwitch';
import type {UserSearchFn} from '../ui/userSearch';

const props = defineProps<{
  /** Checked configuration of the app. */
  config: ChatConfigResult;
  /** Id of the signed-in OpenCloud user; the session at the homeserver belongs to them. */
  userId?: string;
  /** Address of the return page of the sign-in (`signin-callback.html`). */
  redirectUri?: string;
  /** Base address of OpenCloud Web, used for permanent file links. */
  openCloudUrl: string;
  /** Lookup of OpenCloud resources for file cards, if the host provides it. */
  lookupResource?: ResourceLookup;
  /** Opens the OpenCloud file picker in the personal space, if the host provides it. */
  pickFile?: PickFile;
  /** Id of the room that is open, from the route; reloading and "back" keep it. */
  roomId?: string;
  /** User search of OpenCloud, offered only when the host provides it. */
  searchUsers?: UserSearchFn;
  /** Minimum query length from the sharing capabilities of OpenCloud. */
  searchMinLength?: number;
  /** Tab-wide unread source, supplied by the host when notifications are enabled. */
  unread?: UnreadLink;
  /** Browser notifications, supplied only when the app configuration enables them. */
  notifier?: BrowserNotifierLink;
}>();

const {$gettext} = useGettext();
const fileCards = computed<FileCardContext | undefined>(() =>
  props.lookupResource
    ? {baseUrl: props.openCloudUrl, lookup: props.lookupResource}
    : undefined,
);
const {
  problem,
  deps,
  tokenSource,
  session,
  signingIn,
  failureText,
  onSignIn,
  onSignOut,
  handleSignedOut,
} = useChatSession({
  config: () => props.config,
  userId: () => props.userId,
  redirectUri: () => props.redirectUri,
  onSessionChange: () => props.unread?.sessionChanged(),
});
const liveUnread = useLiveUnread(() => props.unread);

const notificationEnabled = ref(false);
const notificationPermission = ref<NotificationPermissionState>('unsupported');
const notificationLastResult = ref<NotificationPermissionState | null>(null);
const notificationSwitch = computed(() =>
  deriveNotificationSwitch({
    enabled: notificationEnabled.value,
    permission: notificationPermission.value,
    lastResult: notificationLastResult.value,
  }),
);
const notificationHint = computed(() => {
  switch (notificationSwitch.value.hint) {
    case 'unsupported':
      return $gettext(
        'Browser notifications are not supported by this browser or this connection.',
      );
    case 'denied':
      return $gettext(
        'Notifications are blocked for this site in the browser. Allow them in the browser settings for this site, for example via the icon next to the address, then turn this switch on again.',
      );
    case 'default':
      return $gettext(
        'The browser notification request was closed without a decision. Browser notifications remain off.',
      );
    case null:
      return null;
  }
});
let notificationRequest = 0;

function refreshNotificationSwitch() {
  notificationEnabled.value = props.notifier?.enabled() ?? false;
  notificationPermission.value = props.notifier?.permission() ?? 'unsupported';
}

watch(
  () => [props.notifier, session.value] as const,
  () => {
    notificationRequest += 1;
    notificationLastResult.value = null;
    refreshNotificationSwitch();
  },
  {immediate: true},
);

function onNotificationToggle(checked: boolean) {
  const notifier = props.notifier;
  if (!notifier || !session.value) return;
  const request = ++notificationRequest;
  notificationLastResult.value = null;

  if (!checked) {
    notifier.setEnabled(false);
    refreshNotificationSwitch();
    return;
  }

  const current = notifier.permission();
  notificationPermission.value = current;
  if (current === 'default') {
    // This call must stay in the synchronous click task for user activation.
    const pending = notifier.requestPermission();
    void pending.then((result) => {
      if (request !== notificationRequest) return;
      notificationPermission.value = result;
      notificationLastResult.value = result;
      notifier.setEnabled(result === 'granted');
      notificationEnabled.value = notifier.enabled();
    });
    return;
  }

  notificationLastResult.value = current;
  notifier.setEnabled(current === 'granted');
  notificationEnabled.value = notifier.enabled();
}

/** Base address of Element Web; without it nothing points there. */
const elementWebUrl = computed(() =>
  props.config.ok === true ? (props.config.config.elementWebUrl ?? null) : null,
);

/** The Matrix client of the session; it runs only while this view shows a session. */
const chatClient = shallowRef<ChatClient | null>(null);
const chat = useStore(() => chatClient.value?.state, emptyChatState);
/** The client has shown rooms once: if the homeserver fails later, they stay on the screen. */
const loadedOnce = ref(false);
const inviteStatus = reactive<Record<string, InviteStatus | undefined>>({});

function stopChat() {
  liveUnread.stop(chatClient.value);
  chatClient.value = null;
  loadedOnce.value = false;
  for (const roomId of Object.keys(inviteStatus)) delete inviteStatus[roomId];
}

/** Starts the client for this session; an earlier one is stopped and its data dropped. */
function startChat(current: ChatSession) {
  stopChat();
  const client = liveUnread.start(() =>
    startChatClient({
      homeserverUrl: current.homeserverUrl,
      openCloudUrl: props.openCloudUrl,
      userId: current.userId,
      deviceId: current.deviceId,
      accessToken: tokenSource.accessToken,
      fetch: deps.fetch,
      emptyRoomName: $gettext('Unnamed room'),
      onNotification: (candidate) => void props.notifier?.notify(candidate),
      onSignedOut() {
        if (chatClient.value !== client) return;
        handleSignedOut();
      },
    }),
  );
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
let releaseOpenRoom: (() => void) | undefined;
watch(
  [selectedRoomId, () => props.notifier],
  ([roomId, notifier]) => {
    releaseOpenRoom?.();
    releaseOpenRoom = roomId ? notifier?.openRoom(roomId) : undefined;
  },
  {immediate: true},
);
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

/** The full view starts the picker without a space id: the personal space. */
async function composerPickFile(): Promise<FileReference | null> {
  if (!props.pickFile) return null;
  return pickAttachment(props.openCloudUrl, props.pickFile);
}

/** Captures the open room before the asynchronous batch starts. */
function sendMessage(text: string, attachments: FileReference[]) {
  const client = chatClient.value;
  const roomId = timeline.value?.roomId;
  if (!client || !roomId) return;
  if (attachments.length === 0) {
    client.sendText(text);
    return;
  }
  void sendAttachments(client, roomId, text, attachments);
}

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

onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 60_000);
});
onBeforeUnmount(() => {
  notificationRequest += 1;
  releaseOpenRoom?.();
  releaseOpenRoom = undefined;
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

    <div
      v-if="session && notifier && !problem"
      class="matrix-chat-notification-settings"
      data-testid="matrix-chat-notification-settings"
    >
      <oc-switch
        :checked="notificationSwitch.checked"
        :disabled="notificationSwitch.disabled"
        :label="$gettext('Browser notifications')"
        @update:checked="onNotificationToggle"
      />
      <p
        v-if="notificationHint"
        class="matrix-chat-notification-hint"
        data-testid="matrix-chat-notification-hint"
        role="status"
        aria-live="polite"
      >
        {{ notificationHint }}
      </p>
    </div>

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
            :open-cloud-url="openCloudUrl"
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
            :file-cards="fileCards"
            :pick-file="pickFile ? composerPickFile : undefined"
            :now="now"
            :cancel-response="chatClient?.cancelResponse"
            @load-older="chatClient?.loadOlder()"
            @send="sendMessage"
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

.matrix-chat-notification-settings {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  padding: 0.625rem 1rem;
  font-size: 0.875rem;
  border-bottom: 1px solid var(--oc-role-outline-variant);
}

.matrix-chat-notification-hint {
  flex: 1 1 20rem;
  margin: 0;
  color: var(--oc-role-on-surface-variant);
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
