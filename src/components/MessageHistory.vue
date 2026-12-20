<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch} from 'vue';
import {useGettext} from 'vue3-gettext';
import type {Message, Timeline} from '../matrix/types';
import {dayKey, formatDate, relativeDay} from '../ui/format';
import {isRoomEvent} from '../ui/messageText';
import type {FileCardContext} from './FileCard.vue';
import MessageItem from './MessageItem.vue';

const props = defineProps<{
  /** History of one room. The component is created anew for another room (`key`). */
  timeline: Timeline;
  /** Address of the room in Element Web, if Element Web is configured. */
  elementRoomUrl?: string;
  /** OpenCloud address and resource lookup for file cards, if available. */
  fileCards?: FileCardContext;
  /** The current time, for date labels and streamed answer hints. */
  now: number;
  /** Sends the stop reaction for an agent answer, if the client is available. */
  cancelResponse?: (messageId: string) => Promise<void>;
}>();

const emit = defineEmits<{
  loadOlder: [];
  retry: [messageId: string];
  discard: [messageId: string];
  /** The user sees the latest message. */
  read: [];
}>();

const {$gettext, current} = useGettext();

type Row = {
  message: Message;
  /** Set for the first message of a day: the text of the divider above it. */
  day: string | null;
  showSender: boolean;
};

const rows = computed<Row[]>(() => {
  let previous: Message | null = null;
  let previousDay = '';
  return props.timeline.messages.map((message) => {
    const key = dayKey(message.timestamp);
    const newDay = key !== previousDay;
    const showSender =
      newDay ||
      previous === null ||
      previous.senderId !== message.senderId ||
      isRoomEvent(previous.kind);
    previous = message;
    previousDay = key;
    return {message, day: newDay ? dayText(message.timestamp) : null, showSender};
  });
});

function dayText(timestamp: number): string {
  const relative = relativeDay(timestamp, props.now);
  if (relative === 'today') return $gettext('Today');
  if (relative === 'yesterday') return $gettext('Yesterday');
  return formatDate(timestamp, {locale: current});
}

const scroller = useTemplateRef<HTMLElement>('scroller');
const historyList = useTemplateRef<HTMLOListElement>('historyList');
/** The user is at the end of the history: new messages keep it there. */
let atEnd = true;
/** Messages arrived below while the user reads further up. */
const newBelow = ref(false);
/** For screen readers: who wrote, not what. Only for messages that arrive while the room is open. */
const announcement = ref('');

const isAtEnd = (element: HTMLElement) =>
  element.scrollHeight - element.scrollTop - element.clientHeight < 40;

function reportRead() {
  if (atEnd && document.visibilityState === 'visible') emit('read');
}

function scrollToEnd() {
  const element = scroller.value;
  if (!element) return;
  element.scrollTop = element.scrollHeight;
  atEnd = true;
  newBelow.value = false;
  reportRead();
}

function onScroll() {
  const element = scroller.value;
  if (!element) return;
  atEnd = isAtEnd(element);
  if (atEnd) {
    newBelow.value = false;
    reportRead();
  }
}

