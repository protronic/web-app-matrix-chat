<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import {useGettext} from 'vue3-gettext';
import type {ChatSession} from '../auth/session';
import {useChatSession} from '../composables/useChatSession';
import {useLiveUnread} from '../composables/useLiveUnread';
import {usePanelHeight} from '../composables/usePanelHeight';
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
import type {UnreadLink} from '../notify/headerUnread';
import type {BrowserNotifierLink} from '../notify/notifier';
import {createSpaceChat, emptySpaceChatState, type SpaceChat} from '../space/spaceChat';
import type {SpaceDirectory} from '../space/members';
import {elementRoomUrl} from '../ui/element';
import ChatNotice from './ChatNotice.vue';
import type {FileCardContext} from './FileCard.vue';
import RoomConversation from './RoomConversation.vue';

const props = defineProps<{
  config: ChatConfigResult;
  userId?: string;
  redirectUri?: string;
  /** Base address of OpenCloud Web, used for permanent file links. */
  openCloudUrl: string;
  /** Lookup of OpenCloud resources for file cards, if the host provides it. */
  lookupResource?: ResourceLookup;
  /** Opens the OpenCloud file picker in the current space, if the host provides it. */
  pickFile?: PickFile;
  /** Null while the host is not showing a single project-space selection. */
  space: {id: string; name: string} | null;
  directory: SpaceDirectory;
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

const chatClient = shallowRef<ChatClient | null>(null);
const spaceChat = shallowRef<SpaceChat | null>(null);
const chat = useStore(() => chatClient.value?.state, emptyChatState);
const panel = useStore(() => spaceChat.value?.state, emptySpaceChatState);
const panelElement = useTemplateRef<HTMLElement>('panelElement');
const panelHeight = usePanelHeight(panelElement);
const panelStyle = computed(() =>
  panelHeight.value === null
    ? undefined
    : {height: `${panelHeight.value}px`, flex: 'none'},
);

function stopSpaceChat() {
  spaceChat.value?.stop();
  spaceChat.value = null;
  liveUnread.stop(chatClient.value);
  chatClient.value = null;
}

/** Starts a client and a space opening owned by this panel instance. */
function startSpaceChat(current: ChatSession) {
  stopSpaceChat();
  if (!props.space) return;
  const space = {...props.space};
  const directory = props.directory;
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
  spaceChat.value = createSpaceChat({
    client,
    directory,
    space,
    own: {
      openCloudUserId: props.userId ?? current.ownerId,
      matrixUserId: current.userId,
    },
    assistant:
      props.config.ok === true
        ? {
            assistantUser: props.config.config.assistantUser,
            assistantMatrixIds: props.config.config.assistantMatrixIds,
          }
        : undefined,
  });
}

// A renewed token keeps the same account and device. A different session, space
// or directory gets a completely new client and a new, single reconciliation.
watch(
  [
    () => (session.value ? `${session.value.userId}|${session.value.deviceId}` : null),
    () => props.userId,
    () => props.space?.id,
    () => props.space?.name,
    () => props.directory,
  ],
  () => {
    if (session.value && props.space) startSpaceChat(session.value);
    else stopSpaceChat();
  },
  {immediate: true},
);

const panelStatus = computed(() => {
  if (problem.value) return 'not-configured';
  if (!session.value) return 'signed-out';
  if (chat.value.connection === 'unreachable') return 'unreachable';
  return panel.value.status;
});
const selectedRoom = computed(() =>
  chat.value.rooms.find((room) => room.id === panel.value.roomId),
);
const timeline = computed(() =>
  panel.value.status === 'member' && chat.value.timeline?.roomId === panel.value.roomId
    ? chat.value.timeline
    : null,
);
const displayedRoomId = computed(() => timeline.value?.roomId ?? null);
let releaseOpenRoom: (() => void) | undefined;
watch(
  [displayedRoomId, () => props.notifier],
  ([roomId, notifier]) => {
    releaseOpenRoom?.();
    releaseOpenRoom = roomId ? notifier?.openRoom(roomId) : undefined;
  },
  {immediate: true},
);
const elementWebUrl = computed(() =>
  props.config.ok === true ? (props.config.config.elementWebUrl ?? null) : null,
);
const selectedRoomElementUrl = computed(() =>
  elementWebUrl.value && panel.value.roomId
    ? elementRoomUrl(elementWebUrl.value, panel.value.roomId)
    : undefined,
);

/** The sidebar tab starts the picker in the space whose chat it shows. */
async function composerPickFile(): Promise<FileReference | null> {
  const pickFile = props.pickFile;
  const space = props.space;
  if (!pickFile || !space) return null;
  return pickAttachment(props.openCloudUrl, pickFile, {spaceId: space.id});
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

function setUp() {
  void spaceChat.value?.setUp();
}

function retry() {
  void spaceChat.value?.retry();
}

const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 60_000);
});
onBeforeUnmount(() => {
  releaseOpenRoom?.();
  releaseOpenRoom = undefined;
  clearInterval(clock);
  stopSpaceChat();
});
</script>

