<script setup lang="ts">
import {computed} from 'vue';
import {useGettext} from 'vue3-gettext';
import type {ChatConfigResult} from '../config';

const props = defineProps<{
  /** Checked configuration of the app. */
  config: ChatConfigResult;
}>();

/** What is wrong with the address of the homeserver, if the chat can't be used. */
const problem = computed(() => (props.config.ok === false ? props.config.homeserverUrlProblem : null));

const {$gettext} = useGettext();
</script>

<template>
  <main class="matrix-chat" data-testid="matrix-chat">
    <h1 class="matrix-chat-title">{{ $gettext('Chat') }}</h1>
    <div
      v-if="problem"
      class="matrix-chat-not-configured"
      data-testid="matrix-chat-not-configured"
      role="status"
    >
      <p>{{ $gettext('The chat is not set up yet.') }}</p>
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
    </div>
    <p v-else class="matrix-chat-empty">{{ $gettext('There is nothing to show here yet.') }}</p>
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

.matrix-chat-not-configured p {
  max-width: 40rem;
  margin: 0 0 0.5rem;
}

.matrix-chat-empty {
  margin: 0;
  color: var(--oc-role-on-surface-variant, inherit);
}
</style>
