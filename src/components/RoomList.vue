<script setup lang="ts">
import {useGettext} from 'vue3-gettext';
import type {Invite, RoomSummary} from '../matrix/types';
import {formatShortDate, formatTime, isoTime, relativeDay} from '../ui/format';
import {previewText} from '../ui/messageText';

/** What happens to an invitation right now: being answered, or the answer failed. */
export type InviteStatus = 'busy' | 'failed';

const props = defineProps<{
  rooms: RoomSummary[];
  invites: Invite[];
  /** Id of the room that is open, from the route. */
  selectedRoomId?: string;
  /** Base address of OpenCloud Web, used to recognise file references in previews. */
  openCloudUrl?: string;
  inviteStatus: Record<string, InviteStatus | undefined>;
  /** The current time, for "yesterday" and the date of older messages. */
  now: number;
}>();

defineEmits<{
  accept: [roomId: string];
  decline: [roomId: string];
}>();

const {$gettext, current} = useGettext();

/** Time of the latest activity: the time today, "Yesterday", otherwise the date. */
function activityText(timestamp: number): string {
  const relative = relativeDay(timestamp, props.now);
  if (relative === 'today') return formatTime(timestamp, {locale: current});
  if (relative === 'yesterday') return $gettext('Yesterday');
  return formatShortDate(timestamp, props.now, {locale: current});
}

function inviteText(invite: Invite): string {
  const inviter = invite.inviterName || invite.inviterId;
  if (!inviter) return invite.isSpace ? $gettext('Invitation to a space') : '';
  return invite.isSpace
    ? $gettext('%{inviter} invites you to this space', {inviter})
    : $gettext('%{inviter} invites you', {inviter});
}
</script>

<template>
  <nav class="matrix-chat-rooms" data-testid="matrix-chat-rooms" :aria-label="$gettext('Rooms')">
    <section v-if="invites.length > 0" class="matrix-chat-rooms-section">
      <h2 id="matrix-chat-invites-title" class="matrix-chat-rooms-title">
        {{ $gettext('Invitations') }}
      </h2>
      <oc-list raw aria-labelledby="matrix-chat-invites-title">
        <li
          v-for="invite in invites"
          :key="invite.roomId"
          class="matrix-chat-invite"
          data-testid="matrix-chat-invite"
        >
          <p class="matrix-chat-invite-name">{{ invite.roomName }}</p>
          <p class="matrix-chat-invite-from">{{ inviteText(invite) }}</p>
          <p
            v-if="inviteStatus[invite.roomId] === 'failed'"
            class="matrix-chat-invite-failed"
            role="alert"
          >
            {{ $gettext('That did not work. Please try again.') }}
          </p>
          <div class="matrix-chat-invite-actions">
            <oc-button
              appearance="filled"
              size="small"
              :disabled="inviteStatus[invite.roomId] === 'busy'"
              :aria-label="$gettext('Accept the invitation to %{room}', {room: invite.roomName})"
              @click="$emit('accept', invite.roomId)"
            >
              {{ $gettext('Accept') }}
            </oc-button>
            <oc-button
              appearance="outline"
              size="small"
              :disabled="inviteStatus[invite.roomId] === 'busy'"
              :aria-label="$gettext('Decline the invitation to %{room}', {room: invite.roomName})"
              @click="$emit('decline', invite.roomId)"
            >
              {{ $gettext('Decline') }}
            </oc-button>
          </div>
        </li>
      </oc-list>
    </section>
    <section class="matrix-chat-rooms-section">
      <h2 id="matrix-chat-rooms-title" class="matrix-chat-rooms-title">{{ $gettext('Rooms') }}</h2>
      <p v-if="rooms.length === 0" class="matrix-chat-rooms-empty">
        {{ $gettext('You are not in any room yet.') }}
      </p>
      <oc-list v-else raw aria-labelledby="matrix-chat-rooms-title">
        <li v-for="room in rooms" :key="room.id">
          <!-- Without a name the link stays on the current route; only the room changes. -->
          <router-link
            class="matrix-chat-room"
            :class="{'matrix-chat-room-selected': room.id === selectedRoomId}"
            data-testid="matrix-chat-room"
            :data-room-id="room.id"
            :to="{params: {roomId: room.id}}"
            :aria-current="room.id === selectedRoomId ? 'page' : undefined"
          >
            <oc-avatar :user-name="room.name.replace(/^[#!@]/, '')" :width="36" />
            <span class="matrix-chat-room-main">
              <span class="matrix-chat-room-name">{{ room.name }}</span>
              <span v-if="room.lastMessage" class="matrix-chat-room-preview">
                {{ previewText(room.lastMessage, $gettext, openCloudUrl) }}
              </span>
            </span>
            <span class="matrix-chat-room-meta">
              <time
                v-if="room.lastActivity > 0"
                class="matrix-chat-room-time"
                :datetime="isoTime(room.lastActivity)"
              >
                {{ activityText(room.lastActivity) }}
              </time>
              <span
                v-if="room.unreadCount > 0"
                class="matrix-chat-room-unread"
                data-testid="matrix-chat-unread"
              >
                <span aria-hidden="true">{{ room.unreadCount > 99 ? '99+' : room.unreadCount }}</span>
                <span class="matrix-chat-sr-only">
                  {{ $gettext('%{count} unread messages', {count: String(room.unreadCount)}) }}
                </span>
              </span>
            </span>
          </router-link>
        </li>
      </oc-list>
    </section>
  </nav>
