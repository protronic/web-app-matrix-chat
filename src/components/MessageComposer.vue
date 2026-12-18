<script setup lang="ts">
import {computed, ref, useTemplateRef} from 'vue';

const emit = defineEmits<{
  /** The text to send; never empty or white space only. */
  send: [text: string];
}>();

const text = ref('');
const input = useTemplateRef<{focus(): void}>('input');
const canSend = computed(() => text.value.trim() !== '');

function send() {
  if (canSend.value) {
    emit('send', text.value);
    text.value = '';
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
      :disabled="!canSend"
    >
      <oc-icon name="send-plane-2" fill-type="line" size="small" />
      {{ $gettext('Send') }}
    </oc-button>
  </form>
</template>

<style scoped>
.matrix-chat-composer {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  padding: 0.5rem 1rem 0.75rem;
  border-top: 1px solid var(--oc-role-outline-variant, #bfc8cc);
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

.matrix-chat-composer-send {
  flex-shrink: 0;
}
</style>
