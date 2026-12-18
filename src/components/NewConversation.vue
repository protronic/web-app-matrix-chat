<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue';
import {useGettext} from 'vue3-gettext';
import {useStore} from '../composables/useStore';
import {directUserId} from '../matrix/direct';
import {
  createUserSearch,
  defaultSearchMinLength,
  type DirectoryUser,
  type UserSearch,
  type UserSearchFn,
  type UserSearchState,
} from '../ui/userSearch';

const props = defineProps<{
  /** Search of the OpenCloud user directory, as used by the share dialog. */
  search: UserSearchFn;
  /** OpenCloud id of the signed-in user, which is not offered as a hit. */
  ownUserId?: string;
  /** Matrix id of the current session, used to derive the peer address. */
  matrixUserId: string;
  /** Minimum query length from the OpenCloud capabilities. */
  minLength?: number;
  /**
   * Opens a DM and navigates to it in the parent. `current: false` means that
   * the client or session changed while the request was running; the component
   * then leaves the interface alone.
   */
  openDirect: (userId: string) => Promise<{roomId: string | null; current: boolean}>;
}>();

const {$gettext} = useGettext();
const emptyState: UserSearchState = {query: '', status: 'idle', results: []};
const controller = shallowRef<UserSearch | null>(null);
const searchState = useStore(() => controller.value?.state, emptyState);
const minimumLength = computed(() =>
  props.minLength !== undefined && Number.isInteger(props.minLength) && props.minLength > 0
    ? props.minLength
    : defaultSearchMinLength,
);

const isOpen = ref(false);
const opening = ref(false);
const activeIndex = ref(-1);
const feedback = ref<{kind: 'invalid' | 'failed'; user: DirectoryUser} | null>(null);
const trigger = useTemplateRef<{$el: HTMLElement}>('trigger');
const searchField = useTemplateRef<{focus: () => void}>('searchField');
const listboxId = `matrix-chat-user-search-${useId()}`;
const panelId = `${listboxId}-panel`;
let operation = 0;
let disposed = false;

const results = computed(() =>
  searchState.value.status === 'results' ? searchState.value.results : [],
);
const activeDescendant = computed(() =>
  activeIndex.value >= 0 && activeIndex.value < results.value.length
    ? optionId(activeIndex.value)
    : undefined,
);
const feedbackText = computed(() => {
  const current = feedback.value;
  if (!current) return '';
  if (current.kind === 'failed') {
    return $gettext('The conversation could not be created. Please try again.');
  }
  return $gettext('No chat address can be formed for %{name} (username "%{username}"). Please choose another person.', {
    name: current.user.displayName,
    username: current.user.username,
  });
});

function optionId(index: number): string {
  return `${listboxId}-option-${index}`;
}

function replaceController(): void {
  controller.value?.stop();
  controller.value = createUserSearch({
    search: props.search,
    ownUserId: props.ownUserId,
    minLength: props.minLength,
  });
}

watch(
  () => [props.search, props.ownUserId, props.matrixUserId, props.minLength] as const,
  () => {
    operation += 1;
    opening.value = false;
    activeIndex.value = -1;
    feedback.value = null;
    replaceController();
  },
  {immediate: true},
);

watch(
  () => searchState.value.results,
  () => {
    activeIndex.value = -1;
  },
);

onBeforeUnmount(() => {
  disposed = true;
  operation += 1;
  controller.value?.stop();
});

function open(): void {
  if (isOpen.value || opening.value) return;
  feedback.value = null;
  activeIndex.value = -1;
  isOpen.value = true;
  void nextTick(() => searchField.value?.focus());
}

function close(restoreFocus = true): void {
  if (!isOpen.value) return;
  // Invalidate an opening request as well as timers and directory requests.
  operation += 1;
  opening.value = false;
  isOpen.value = false;
  activeIndex.value = -1;
  feedback.value = null;
  controller.value?.stop();
  if (restoreFocus) void nextTick(() => trigger.value?.$el.focus());
}

function toggle(): void {
  if (isOpen.value) close();
  else open();
}

