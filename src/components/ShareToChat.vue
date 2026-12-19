<script lang="ts">
/** Result passed to the host after every reference has been accepted. */
export type ShareResult = {roomId: string; roomName: string; count: number};
</script>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue';
import {useGettext} from 'vue3-gettext';
import {chatRouteName} from '../app';
import type {ChatSession} from '../auth/session';
import {useChatSession} from '../composables/useChatSession';
import {useLiveUnread} from '../composables/useLiveUnread';
import {useStore} from '../composables/useStore';
import type {ChatConfigResult} from '../config';
import type {FileReference} from '../files/reference';
import {
  createShare,
  emptyShareState,
  type Share,
  type ShareSpace,
} from '../files/share';
import {type ChatClient, startChatClient} from '../matrix/client';
import {emptyChatState} from '../matrix/types';
import type {UnreadLink} from '../notify/headerUnread';
import type {BrowserNotifierLink} from '../notify/notifier';
import ChatNotice from './ChatNotice.vue';

const props = withDefaults(
  defineProps<{
    references: FileReference[];
    space: ShareSpace | null;
    /** Context supplied by the OpenCloud modal wrapper; omitted in the harness. */
    modal?: {id: string; title: string};
    config: ChatConfigResult;
    userId?: string;
    redirectUri?: string;
    /** Base address of OpenCloud Web. */
    openCloudUrl: string;
    /** Closes the dialog; with a result after everything was sent. */
    close: (result?: ShareResult) => void;
    /** Tab-wide unread source, supplied by the host when notifications are enabled. */
    unread?: UnreadLink;
    /** Browser notifications, supplied only when the app configuration enables them. */
    notifier?: BrowserNotifierLink;
  }>(),
  {modal: () => ({id: '', title: ''})},
);

const {$gettext} = useGettext();
const {
  problem,
  deps,
  tokenSource,
  session,
  signingIn,
  failureText: signInFailureText,
  onSignIn,
  handleSignedOut,
} = useChatSession({
  config: () => props.config,
  userId: () => props.userId,
  redirectUri: () => props.redirectUri,
  onSessionChange: () => props.unread?.sessionChanged(),
});
const liveUnread = useLiveUnread(() => props.unread);

const chatClient = shallowRef<ChatClient | null>(null);
const share = shallowRef<Share | null>(null);
const chat = useStore(() => chatClient.value?.state, emptyChatState);
const shareState = useStore(() => share.value?.state, {
  ...emptyShareState,
  total: props.references.length,
});
const closed = ref(false);
const text = ref('');
const filterQuery = ref('');
const roomList = useTemplateRef<HTMLElement>('roomList');
const titleId = `matrix-chat-share-title-${useId()}`;
const radioGroupName = `matrix-chat-share-target-${useId()}`;
const roomFilterThreshold = 7;
let pendingTarget: {roomId: string; roomName: string} | null = null;

const dialogStatus = computed(() => {
  if (problem.value) return 'not-configured';
  if (!session.value) return 'signed-out';
  return shareState.value.status;
});
const isSending = computed(() => shareState.value.status === 'sending');
const showForm = computed(
  () =>
    shareState.value.status === 'choosing' ||
    shareState.value.status === 'sending' ||
    shareState.value.status === 'failed',
);
const summary = computed(() =>
  props.references.length === 1
    ? props.references[0].name
    : $gettext('%{count} items', {count: String(props.references.length)}),
);
const showFilter = computed(() => chat.value.rooms.length > roomFilterThreshold);
const visibleRooms = computed(() => {
  const query = showFilter.value ? filterQuery.value.trim().toLowerCase() : '';
  if (!query) return chat.value.rooms;
  return chat.value.rooms.filter((room) => room.name.toLowerCase().includes(query));
});
const canShare = computed(
  () =>
    shareState.value.status === 'choosing' &&
    shareState.value.targetRoomId !== null &&
    props.references.length > 0,
);
const canRetry = computed(
  () =>
    shareState.value.status === 'failed' &&
    shareState.value.targetRoomId !== null &&
    shareState.value.sentCount < shareState.value.total,
);
const shareFailureText = computed(() => {
  const current = shareState.value;
  if (current.total === 1) return $gettext('The file could not be shared.');
  return $gettext('%{sent} of %{total} were shared.', {
    sent: String(current.sentCount),
    total: String(current.total),
  });
});

