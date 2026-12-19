<script setup lang="ts">
import {computed} from 'vue';
import {useGettext} from 'vue3-gettext';
import {formatHeaderCount} from '../ui/headerLabel';

const props = defineProps<{
  total: number;
  singleUnreadRoomId: string | null;
  open: (roomId?: string) => void;
}>();

const {$gettext, $ngettext} = useGettext();

const countLabel = computed(() => formatHeaderCount(props.total));
const label = computed(() => {
  if (props.total <= 0) return $gettext('Chat');
  return $ngettext(
    'Chat, %{count} unread message',
    'Chat, %{count} unread messages',
    props.total,
    {count: props.total},
  );
});

function openChat() {
  props.open(props.singleUnreadRoomId ?? undefined);
}
</script>

<template>
  <oc-button
    v-oc-tooltip="label"
    class="matrix-chat-header-indicator"
    type="button"
    submit="button"
    appearance="raw-inverse"
    color-role="chrome"
    no-hover
    data-testid="header-chat-indicator"
    :aria-label="label"
    @click="openChat"
  >
    <oc-icon
      class="matrix-chat-header-indicator-icon"
      name="message-3"
      fill-type="line"
    />
    <span
      v-if="total > 0"
      :key="total"
      class="matrix-chat-header-count"
      data-testid="header-chat-count"
      aria-hidden="true"
    >
      {{ countLabel }}
    </span>
  </oc-button>
</template>

<style scoped>
.matrix-chat-header-indicator {
  position: relative;
  padding: 0.125rem;
  margin: -0.125rem;
}

.matrix-chat-header-indicator:focus-visible {
  outline: 2px solid var(--oc-role-on-chrome, var(--oc-role-secondary));
  outline-offset: 2px;
}

.matrix-chat-header-indicator-icon {
  display: flex;
  align-items: center;
  cursor: pointer;
}

.matrix-chat-header-count {
  position: absolute;
  top: -4px;
  inset-inline-end: -7px;
  box-sizing: content-box;
  min-width: 0.5rem;
  height: 0.5rem;
  padding: 0.25rem;
  border-radius: 1rem;
  color: var(--oc-role-on-error);
  font-size: 0.75rem;
  font-weight: 400;
  line-height: 0.5rem;
  text-align: center;
  background-color: var(--oc-role-error);
  box-shadow: 0 1px 2px var(--oc-role-shadow);
}
</style>
