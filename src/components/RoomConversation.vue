<script setup lang="ts">
import type {PickAttachment} from '../files/attach';
import type {FileReference} from '../files/reference';
import type {Timeline} from '../matrix/types';
import type {FileCardContext} from './FileCard.vue';
import MessageComposer from './MessageComposer.vue';
import MessageHistory from './MessageHistory.vue';

withDefaults(
  defineProps<{
    roomName: string;
    timeline: Timeline;
    /** Show the link back to the room list; the space panel has no room list. */
    showBack?: boolean;
    /** The invited peer has not opened the chat and has no Matrix account yet. */
    peerWithoutAccount: boolean;
    /** Address of the room in Element Web, if Element Web is configured. */
    elementRoomUrl?: string;
    /** OpenCloud address and resource lookup for file cards, if available. */
    fileCards?: FileCardContext;
    /** Opens the host file picker, if the host provides one. */
    pickFile?: PickAttachment;
    now: number;
    /** Sends the stop reaction for an agent answer, if the client is available. */
    cancelResponse?: (messageId: string) => Promise<void>;
  }>(),
  {showBack: true},
);

const emit = defineEmits<{
  loadOlder: [];
  send: [text: string, attachments: FileReference[]];
  retry: [messageId: string];
  discard: [messageId: string];
  read: [];
}>();

function forwardSend(text: string, attachments: FileReference[]) {
  emit('send', text, attachments);
}
</script>

<template>
  <section
    class="matrix-chat-conversation"
    data-testid="matrix-chat-conversation"
    aria-labelledby="matrix-chat-conversation-title"
  >
    <header class="matrix-chat-conversation-header">
      <!-- Narrow windows show either the rooms or the conversation. -->
      <router-link
        v-if="showBack"
        class="matrix-chat-conversation-back"
        data-testid="matrix-chat-back"
        :to="{params: {roomId: null}}"
      >
        <oc-icon name="arrow-left-s" fill-type="line" size="small" />
        {{ $gettext('All rooms') }}
      </router-link>
      <h2
        id="matrix-chat-conversation-title"
        class="matrix-chat-conversation-title"
        data-testid="matrix-chat-room-title"
      >
        {{ roomName }}
      </h2>
      <oc-button
        v-if="elementRoomUrl"
        type="a"
        appearance="outline"
        size="small"
        :href="elementRoomUrl"
        target="_blank"
        rel="noopener noreferrer"
        data-testid="matrix-chat-room-in-element"
      >
        <oc-icon name="external-link" fill-type="line" size="small" />
        {{ $gettext('Open in Element') }}
      </oc-button>
    </header>
    <p
      v-if="peerWithoutAccount"
      class="matrix-chat-peer-without-account"
      data-testid="matrix-chat-peer-without-account"
      role="status"
    >
      {{
        $gettext(
          '%{name} has not opened the chat yet. Messages will appear there as soon as the chat is opened for the first time.',
          {name: roomName},
        )
      }}
    </p>
    <!-- A new history and a new field for every room: nothing carries over. -->
    <message-history
      :key="timeline.roomId"
      :timeline="timeline"
      :element-room-url="elementRoomUrl"
      :file-cards="fileCards"
      :now="now"
      :cancel-response="cancelResponse"
      @load-older="$emit('loadOlder')"
      @retry="$emit('retry', $event)"
      @discard="$emit('discard', $event)"
      @read="$emit('read')"
    />
    <message-composer
      :key="timeline.roomId"
      :pick-file="pickFile"
      @send="forwardSend"
    />
  </section>
</template>

<style scoped>
.matrix-chat-conversation {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.matrix-chat-conversation-header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  align-items: center;
  padding: 0.5rem 1rem;
  border-bottom: 1px solid var(--oc-role-outline-variant, #bfc8cc);
}

.matrix-chat-conversation-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: 1.125rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.matrix-chat-conversation-back {
  display: none;
  gap: 0.25rem;
  align-items: center;
  color: inherit;
}

.matrix-chat-conversation-back:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: 2px;
}

.matrix-chat-peer-without-account {
  padding: 0.625rem 1rem;
  margin: 0;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
  background-color: var(--oc-role-surface-container, transparent);
  border-bottom: 1px solid var(--oc-role-outline-variant, #bfc8cc);
}

@media (max-width: 48rem) {
  .matrix-chat-conversation-back {
    display: inline-flex;
  }
}
</style>