function stopChat() {
  share.value?.stop();
  share.value = null;
  liveUnread.stop(chatClient.value);
  chatClient.value = null;
  pendingTarget = null;
}

/** Starts a client and a share operation owned by this dialog instance. */
function startChat(current: ChatSession) {
  if (closed.value) return;
  stopChat();
  text.value = '';
  filterQuery.value = '';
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
  share.value = createShare({
    client,
    references: props.references.map((reference) => ({...reference})),
    space: props.space ? {...props.space} : null,
    ownUserId: current.userId,
  });
}

// A renewed token keeps the same account and device. A different session or
// sharing input gets a completely new client and share operation.
watch(
  [
    () => (session.value ? `${session.value.userId}|${session.value.deviceId}` : null),
    () => props.userId,
    () => props.openCloudUrl,
    () => JSON.stringify(props.references),
    () => props.space?.id,
    () => props.space?.name,
    () => props.space?.driveType,
  ],
  () => {
    if (session.value) startChat(session.value);
    else stopChat();
  },
  {immediate: true},
);

function targetResult(): {roomId: string; roomName: string} | null {
  const current = shareState.value;
  const roomId = current.targetRoomId;
  if (roomId === null) return null;
  const room = chat.value.rooms.find((candidate) => candidate.id === roomId);
  const spaceName = roomId === current.spaceRoomId ? props.space?.name : undefined;
  return {
    roomId,
    roomName: room?.name || spaceName || $gettext('Unnamed room'),
  };
}

function closeDialog(result?: ShareResult) {
  if (closed.value) return;
  closed.value = true;
  stopChat();
  props.close(result);
}

function selectTarget(roomId: string) {
  if (isSending.value || closed.value) return;
  share.value?.selectTarget(roomId);
}

function send() {
  const current = share.value;
  if (!current || !canShare.value || closed.value) return;
  const target = targetResult();
  if (!target) return;
  pendingTarget = target;
  void current.send(text.value);
}

function retry() {
  const current = share.value;
  if (!current || !canRetry.value || closed.value) return;
  pendingTarget = targetResult();
  void current.retry();
}

watch(
  () => shareState.value.status,
  (status) => {
    if (status !== 'sent' || closed.value) return;
    const target = pendingTarget ?? targetResult();
    if (!target) return;
    closeDialog({
      ...target,
      count: shareState.value.sentCount,
    });
  },
  {flush: 'sync'},
);

// Keep a preselected space room visible without changing the room order.
watch(
  () => [shareState.value.spaceRoomId, shareState.value.status, filterQuery.value] as const,
  async ([roomId, status]) => {
    if (!roomId || (status !== 'choosing' && status !== 'failed')) return;
    await nextTick();
    const target = [...(roomList.value?.querySelectorAll<HTMLElement>('[data-room-id]') ?? [])].find(
      (element) => element.dataset.roomId === roomId,
    );
    target?.scrollIntoView({block: 'nearest'});
  },
  {flush: 'post'},
);

onBeforeUnmount(() => {
  closed.value = true;
  stopChat();
});
</script>