function onQuery(query: string): void {
  if (opening.value) return;
  feedback.value = null;
  activeIndex.value = -1;
  controller.value?.setQuery(query);
}

function retrySearch(): void {
  if (opening.value) return;
  feedback.value = null;
  activeIndex.value = -1;
  controller.value?.retry();
}

function setActive(index: number): void {
  if (!opening.value) activeIndex.value = index;
}

function moveActive(direction: 1 | -1): void {
  const hits = results.value;
  if (hits.length === 0 || opening.value) return;
  const current = activeIndex.value;
  activeIndex.value =
    current < 0
      ? direction === 1
        ? 0
        : hits.length - 1
      : (current + direction + hits.length) % hits.length;
  void nextTick(() => {
    document.getElementById(optionId(activeIndex.value))?.scrollIntoView({block: 'nearest'});
  });
}

async function choose(hit: DirectoryUser): Promise<void> {
  if (!isOpen.value || opening.value || disposed) return;
  // Only an object from the current result list can start an invitation.
  const index = results.value.findIndex((candidate) => candidate.id === hit.id);
  if (index < 0) return;
  const selected = results.value[index];
  activeIndex.value = index;
  const userId = directUserId(selected.username, props.matrixUserId);
  if (userId === null) {
    feedback.value = {kind: 'invalid', user: selected};
    return;
  }

  const ownOperation = ++operation;
  opening.value = true;
  feedback.value = null;
  try {
    const result = await props.openDirect(userId);
    if (disposed || ownOperation !== operation || !isOpen.value) return;
    opening.value = false;
    if (!result.current) return;
    if (result.roomId === null) {
      feedback.value = {kind: 'failed', user: selected};
      return;
    }
    close(false);
  } catch {
    if (disposed || ownOperation !== operation || !isOpen.value) return;
    opening.value = false;
    feedback.value = {kind: 'failed', user: selected};
  }
}

function onChoose(hit: DirectoryUser): void {
  void choose(hit);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (isOpen.value) {
      event.preventDefault();
      close();
    }
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (results.value.length > 0 && !opening.value) {
      event.preventDefault();
      moveActive(event.key === 'ArrowDown' ? 1 : -1);
    }
    return;
  }
  if (event.key !== 'Enter' || opening.value) return;
  // Enter without an explicitly marked hit must never invite free text.
  const hit = results.value[activeIndex.value];
  if (!hit) return;
  event.preventDefault();
  void choose(hit);
}
</script>