<template>
  <section
    ref="panelElement"
    class="matrix-chat-space-panel"
    data-testid="matrix-chat-space-panel"
    :style="panelStyle"
    :data-state="panelStatus"
    :data-reconcile="panel.reconcile"
    :aria-label="$gettext('Chat')"
  >
    <header class="matrix-chat-space-header">
      <div class="matrix-chat-space-title-line">
        <h2 class="matrix-chat-space-title">{{ $gettext('Chat') }}</h2>
        <oc-button
          v-if="session && !problem"
          appearance="outline"
          size="small"
          data-testid="matrix-chat-sign-out"
          @click="onSignOut"
        >
          {{ $gettext('Sign out') }}
        </oc-button>
      </div>
      <p v-if="space" class="matrix-chat-space-name">{{ space.name }}</p>
      <p
        v-if="session && !problem"
        class="matrix-chat-space-account"
        data-testid="matrix-chat-signed-in"
      >
        {{ $gettext('Signed in as') }}
        <strong data-testid="matrix-chat-user-id">{{ session.userId }}</strong>
      </p>
    </header>

    <div
      v-if="problem"
      class="matrix-chat-space-state"
      data-testid="matrix-chat-not-configured"
      role="status"
    >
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

    <div
      v-else-if="!session"
      class="matrix-chat-space-state"
      data-testid="matrix-chat-signed-out"
    >
      <chat-notice icon="login-box" :title="$gettext('Sign in to the chat')">
        <p>
          {{
            $gettext(
              'Signing in to the chat opens a small window and uses the OpenCloud account. No password is needed.',
            )
          }}
        </p>
        <p
          v-if="failureText"
          class="matrix-chat-space-failure"
          data-testid="matrix-chat-failure"
          role="alert"
        >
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
      class="matrix-chat-space-content"
      data-testid="matrix-chat-connection"
      :data-state="chat.connection"
    >
      <div
        v-if="panelStatus === 'unreachable'"
        class="matrix-chat-space-state"
        data-testid="matrix-chat-space-unreachable"
        role="alert"
      >
        <chat-notice icon="wifi-off" :title="$gettext('The Matrix homeserver cannot be reached.')">
          <p>{{ $gettext('The chat keeps trying. You can also try again right now.') }}</p>
          <template #actions>
            <oc-button
              appearance="filled"
              data-testid="matrix-chat-space-retry"
              @click="retry"
            >
              {{ $gettext('Try again') }}
            </oc-button>
          </template>
        </chat-notice>
      </div>

      <div
        v-else-if="panel.status === 'loading'"
        class="matrix-chat-space-loading"
        data-testid="matrix-chat-loading"
        role="status"
      >
        <oc-spinner size="large" :aria-label="$gettext('Loading the chat …')" />
        <p>{{ $gettext('Loading the chat …') }}</p>
      </div>

      <div
        v-else-if="panel.status === 'no-room'"
        class="matrix-chat-space-state"
        data-testid="matrix-chat-space-no-room"
      >
        <chat-notice
          v-if="panel.busy === 'setup'"
          icon="chat-new"
          :title="$gettext('Setting up the chat …')"
          data-testid="matrix-chat-space-setting-up"
        >
          <p>{{ $gettext('The room is created and all space members are invited.') }}</p>
        </chat-notice>
        <chat-notice
          v-else-if="panel.error === 'members'"
          icon="error-warning"
          :title="$gettext('The space members could not be read.')"
          data-testid="matrix-chat-space-members-error"
        >
          <p>{{ $gettext('The chat was not set up. Please try again.') }}</p>
          <template #actions>
            <oc-button appearance="filled" data-testid="matrix-chat-space-retry" @click="retry">
              {{ $gettext('Try again') }}
            </oc-button>
          </template>
        </chat-notice>
        <chat-notice
          v-else-if="panel.error === 'setup'"
          icon="error-warning"
          :title="$gettext('The chat could not be set up.')"
          data-testid="matrix-chat-space-setup-error"
        >
          <p>{{ $gettext('Please try again.') }}</p>
          <template #actions>
            <oc-button appearance="filled" data-testid="matrix-chat-space-retry" @click="setUp">
              {{ $gettext('Try again') }}
            </oc-button>
          </template>
        </chat-notice>
        <chat-notice
          v-else-if="panel.canManage === null"
          icon="group"
          :title="$gettext('Checking the space members …')"
          data-testid="matrix-chat-space-checking-members"
        >
          <oc-spinner :aria-label="$gettext('Checking the space members …')" />
        </chat-notice>
        <chat-notice
          v-else-if="panel.canManage"
          icon="chat-new"
          :title="$gettext('No chat room yet')"
        >
          <p>
            {{
              $gettext(
                'Set up a chat for this space. All members will be invited and managers will become moderators.',
              )
            }}
          </p>
          <template #actions>
            <oc-button
              appearance="filled"
              data-testid="matrix-chat-space-set-up"
              @click="setUp"
            >
              {{ $gettext('Set up chat') }}
            </oc-button>
          </template>
        </chat-notice>
        <chat-notice v-else icon="chat-off" :title="$gettext('No chat room yet')">
          <p>{{ $gettext('A space manager can set up the chat.') }}</p>
        </chat-notice>
      </div>

      <div
        v-else-if="panel.status === 'invited'"
        class="matrix-chat-space-state"
        data-testid="matrix-chat-space-invited"
      >
        <chat-notice
          v-if="panel.error === 'join'"
          icon="error-warning"
          :title="$gettext('The invitation could not be accepted.')"
          data-testid="matrix-chat-space-invite-error"
        >
          <p>{{ $gettext('Please try again.') }}</p>
          <template #actions>
            <oc-button appearance="filled" data-testid="matrix-chat-space-retry" @click="retry">
              {{ $gettext('Try again') }}
            </oc-button>
          </template>
        </chat-notice>
        <chat-notice
          v-else
          icon="mail-send"
          :title="$gettext('Joining the chat …')"
          data-testid="matrix-chat-space-joining"
        >
          <p>{{ $gettext('The invitation is being accepted.') }}</p>
          <oc-spinner :aria-label="$gettext('Joining the chat …')" />
        </chat-notice>
      </div>

      <div
        v-else-if="panel.status === 'no-access'"
        class="matrix-chat-space-state"
        data-testid="matrix-chat-space-no-access"
      >
        <chat-notice icon="lock" :title="$gettext('No access to this chat')">
          <p>
            {{
              $gettext(
                'Another member of the space must open this tab so that you are invited.',
              )
            }}
          </p>
        </chat-notice>
      </div>

      <div
        v-else-if="panel.status === 'member'"
        class="matrix-chat-space-member"
        data-testid="matrix-chat-space-member"
      >
        <p
          v-if="panel.reconcile === 'members-unreadable'"
          class="matrix-chat-space-reconcile-hint"
          data-testid="matrix-chat-space-reconcile-members-error"
          role="status"
        >
          {{
            $gettext(
              'The space members could not be read. The chat is unchanged; you can still use it.',
            )
          }}
        </p>
        <p
          v-else-if="panel.reconcile === 'partial'"
          class="matrix-chat-space-reconcile-hint"
          data-testid="matrix-chat-space-reconcile-partial"
          role="status"
        >
          {{ $gettext('Some chat changes could not be applied. The chat is still available.') }}
        </p>
        <room-conversation
          v-if="timeline"
          :room-name="selectedRoom?.name ?? space?.name ?? ''"
          :timeline="timeline"
          :peer-without-account="timeline.peerWithoutAccount"
          :element-room-url="selectedRoomElementUrl"
          :file-cards="fileCards"
          :pick-file="pickFile ? composerPickFile : undefined"
          :show-back="false"
          :now="now"
          :cancel-response="chatClient?.cancelResponse"
          @load-older="chatClient?.loadOlder()"
          @send="sendMessage"
          @retry="chatClient?.retry($event)"
          @discard="chatClient?.discard($event)"
          @read="chatClient?.markRead()"
        />
        <div v-else class="matrix-chat-space-loading" role="status">
          <oc-spinner size="large" :aria-label="$gettext('Loading the chat …')" />
          <p>{{ $gettext('Loading the chat …') }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.matrix-chat-space-panel {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  color: var(--oc-role-on-surface, inherit);
  background-color: var(--oc-role-surface, transparent);
}

.matrix-chat-space-header {
  flex: none;
  padding: 0.75rem;
  border-bottom: 1px solid var(--oc-role-outline-variant);
}

.matrix-chat-space-title-line {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
}

.matrix-chat-space-title,
.matrix-chat-space-name,
.matrix-chat-space-account {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.matrix-chat-space-title {
  font-size: 1.125rem;
}

.matrix-chat-space-name {
  margin-top: 0.25rem;
  font-weight: 600;
}

.matrix-chat-space-account {
  margin-top: 0.25rem;
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-space-content,
.matrix-chat-space-state,
.matrix-chat-space-member {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.matrix-chat-space-state {
  overflow-y: auto;
}

.matrix-chat-space-state :deep(.matrix-chat-notice) {
  padding: 1rem;
}

.matrix-chat-space-state :deep(.matrix-chat-notice-title) {
  font-size: 1.05rem;
}

.matrix-chat-space-loading {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 1rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-space-loading p {
  margin: 0;
  text-align: center;
}

.matrix-chat-space-failure {
  color: var(--oc-role-error);
}

.matrix-chat-space-reconcile-hint {
  flex: none;
  padding: 0.5rem 0.75rem;
  margin: 0;
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, inherit);
  background-color: var(--oc-role-surface-container, transparent);
  border-bottom: 1px solid var(--oc-role-outline-variant);
}

.matrix-chat-space-member > :deep(.matrix-chat-conversation) {
  flex: 1;
  min-height: 0;
}

.matrix-chat-space-member :deep(.matrix-chat-conversation-header) {
  padding: 0.5rem 0.75rem;
}

.matrix-chat-space-member :deep(.matrix-chat-composer) {
  flex: none;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem 0.75rem;
}

.matrix-chat-space-member :deep(.matrix-chat-composer-row) {
  flex-wrap: wrap;
}

/* Give the input its own visual row without changing the DOM keyboard order. */
.matrix-chat-space-member :deep(.matrix-chat-composer-input) {
  order: -1;
  flex-basis: 100%;
}

.matrix-chat-space-member :deep(.matrix-chat-composer-send) {
  margin-left: auto;
}
</style>
