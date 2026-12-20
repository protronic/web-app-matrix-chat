<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import {useGettext} from 'vue3-gettext';
import {messageCards} from '../files/cards';
import type {Message} from '../matrix/types';
import {formatDate, formatTime, isoTime} from '../ui/format';
import {splitLinks} from '../ui/links';
import {parseMarkdown} from '../ui/markdown';
import {hintText, isRoomEvent, isShownInElement, isTextKind} from '../ui/messageText';
import {isResponding, streamHint} from '../ui/streamStatus';
import FileCard, {type FileCardContext} from './FileCard.vue';
import MarkdownContent from './MarkdownContent.vue';

const props = defineProps<{
  message: Message;
  /** The entry before is of somebody else: name and picture are shown. */
  showSender: boolean;
  /** Address of the room in Element Web, if Element Web is configured. */
  elementRoomUrl?: string;
  /** OpenCloud address and resource lookup; without them no cards are shown. */
  fileCards?: FileCardContext;
  /** Current time, shared with the date labels and renewed once a minute. */
  now: number;
  /** Whether the signed-in user may send a reaction in this room. */
  canReact?: boolean;
  /** Sends the stop reaction; without it no cancel button is shown. */
  cancelResponse?: (messageId: string) => Promise<void>;
}>();

defineEmits<{
  /** Send a message that failed again, or drop it. */
  retry: [messageId: string];
  discard: [messageId: string];
}>();

const {$gettext, current} = useGettext();

const roomEvent = computed(() => isRoomEvent(props.message.kind));
/**
 * Parse the unchanged body once for both cards and rendering. A file reference
 * is the exception: its display text is cleaned by messageCards first.
 */
const parsedSource = computed(() => {
  if (
    props.message.kind !== 'text' ||
    props.message.formatted !== true ||
    props.message.file
  ) {
    return undefined;
  }
  return parseMarkdown(props.message.text ?? '');
});
/** Text messages can carry a file reference or links to OpenCloud resources. */
const cardContent = computed(() =>
  props.message.kind === 'text'
    ? messageCards(props.message, props.fileCards?.baseUrl, parsedSource.value)
    : null,
);
const cards = computed(() => cardContent.value?.cards ?? []);
/**
 * Only a declared Matrix HTML format opts in to Markdown. Null also means that
 * the safety limits rejected the source, in which case the old text path stays.
 */
const markdownBlocks = computed(() => {
  if (props.message.kind !== 'text' || props.message.formatted !== true) return null;
  const displayedText = cardContent.value?.text ?? '';
  // Usually this is the unchanged body and parsedSource can be shared with the
  // card extraction. Keep the displayed-text contract for references and for
  // the defensive empty result of messageCards on malformed runtime input.
  return !props.message.file && displayedText === (props.message.text ?? '')
    ? (parsedSource.value ?? null)
    : parseMarkdown(displayedText);
});
/** The text with its links; null for the kinds that show as a hint. */
const parts = computed(() => {
  if (!isTextKind(props.message.kind)) return null;
  // An emote keeps its sender prefix. Without a context messageCards returns the
  // unchanged body and no cards, so file messages keep their old representation.
  if (props.message.kind === 'emote') {
    return splitLinks(hintText(props.message, $gettext));
  }
  // A successfully parsed tree replaces the complete plain-text representation,
  // including an empty tree. A rejected tree deliberately falls back to it.
  if (markdownBlocks.value !== null) return [];
  return splitLinks(cardContent.value?.text ?? '');
});
const hint = computed(() => hintText(props.message, $gettext));
const time = computed(() => formatTime(props.message.timestamp, {locale: current}));
const fullTime = computed(
  () => `${formatDate(props.message.timestamp, {locale: current})}, ${time.value}`,
);
const stream = computed(() => streamHint(props.message.stream, props.now));
const streamText = computed(() => {
  switch (stream.value) {
    case 'responding':
      return $gettext('is responding …');
    case 'awaiting-approval':
      return $gettext('is waiting for approval');
    case 'cancelled':
      return $gettext('cancelled');
    case 'error':
      return $gettext('Error');
    case null:
      return '';
  }
});

