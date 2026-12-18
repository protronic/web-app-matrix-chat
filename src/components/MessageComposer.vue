<script setup lang="ts">
import {computed, ref, useTemplateRef} from 'vue';
import {
  addAttachment,
  removeAttachment,
  type PickAttachment,
} from '../files/attach';
import type {FileReference} from '../files/reference';

const props = defineProps<{
  /** Opens the host file picker and returns an already checked reference. */
  pickFile?: PickAttachment;
}>();

const emit = defineEmits<{
  /** The text and the checked references; either one can be empty, but not both. */
  send: [text: string, attachments: FileReference[]];
}>();

const text = ref('');
const attachments = ref<FileReference[]>([]);
const picking = ref(false);
const input = useTemplateRef<{focus(): void}>('input');
const canSend = computed(() => text.value.trim() !== '' || attachments.value.length > 0);

async function chooseFile() {
  if (!props.pickFile || picking.value) return;
  picking.value = true;
  try {
    const reference = await props.pickFile();
    attachments.value = addAttachment(attachments.value, reference);
  } catch {
    // A host picker failure leaves the draft and the current attachments unchanged.
  } finally {
    picking.value = false;
  }
}

function remove(resourceId: string) {
  attachments.value = removeAttachment(attachments.value, resourceId);
}

function send() {
  if (canSend.value) {
    emit('send', text.value, [...attachments.value]);
    text.value = '';
    attachments.value = [];
  }
  // Also after a click on the button: writing goes on in the field.
  input.value?.focus();
}

/** Enter sends, Shift+Enter starts a new line. */
function onKeydown(event: KeyboardEvent) {
  // `defaultPrevented`: the listener reaches the field and the element around it.
  if (event.key !== 'Enter' || event.defaultPrevented) return;
  // Enter that confirms a composed character (IME) belongs to the input method.
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
  event.preventDefault();
  send();
}
</script>

<template>
  <form class="matrix-chat-composer" data-testid="matrix-chat-composer" @submit.prevent="send">
    <ul
      v-if="attachments.length > 0"
      class="matrix-chat-composer-attachments"
      data-testid="matrix-chat-composer-attachments"
    >
      <li
        v-for="attachment in attachments"
        :key="attachment.id"
        class="matrix-chat-composer-attachment"
        data-testid="matrix-chat-composer-attachment"
        :data-resource-id="attachment.id"
      >
        <span class="matrix-chat-composer-attachment-name">{{ attachment.name }}</span>
        <oc-button
          appearance="raw"
          size="small"
          submit="button"
          data-testid="matrix-chat-composer-attachment-remove"
          :aria-label="$gettext('Remove attachment %{name}', {name: attachment.name})"
          @click="remove(attachment.id)"
        >
          <oc-icon name="close" fill-type="line" size="small" />
        </oc-button>
      </li>
    </ul>
    <div class="matrix-chat-composer-row">
      <oc-button
        v-if="pickFile"
        class="matrix-chat-composer-attach"
        appearance="outline"
        size="small"
        submit="button"
        data-testid="matrix-chat-composer-attach"
        :aria-label="$gettext('Attach file from OpenCloud')"
        :aria-busy="picking"
        :disabled="picking"
        @click="chooseFile"
      >
        <oc-icon name="attachment" fill-type="line" size="small" />
      </oc-button>
      <oc-textarea
        ref="input"
        v-model="text"
        class="matrix-chat-composer-input"
        rows="2"
        :label="$gettext('Message')"
        :description-message="$gettext('Enter sends the message, Shift+Enter starts a new line.')"
        @keydown="onKeydown"
      />
      <oc-button
        class="matrix-chat-composer-send"
        submit="submit"
        appearance="filled"
        color-role="secondary"
        data-testid="matrix-chat-composer-send"
        :disabled="!canSend"
      >
        <oc-icon name="send-plane-2" fill-type="line" size="small" />
        {{ $gettext('Send') }}
      </oc-button>
    </div>
  </form>
</template>

<style scoped>
.matrix-chat-composer {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.5rem 1rem 0.75rem;
  border-top: 1px solid var(--oc-role-outline-variant);
}

.matrix-chat-composer-row {
  display: flex;
  gap: 0.75rem;
  align-items: center;
}

.matrix-chat-composer-input {
  flex: 1;
  min-width: 0;
}

.matrix-chat-composer-input :deep(textarea) {
  box-sizing: border-box;
  display: block;
  width: 100%;
  max-height: 12rem;
  resize: vertical;
}

.matrix-chat-composer-attach,
.matrix-chat-composer-send {
  flex-shrink: 0;
}

.matrix-chat-composer-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  padding: 0;
  margin: 0;
  list-style: none;
}

.matrix-chat-composer-attachment {
  display: flex;
  gap: 0.25rem;
  align-items: center;
  max-width: 100%;
  padding-left: 0.5rem;
  color: var(--oc-role-on-surface-variant);
  background-color: var(--oc-role-surface-container);
  border-radius: 0.25rem;
}

.matrix-chat-composer-attachment-name {
  overflow: hidden;
  font-size: 0.875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