<template>
  <section
    class="matrix-chat-share"
    data-testid="matrix-chat-share"
    :data-state="dialogStatus"
    :data-target-room-id="shareState.targetRoomId ?? undefined"
    :aria-labelledby="titleId"
    :aria-busy="isSending || dialogStatus === 'loading' ? 'true' : undefined"
  >
    <header class="matrix-chat-share-header">
      <h2 :id="titleId" class="matrix-chat-share-title">{{ $gettext('Share in chat') }}</h2>
      <p class="matrix-chat-share-summary" data-testid="matrix-chat-share-references">
        {{ summary }}
      </p>
    </header>

    <div
      v-if="problem"
      class="matrix-chat-share-state"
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
      class="matrix-chat-share-state"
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
          v-if="signInFailureText"
          class="matrix-chat-share-error"
          data-testid="matrix-chat-failure"
          role="alert"
        >
          {{ signInFailureText }}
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
      class="matrix-chat-share-content"
      data-testid="matrix-chat-connection"
      :data-state="chat.connection"
    >
      <div
        v-if="shareState.status === 'loading'"
        class="matrix-chat-share-loading"
        data-testid="matrix-chat-loading"
        role="status"
      >
        <oc-spinner size="large" :aria-label="$gettext('Loading the chat …')" />
        <p>{{ $gettext('Loading the chat …') }}</p>
      </div>

      <div
        v-else-if="shareState.status === 'unreachable'"
        class="matrix-chat-share-state"
        data-testid="matrix-chat-share-unreachable"
        role="alert"
      >
        <chat-notice icon="wifi-off" :title="$gettext('The Matrix homeserver cannot be reached.')">
          <p>{{ $gettext('The Matrix homeserver cannot be reached. The chat keeps trying.') }}</p>
          <template #actions>
            <oc-button
              appearance="outline"
              data-testid="matrix-chat-share-cancel"
              @click="closeDialog()"
            >
              {{ $gettext('Cancel') }}
            </oc-button>
          </template>
        </chat-notice>
      </div>

      <div
        v-else-if="shareState.status === 'no-rooms'"
        class="matrix-chat-share-state"
        data-testid="matrix-chat-share-no-rooms"
      >
        <chat-notice icon="chat-new" :title="$gettext('No rooms yet')">
          <p>
            {{
              $gettext('You are not in a room yet. Open the chat to join or start a conversation.')
            }}
          </p>
          <template #actions>
            <router-link
              class="matrix-chat-share-chat-link"
              data-testid="matrix-chat-share-open-chat"
              :to="{name: chatRouteName}"
              @click="closeDialog()"
            >
              {{ $gettext('Open chat') }}
            </router-link>
            <oc-button
              appearance="outline"
              data-testid="matrix-chat-share-cancel"
              @click="closeDialog()"
            >
              {{ $gettext('Cancel') }}
            </oc-button>
          </template>
        </chat-notice>
      </div>

      <form
        v-else-if="showForm"
        class="matrix-chat-share-form"
        data-testid="matrix-chat-share-form"
        @submit.prevent="send"
      >
        <p
          v-if="shareState.status === 'failed'"
          class="matrix-chat-share-error"
          data-testid="matrix-chat-share-failed"
          role="alert"
        >
          {{ shareFailureText }}
        </p>

        <fieldset class="matrix-chat-share-fields" :disabled="isSending">
          <oc-text-input
            v-if="showFilter"
            v-model="filterQuery"
            class="matrix-chat-share-filter"
            data-testid="matrix-chat-share-filter"
            :label="$gettext('Filter')"
            :disabled="isSending"
          />

          <div
            ref="roomList"
            class="matrix-chat-share-targets"
            data-testid="matrix-chat-share-targets"
            role="radiogroup"
            :aria-label="$gettext('Choose a room')"
            :aria-disabled="isSending ? 'true' : undefined"
          >
            <label
              v-for="room in visibleRooms"
              :key="room.id"
              class="matrix-chat-share-target"
              :class="{
                'matrix-chat-share-target-selected': shareState.targetRoomId === room.id,
              }"
            >
              <input
                type="radio"
                :name="radioGroupName"
                :value="room.id"
                :checked="shareState.targetRoomId === room.id"
                :disabled="isSending"
                :aria-checked="shareState.targetRoomId === room.id ? 'true' : 'false'"
                :data-selected="shareState.targetRoomId === room.id ? 'true' : 'false'"
                data-testid="matrix-chat-share-target"
                :data-room-id="room.id"
                @change="selectTarget(room.id)"
              />
              <span class="matrix-chat-share-target-name">{{ room.name }}</span>
              <span
                v-if="shareState.spaceRoomId === room.id"
                class="matrix-chat-share-space-room"
                data-testid="matrix-chat-share-space-room"
              >
                {{ $gettext('Room of this space') }}
              </span>
            </label>
          </div>
          <p
            v-if="visibleRooms.length === 0"
            class="matrix-chat-share-empty-filter"
            data-testid="matrix-chat-share-empty-filter"
            role="status"
          >
            {{ $gettext('No rooms match the filter.') }}
          </p>

          <oc-textarea
            v-model="text"
            class="matrix-chat-share-message"
            data-testid="matrix-chat-share-message"
            rows="3"
            :label="$gettext('Message (optional)')"
          />
        </fieldset>

        <span v-if="isSending" class="matrix-chat-share-sr-only" role="status">
          {{ $gettext('Sending …') }}
        </span>
        <div class="matrix-chat-share-actions">
          <oc-button
            appearance="outline"
            data-testid="matrix-chat-share-cancel"
            :disabled="isSending"
            @click="closeDialog()"
          >
            {{ $gettext('Cancel') }}
          </oc-button>
          <oc-button
            v-if="shareState.status === 'failed'"
            appearance="filled"
            data-testid="matrix-chat-share-retry"
            :disabled="!canRetry"
            @click="retry"
          >
            {{ $gettext('Send again') }}
          </oc-button>
          <oc-button
            v-else
            appearance="filled"
            submit="submit"
            data-testid="matrix-chat-share-send"
            :disabled="!canShare"
            :show-spinner="isSending"
          >
            {{ isSending ? $gettext('Sending …') : $gettext('Share') }}
          </oc-button>
        </div>
      </form>

      <div
        v-else-if="shareState.status === 'sent'"
        data-testid="matrix-chat-share-sent"
        role="status"
      ></div>
    </div>
  </section>
