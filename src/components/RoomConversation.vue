<script setup lang="ts">
import type {Timeline} from '../matrix/types';
import MessageComposer from './MessageComposer.vue';
import MessageHistory from './MessageHistory.vue';

defineProps<{
  roomName: string;
  timeline: Timeline;
  /** Address of the room in Element Web, if Element Web is configured. */
  elementRoomUrl?: string;
  now: number;
}>();

defineEmits<{
  loadOlder: [];
  send: [text: string];
  retry: [messageId: string];
  discard: [messageId: string];
  read: [];
}>();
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
    <!-- A new history and a new field for every room: nothing carries over. -->
    <message-history
      :key="timeline.roomId"
      :timeline="timeline"
      :element-room-url="elementRoomUrl"
      :now="now"
      @load-older="$emit('loadOlder')"
      @retry="$emit('retry', $event)"
      @discard="$emit('discard', $event)"
      @read="$emit('read')"
    />
    <message-composer :key="timeline.roomId" @send="$emit('send', $event)" />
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

@media (max-width: 48rem) {
  .matrix-chat-conversation-back {
    display: inline-flex;
  }
}
</style>