const cancelPending = ref(false);
const cancelSucceeded = ref(false);
const cancelFailed = ref(false);
const canCancel = computed(
  () =>
    props.cancelResponse !== undefined &&
    props.canReact === true &&
    isResponding(props.message.stream, props.now) &&
    // A local echo is not a target yet; a sent own event is not a local echo.
    (!props.message.own || props.message.status === 'sent'),
);

watch(
  () => props.message.id,
  () => {
    cancelPending.value = false;
    cancelSucceeded.value = false;
    cancelFailed.value = false;
  },
);

async function cancel() {
  const callback = props.cancelResponse;
  const messageId = props.message.id;
  if (!callback || !canCancel.value || cancelPending.value || cancelSucceeded.value) return;
  cancelPending.value = true;
  cancelFailed.value = false;
  try {
    await callback(messageId);
    if (props.message.id !== messageId) return;
    cancelSucceeded.value = true;
  } catch {
    if (props.message.id !== messageId) return;
    // The client deliberately gives no server details here. The alert is short
    // and the same button can be used for another attempt.
    cancelFailed.value = true;
  } finally {
    if (props.message.id === messageId) cancelPending.value = false;
  }
}
</script>

<template>
  <li
    class="matrix-chat-message"
    :class="{
      'matrix-chat-message-own': message.own,
      'matrix-chat-message-event': roomEvent,
      'matrix-chat-message-first': showSender,
    }"
    data-testid="matrix-chat-message"
    :data-message-id="message.id"
    :data-kind="message.kind"
    :data-status="message.status"
  >
    <p v-if="roomEvent" class="matrix-chat-message-event-line">
      {{ hint }}
      <time :datetime="isoTime(message.timestamp)" :title="fullTime">{{ time }}</time>
    </p>
    <template v-else>
      <!-- Initials only: pictures of the homeserver are not loaded. -->
      <oc-avatar
        v-if="!message.own && showSender"
        class="matrix-chat-message-avatar"
        :user-name="message.senderName.replace(/^@/, '')"
        :width="32"
      />
      <div class="matrix-chat-message-body">
        <p v-if="showSender" class="matrix-chat-message-sender">
          {{ message.own ? $gettext('You') : message.senderName }}
        </p>
        <template v-if="parts !== null">
          <!-- Markdown is a Vue element tree; rejected or unmarked source stays text. -->
          <markdown-content
            v-if="markdownBlocks !== null && markdownBlocks.length > 0"
            :blocks="markdownBlocks"
          />
          <p
            v-else-if="markdownBlocks === null && parts.length > 0"
            class="matrix-chat-message-text"
            data-testid="matrix-chat-message-text"
          ><template v-for="(part, index) in parts" :key="index"><a v-if="part.type === 'link'" :href="part.href" target="_blank" rel="noopener noreferrer">{{ part.text }}</a><template v-else>{{ part.text }}</template></template></p>
          <div
            v-if="fileCards && cards.length > 0"
            class="matrix-chat-message-cards"
          >
            <file-card
              v-for="card in cards"
              :key="card.id"
              :card="card"
              :base-url="fileCards.baseUrl"
              :lookup="fileCards.lookup"
            />
          </div>
        </template>
        <p v-else class="matrix-chat-message-hint" data-testid="matrix-chat-message-hint">
          <span>{{ hint }}</span>
          <a
            v-if="elementRoomUrl && isShownInElement(message.kind)"
            :href="elementRoomUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ $gettext('Open in Element') }}
          </a>
        </p>
        <p class="matrix-chat-message-meta">
          <time :datetime="isoTime(message.timestamp)" :title="fullTime">{{ time }}</time>
          <span
            v-if="message.model"
            class="matrix-chat-message-model"
            data-testid="matrix-chat-message-model"
            :title="message.model"
          >{{ message.model }}</span>
          <span v-if="message.edited">{{ $gettext('edited') }}</span>
          <span
            v-if="stream !== null"
            class="matrix-chat-message-stream"
            :class="{'matrix-chat-message-stream-error': stream === 'error'}"
            data-testid="matrix-chat-message-stream"
            :data-stream="stream"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >{{ streamText }}</span>
          <span v-if="message.status === 'sending'" data-testid="matrix-chat-message-sending">
            {{ $gettext('Sending …') }}
          </span>
          <oc-button
            v-if="canCancel"
            class="matrix-chat-message-action"
            appearance="raw"
            size="small"
            data-testid="matrix-chat-message-cancel"
            :disabled="cancelPending || cancelSucceeded"
            :aria-busy="cancelPending"
            @click="cancel"
          >
            {{ cancelPending ? $gettext('Cancelling …') : $gettext('Cancel response') }}
          </oc-button>
          <span
            v-if="cancelFailed"
            class="matrix-chat-message-cancel-failed"
            role="alert"
          >{{ $gettext('Cancelling failed') }}</span>
          <template v-if="message.status === 'failed'">
            <span class="matrix-chat-message-failed" role="alert">
              {{ $gettext('Not sent') }}
            </span>
            <oc-button
              class="matrix-chat-message-action"
              appearance="raw"
              size="small"
              @click="$emit('retry', message.id)"
            >
              {{ $gettext('Send again') }}
            </oc-button>
            <oc-button
              class="matrix-chat-message-action"
              appearance="raw"
              size="small"
              @click="$emit('discard', message.id)"
            >
              {{ $gettext('Discard') }}
            </oc-button>
          </template>
        </p>
      </div>
    </template>
  </li>