const messageElement = (id: string): HTMLElement | null =>
  scroller.value?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`) ?? null;

/** Lower edge of an entry within the history. */
const edge = (element: HTMLElement) => element.offsetTop + element.offsetHeight;

// Before the new state is rendered: remember where the user is. Afterwards the
// history stays at its end if it was there; otherwise the message that was the
// first one stays where it is, whatever was added above it. Its lower edge
// counts: with a message of the same sender above, it loses the line with the name.
watch(
  () => props.timeline,
  (timeline, previous) => {
    const element = scroller.value;
    if (!element) return;
    const wasAtEnd = atEnd;
    const anchorId = previous.messages[0]?.id;
    const anchor = anchorId ? messageElement(anchorId) : null;
    const anchorEnd = anchor ? edge(anchor) : 0;
    const scrollTop = element.scrollTop;

    const latest = timeline.messages.at(-1);
    const previousLatest = previous.messages.at(-1);
    const added =
      latest !== undefined &&
      latest.id !== previousLatest?.id &&
      !previous.messages.some((message) => message.id === latest.id) &&
      // A message that was sent gets its final id: nothing new.
      !(previousLatest?.status === 'sending' && latest.own && latest.status === 'sent') &&
      latest.timestamp >= (previousLatest?.timestamp ?? 0);

    void nextTick(() => {
      if (added && !latest.own) {
        announcement.value = $gettext('New message from %{sender}', {sender: latest.senderName});
      }
      // The button for older messages is gone with the last of them; the keyboard stays here.
      if (previous.hasMore && !timeline.hasMore && document.activeElement === document.body) {
        element.focus();
      }
      // Automatic filling is not manual pagination: even if the user scrolled
      // up, the opening stays at the newest message. The previous flag also
      // covers the final update that clears it.
      if (wasAtEnd || timeline.autoLoading || previous.autoLoading || (added && latest.own)) {
        scrollToEnd();
        return;
      }
      const moved = anchorId ? messageElement(anchorId) : null;
      if (anchor && moved) element.scrollTop = scrollTop + (edge(moved) - anchorEnd);
      if (added) newBelow.value = true;
    });
  },
  {flush: 'pre'},
);

let historyObserver: ResizeObserver | undefined;

onMounted(() => {
  scrollToEnd();
  // Asynchronous content such as file cards can change the list height without
  // replacing the timeline. After that layout change, keep an end position at
  // the end; readers further up are not pulled to the latest message.
  if (historyList.value && typeof ResizeObserver !== 'undefined') {
    historyObserver = new ResizeObserver(() => {
      if (atEnd) scrollToEnd();
    });
    historyObserver.observe(historyList.value);
  }
  document.addEventListener('visibilitychange', reportRead);
});
onBeforeUnmount(() => {
  historyObserver?.disconnect();
  document.removeEventListener('visibilitychange', reportRead);
});
</script>

<template>
  <div class="matrix-chat-history">
    <!-- Focusable, so that the keyboard can scroll the history. -->
    <div
      ref="scroller"
      class="matrix-chat-history-scroller"
      data-testid="matrix-chat-history"
      role="group"
      tabindex="0"
      :aria-label="$gettext('Messages')"
      @scroll.passive="onScroll"
    >
      <div class="matrix-chat-history-start">
        <!-- Stays while it loads, so that the focus is not lost. -->
        <oc-button
          v-if="timeline.hasMore"
          appearance="outline"
          size="small"
          data-testid="matrix-chat-load-older"
          :show-spinner="timeline.loadingMore"
          :aria-busy="timeline.loadingMore"
          @click="$emit('loadOlder')"
        >
          {{ $gettext('Load older messages') }}
        </oc-button>
        <span v-else data-testid="matrix-chat-history-beginning">
          {{ $gettext('This is the beginning of the conversation.') }}
        </span>
      </div>
      <ol ref="historyList" class="matrix-chat-history-list">
        <template v-for="row in rows" :key="row.message.id">
          <li v-if="row.day" class="matrix-chat-history-day" data-testid="matrix-chat-day">
            <span>{{ row.day }}</span>
          </li>
          <message-item
            :message="row.message"
            :show-sender="row.showSender"
            :element-room-url="elementRoomUrl"
            :file-cards="fileCards"
            :now="now"
            :can-react="timeline.canReact"
            :cancel-response="cancelResponse"
            @retry="$emit('retry', $event)"
            @discard="$emit('discard', $event)"
          />
        </template>
      </ol>
    </div>
    <oc-button
      v-if="newBelow"
      class="matrix-chat-history-new"
      appearance="filled"
      size="small"
      data-testid="matrix-chat-new-messages"
      @click="scrollToEnd"
    >
      {{ $gettext('New messages') }}
    </oc-button>
    <oc-hidden-announcer :announcement="announcement" level="polite" />
  </div>
</template>

<style scoped>
.matrix-chat-history {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.matrix-chat-history-scroller {
  flex: 1;
  min-height: 0;
  padding-bottom: 0.75rem;
  overflow-y: auto;
  /* The position is kept by the component itself. */
  overflow-anchor: none;
}

.matrix-chat-history-scroller:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: -2px;
}

.matrix-chat-history-start {
  display: flex;
  justify-content: center;
  min-height: 2rem;
  padding: 0.75rem 1rem 0.25rem;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-history-list {
  padding: 0;
  margin: 0;
  list-style: none;
}

.matrix-chat-history-day {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  padding: 0.75rem 1rem 0.25rem;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-history-day::before,
.matrix-chat-history-day::after {
  flex: 1;
  height: 1px;
  content: '';
  background-color: var(--oc-role-outline-variant, #bfc8cc);
}

.matrix-chat-history-new {
  position: absolute;
  bottom: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
}
</style>
