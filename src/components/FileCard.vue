<script lang="ts">
import type {ResourceLookup} from '../files/lookup';

/** Everything a file card needs to build its own link and resolve its metadata. */
export type FileCardContext = {
  baseUrl: string;
  lookup: ResourceLookup;
};
</script>

<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue';
import {useGettext} from 'vue3-gettext';
import type {FileCardSpec} from '../files/cards';
import type {ResourceLookupResult} from '../files/lookup';
import {permanentLink} from '../files/permalink';
import type {FileReferenceKind} from '../files/reference';

const props = defineProps<{card: FileCardSpec} & FileCardContext>();

const {$gettext} = useGettext();

type CardStatus = 'loading' | ResourceLookupResult['status'];
type FoundResource = Extract<ResourceLookupResult, {status: 'found'}>;

const status = ref<CardStatus>('loading');
const found = shallowRef<FoundResource | null>(null);
const displayKind = computed<FileReferenceKind>(
  () => found.value?.kind ?? props.card.kind ?? 'file',
);
const displayName = computed(
  () => found.value?.name || props.card.name || $gettext('File in OpenCloud'),
);
const iconName = computed(() =>
  displayKind.value === 'folder' ? 'resource-type-folder' : 'resource-type-file',
);
const kindLabel = computed(() =>
  displayKind.value === 'folder' ? $gettext('Folder') : $gettext('File'),
);
// Never use an address from the message: only our base URL and the checked id.
const openUrl = computed(() => permanentLink(props.baseUrl, props.card.id));

let activeController: AbortController | undefined;

async function load() {
  const id = props.card.id;
  const lookup = props.lookup;
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  status.value = 'loading';
  found.value = null;

  const isCurrent = () =>
    activeController === controller &&
    !controller.signal.aborted &&
    id === props.card.id &&
    lookup === props.lookup;

  try {
    const result = await lookup(id, {signal: controller.signal});
    if (!isCurrent()) return;
    status.value = result.status;
    found.value = result.status === 'found' ? result : null;
  } catch {
    // The lookup contract never rejects. Keep the card usable if an adapter breaks it.
    if (!isCurrent()) return;
    status.value = 'unknown';
    found.value = null;
  }
}

onMounted(() => {
  void load();
});
watch([() => props.card.id, () => props.lookup], () => {
  void load();
});
onBeforeUnmount(() => {
  activeController?.abort();
  activeController = undefined;
});
</script>

<template>
  <div
    class="matrix-chat-file-card"
    data-testid="matrix-chat-file-card"
    :data-state="status"
    :data-kind="displayKind"
    :data-resource-id="card.id"
    :aria-busy="status === 'loading' ? 'true' : undefined"
  >
    <oc-icon
      class="matrix-chat-file-card-icon"
      :name="iconName"
      :accessible-label="kindLabel"
      fill-type="fill"
      size="medium"
    />
    <div class="matrix-chat-file-card-body">
      <span class="matrix-chat-file-card-name" data-testid="matrix-chat-file-card-name">
        {{ displayName }}
      </span>
      <a
        class="matrix-chat-file-card-open"
        data-testid="matrix-chat-file-card-open"
        :href="openUrl"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ $gettext('Open in OpenCloud') }}
      </a>
      <span
        v-if="status === 'no-access'"
        class="matrix-chat-file-card-note"
        data-testid="matrix-chat-file-card-note"
        role="status"
      >
        {{ $gettext('No access or no longer available') }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.matrix-chat-file-card {
  box-sizing: border-box;
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
  min-width: 0;
  max-width: 100%;
  padding: 0.5rem 0.625rem;
  color: var(--oc-role-on-surface);
  overflow-wrap: anywhere;
  background-color: var(--oc-role-surface-container-low);
  border: 1px solid var(--oc-role-outline-variant);
  border-radius: 0.5rem;
}

.matrix-chat-file-card-icon {
  flex: none;
  margin-top: 0.125rem;
}

.matrix-chat-file-card-body {
  flex: 1;
  min-width: 0;
}

.matrix-chat-file-card-name,
.matrix-chat-file-card-open,
.matrix-chat-file-card-note {
  display: block;
  overflow-wrap: anywhere;
}

.matrix-chat-file-card-name {
  font-weight: 600;
  line-height: 1.25rem;
}

.matrix-chat-file-card-open {
  margin-top: 0.125rem;
  font-size: 0.8125rem;
  line-height: 1rem;
  color: var(--oc-role-on-surface);
  text-decoration: underline;
}

.matrix-chat-file-card-open:focus-visible {
  outline: 2px solid var(--oc-role-outline);
  outline-offset: 2px;
}

.matrix-chat-file-card-note {
  margin-top: 0.25rem;
  font-size: 0.75rem;
  line-height: 1rem;
  color: var(--oc-role-on-surface-variant);
}
</style>