</template>

<style scoped>
.matrix-chat-share {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(100%, 36rem);
  max-height: 100%;
  margin: 0 auto;
  overflow-y: auto;
  color: var(--oc-role-on-surface, inherit);
  background-color: var(--oc-role-surface, transparent);
}

.matrix-chat-share-header {
  flex: none;
  padding: 1rem;
  border-bottom: 1px solid var(--oc-role-outline-variant, currentColor);
}

.matrix-chat-share-title,
.matrix-chat-share-summary {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.matrix-chat-share-title {
  font-size: 1.25rem;
}

.matrix-chat-share-summary {
  margin-top: 0.25rem;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-share-content,
.matrix-chat-share-state {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.matrix-chat-share-content {
  padding: 1rem;
}

.matrix-chat-share-state {
  padding: 0.5rem;
}

.matrix-chat-share-loading {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.75rem;
  align-items: center;
  justify-content: center;
  min-height: 8rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-share-loading p {
  margin: 0;
}

.matrix-chat-share-form,
.matrix-chat-share-fields {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
}

.matrix-chat-share-fields {
  padding: 0;
  margin: 0;
  border: 0;
}

.matrix-chat-share-filter,
.matrix-chat-share-message {
  width: 100%;
}

.matrix-chat-share-filter :deep(input),
.matrix-chat-share-message :deep(textarea) {
  box-sizing: border-box;
  width: 100%;
}

.matrix-chat-share-message :deep(textarea) {
  display: block;
  max-height: 12rem;
  resize: vertical;
}

.matrix-chat-share-targets {
  display: flex;
  flex-direction: column;
  max-height: 15rem;
  padding: 0.25rem;
  overflow-y: auto;
  border: 1px solid var(--oc-role-outline-variant, currentColor);
  border-radius: 0.5rem;
}

.matrix-chat-share-target {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  padding: 0.625rem;
  overflow-wrap: anywhere;
  cursor: pointer;
  border-radius: 0.375rem;
}

.matrix-chat-share-target:hover {
  background-color: var(--oc-role-surface-container, transparent);
}

.matrix-chat-share-target:has(input:focus-visible) {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: -2px;
}

.matrix-chat-share-target-selected,
.matrix-chat-share-target-selected:hover {
  color: var(--oc-role-on-secondary-container, inherit);
  background-color: var(--oc-role-secondary-container, transparent);
}

.matrix-chat-share-target input {
  flex: none;
  margin: 0;
  accent-color: var(--oc-role-secondary, currentColor);
}

.matrix-chat-share-target-name {
  flex: 1;
  min-width: 8rem;
  font-weight: 600;
}

.matrix-chat-share-space-room {
  flex-basis: 100%;
  padding-left: 1.5rem;
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-share-target-selected .matrix-chat-share-space-room {
  color: inherit;
}

.matrix-chat-share-empty-filter {
  margin: 0;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-share-error {
  margin: 0;
  color: var(--oc-role-error, inherit);
}

.matrix-chat-share-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  justify-content: flex-end;
}

.matrix-chat-share-chat-link {
  align-self: center;
  padding: 0.5rem;
  color: var(--oc-role-on-surface, inherit);
  text-decoration: underline;
}

.matrix-chat-share-chat-link:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: 2px;
}

.matrix-chat-share-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