</template>

<style scoped>
.matrix-chat-message {
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
  padding: 0.125rem 1rem 0.125rem 3.5rem;
}

.matrix-chat-message-first {
  margin-top: 0.5rem;
}

.matrix-chat-message-first:not(.matrix-chat-message-own, .matrix-chat-message-event) {
  padding-left: 1rem;
}

.matrix-chat-message-own {
  justify-content: flex-end;
  padding-left: 3.5rem;
}

.matrix-chat-message-avatar {
  margin-top: 0.25rem;
}

.matrix-chat-message-body {
  min-width: 0;
  max-width: min(42rem, 85%);
  padding: 0.375rem 0.75rem;
  background-color: var(--oc-role-surface-container, #f6f8fa);
  border-radius: 0.75rem;
}

.matrix-chat-message-own .matrix-chat-message-body {
  color: var(--oc-role-on-secondary-container, inherit);
  background-color: var(--oc-role-secondary-container, #cfe6f1);
}

.matrix-chat-message-body p {
  margin: 0;
}

.matrix-chat-message-sender {
  font-size: 0.875rem;
  font-weight: 600;
}

.matrix-chat-message-text {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.matrix-chat-message-cards {
  display: grid;
  gap: 0.375rem;
  min-width: 0;
}

.matrix-chat-message-text + .matrix-chat-message-cards,
.matrix-chat-markdown + .matrix-chat-message-cards {
  margin-top: 0.375rem;
}

.matrix-chat-message-text a,
.matrix-chat-message-hint a {
  color: inherit;
  text-decoration: underline;
}

.matrix-chat-message-hint {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.75rem;
  overflow-wrap: anywhere;
}

.matrix-chat-message-hint span {
  font-style: italic;
}

.matrix-chat-message-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.125rem 0.5rem;
  align-items: center;
  font-size: 0.75rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-message-own .matrix-chat-message-meta {
  justify-content: flex-end;
  color: inherit;
}

.matrix-chat-message-model {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.matrix-chat-message-stream {
  min-width: 0;
  overflow-wrap: anywhere;
}

.matrix-chat-message-stream-error,
.matrix-chat-message-cancel-failed {
  color: var(--oc-role-error, #ba1a1a);
}

.matrix-chat-message-failed {
  font-weight: 600;
  color: var(--oc-role-error, #ba1a1a);
}

.matrix-chat-message-action {
  text-decoration: underline;
}

.matrix-chat-message-event {
  justify-content: center;
  padding-left: 1rem;
}

.matrix-chat-message-event-line {
  margin: 0.25rem 0;
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
  text-align: center;
  overflow-wrap: anywhere;
}

.matrix-chat-message-event-line time {
  margin-left: 0.25rem;
  font-size: 0.75rem;
}

.matrix-chat-message a:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: 2px;
}
</style>