<template>
  <section class="matrix-chat-new-conversation" data-testid="matrix-chat-new-conversation">
    <oc-button
      ref="trigger"
      class="matrix-chat-new-conversation-trigger"
      appearance="outline"
      data-testid="matrix-chat-new-conversation-button"
      :aria-expanded="isOpen"
      :aria-controls="isOpen ? panelId : undefined"
      @click="toggle"
    >
      {{ $gettext('New conversation') }}
    </oc-button>

    <div
      v-if="isOpen"
      :id="panelId"
      class="matrix-chat-new-conversation-panel"
      data-testid="matrix-chat-new-conversation-panel"
      role="region"
      :aria-label="$gettext('New conversation')"
    >
      <div class="matrix-chat-new-conversation-panel-header">
        <oc-button
          appearance="outline"
          size="small"
          data-testid="matrix-chat-new-conversation-close"
          @click="close()"
        >
          {{ $gettext('Close') }}
        </oc-button>
      </div>
      <oc-text-input
        :id="`${listboxId}-input`"
        ref="searchField"
        class="matrix-chat-user-search-field"
        data-testid="matrix-chat-user-search"
        :label="$gettext('Name or username')"
        :model-value="searchState.query"
        :disabled="opening"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        :aria-expanded="true"
        :aria-controls="listboxId"
        :aria-activedescendant="activeDescendant"
        @update:model-value="onQuery"
        @keydown="onKeydown"
      />

      <div
        class="matrix-chat-new-conversation-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <p
          v-if="searchState.status === 'too-short'"
          data-testid="matrix-chat-user-search-too-short"
        >
          {{
            $gettext('Enter at least %{count} characters to search.', {
              count: String(minimumLength),
            })
          }}
        </p>
        <div
          v-else-if="searchState.status === 'searching'"
          class="matrix-chat-new-conversation-busy"
          data-testid="matrix-chat-user-search-searching"
        >
          <oc-spinner size="small" aria-hidden="true" />
          <span>{{ $gettext('Searching for users …') }}</span>
        </div>
        <p
          v-else-if="searchState.status === 'empty'"
          data-testid="matrix-chat-user-search-empty"
        >
          {{ $gettext('No users found.') }}
        </p>
        <div
          v-else-if="searchState.status === 'error'"
          class="matrix-chat-new-conversation-error"
          data-testid="matrix-chat-user-search-error"
        >
          <p>{{ $gettext('The user search failed. Please try again.') }}</p>
          <oc-button appearance="outline" size="small" @click="retrySearch">
            {{ $gettext('Try again') }}
          </oc-button>
        </div>
        <div
          v-if="opening"
          class="matrix-chat-new-conversation-busy"
          data-testid="matrix-chat-new-conversation-busy"
        >
          <oc-spinner size="small" aria-hidden="true" />
          <span>{{ $gettext('Opening the conversation …') }}</span>
        </div>
        <p
          v-if="feedback"
          class="matrix-chat-new-conversation-error"
          data-testid="matrix-chat-new-conversation-error"
        >
          {{ feedbackText }}
        </p>
      </div>

      <ul
        v-if="results.length > 0"
        :id="listboxId"
        class="matrix-chat-user-search-results"
        data-testid="matrix-chat-user-search-results"
        role="listbox"
        :aria-label="$gettext('Search results')"
      >
        <li
          v-for="(hit, index) in results"
          :id="optionId(index)"
          :key="hit.id"
          class="matrix-chat-user-search-result"
          :class="{'matrix-chat-user-search-result-active': activeIndex === index}"
          data-testid="matrix-chat-user-search-result"
          role="option"
          :aria-selected="activeIndex === index"
          :aria-disabled="opening ? 'true' : undefined"
          @mousedown.prevent
          @mouseenter="setActive(index)"
          @click="onChoose(hit)"
        >
          <span class="matrix-chat-user-search-result-name">{{ hit.displayName }}</span>
          <span class="matrix-chat-user-search-result-username">{{ hit.username }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.matrix-chat-new-conversation {
  flex: none;
  min-width: 0;
  padding: 0.5rem;
  border-bottom: 1px solid var(--oc-role-outline-variant);
}

.matrix-chat-new-conversation-trigger {
  width: 100%;
}

.matrix-chat-new-conversation-panel {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
  padding-top: 0.5rem;
}

.matrix-chat-new-conversation-panel-header {
  display: flex;
  justify-content: flex-end;
}

.matrix-chat-user-search-field {
  width: 100%;
}

.matrix-chat-user-search-field :deep(input) {
  width: 100%;
}

.matrix-chat-new-conversation-status {
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant);
}

.matrix-chat-new-conversation-status:empty {
  display: none;
}

.matrix-chat-new-conversation-status p {
  margin: 0;
  overflow-wrap: anywhere;
}

.matrix-chat-new-conversation-busy {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.matrix-chat-new-conversation-error {
  color: var(--oc-role-error);
}

.matrix-chat-new-conversation-error p {
  margin: 0 0 0.5rem;
}

.matrix-chat-user-search-results {
  max-height: 14rem;
  padding: 0;
  margin: 0;
  overflow-y: auto;
  list-style: none;
  border: 1px solid var(--oc-role-outline-variant);
  border-radius: 0.5rem;
}

.matrix-chat-user-search-result {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 0.5rem 0.625rem;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.matrix-chat-user-search-result:hover,
.matrix-chat-user-search-result-active {
  color: var(--oc-role-on-secondary-container);
  background-color: var(--oc-role-secondary-container);
}

.matrix-chat-user-search-result-name {
  font-weight: 600;
}

.matrix-chat-user-search-result-username {
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant);
}

.matrix-chat-user-search-result-active .matrix-chat-user-search-result-username,
.matrix-chat-user-search-result:hover .matrix-chat-user-search-result-username {
  color: inherit;
}
</style>
