<script setup lang="ts">
import {useGettext} from 'vue3-gettext';

const {$gettext} = useGettext();
</script>

<template>
  <main class="matrix-chat" data-testid="matrix-chat">
    <h1 class="matrix-chat-title">{{ $gettext('Chat') }}</h1>
    <p class="matrix-chat-empty">{{ $gettext('There is nothing to show here yet.') }}</p>
  </main>
</template>

<style scoped>
.matrix-chat {
  box-sizing: border-box;
  height: 100%;
  padding: 1.5rem;
  overflow: auto;
  color: var(--oc-role-on-surface, inherit);
  background-color: var(--oc-role-surface, transparent);
}

.matrix-chat-title {
  margin: 0 0 0.5rem;
  font-size: 1.5rem;
  font-weight: 600;
}

.matrix-chat-empty {
  margin: 0;
  color: var(--oc-role-on-surface-variant, inherit);
}
</style>