</template>

<style scoped>
.matrix-chat-rooms {
  min-height: 0;
  overflow-y: auto;
}

.matrix-chat-rooms-section {
  padding: 0.5rem;
}

.matrix-chat-rooms-title {
  padding: 0.25rem 0.5rem;
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-rooms-empty {
  padding: 0.25rem 0.5rem;
  margin: 0;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-invite {
  padding: 0.5rem;
  margin-bottom: 0.25rem;
  background-color: var(--oc-role-surface-container, #f6f8fa);
  border-radius: 0.5rem;
}

.matrix-chat-invite p {
  margin: 0;
  overflow-wrap: anywhere;
}

.matrix-chat-invite-name {
  font-weight: 600;
}

.matrix-chat-invite-from {
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-invite-failed {
  font-size: 0.875rem;
  color: var(--oc-role-error, #ba1a1a);
}

.matrix-chat-invite-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.matrix-chat-room {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  padding: 0.5rem;
  color: inherit;
  text-decoration: none;
  border-radius: 0.5rem;
}

.matrix-chat-room:hover {
  background-color: var(--oc-role-surface-container, #f6f8fa);
}

.matrix-chat-room:focus-visible {
  outline: 2px solid var(--oc-role-outline, currentColor);
  outline-offset: -2px;
}

.matrix-chat-room-selected,
.matrix-chat-room-selected:hover {
  color: var(--oc-role-on-secondary-container, inherit);
  background-color: var(--oc-role-secondary-container, #cfe6f1);
}

.matrix-chat-room-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.matrix-chat-room-name,
.matrix-chat-room-preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.matrix-chat-room-name {
  font-weight: 600;
}

.matrix-chat-room-preview,
.matrix-chat-room-time {
  font-size: 0.875rem;
  color: var(--oc-role-on-surface-variant, inherit);
}

.matrix-chat-room-selected .matrix-chat-room-preview,
.matrix-chat-room-selected .matrix-chat-room-time {
  color: inherit;
}

.matrix-chat-room-meta {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 0.125rem;
  align-items: flex-end;
}

.matrix-chat-room-unread {
  min-width: 1.25rem;
  padding: 0 0.375rem;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.25rem;
  color: var(--oc-role-on-secondary, #fff);
  text-align: center;
  background-color: var(--oc-role-secondary, #20434f);
  border-radius: 0.625rem;
}

.matrix-chat-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
