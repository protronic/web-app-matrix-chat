<script setup lang="ts">
/**
 * What the chat shows instead of rooms or messages: an icon, a headline, a
 * text (default slot) and what the user can do about it (slot `actions`).
 */
defineProps<{
  /** Name of an icon of the design system. */
  icon: string;
  title: string;
}>();
</script>

<template>
  <div class="matrix-chat-notice">
    <oc-icon :name="icon" fill-type="line" size="xxlarge" class="matrix-chat-notice-icon" />
    <p class="matrix-chat-notice-title">{{ title }}</p>
    <div v-if="$slots.default" class="matrix-chat-notice-text"><slot /></div>
    <div v-if="$slots.actions" class="matrix-chat-notice-actions"><slot name="actions" /></div>
  </div>
</template>

<style scoped>
.matrix-chat-notice {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 1.5rem;
  text-align: center;
}

.matrix-chat-notice-icon {
  margin-bottom: 0.75rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-notice-title {
  margin: 0;
  font-size: 1.25rem;
  color: var(--oc-role-on-surface, inherit);
}

.matrix-chat-notice-text {
  max-width: 40rem;
  margin-top: 0.5rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-notice-text :deep(p) {
  margin: 0 0 0.5rem;
}

.matrix-chat-notice-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  justify-content: center;
  margin-top: 1rem;
}
</style>
