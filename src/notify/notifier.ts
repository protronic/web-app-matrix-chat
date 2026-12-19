import type {KeyValueStorage} from '../auth/session';
import type {Gettext} from '../ui/messageText';
import type {BrowserNotifications} from './browserNotifications';
import {
  candidatesFromNews,
  decideNotification,
  notificationKey,
  shouldClaimOpenRoomSuppression,
  type NotificationCandidate,
  type NotificationPermissionState,
  type NotificationSituation,
} from './decide';
import type {NotificationClaims} from './dedupe';
import {
  readBrowserNotificationsEnabled,
  writeBrowserNotificationsEnabled,
} from './preference';
import type {SyncNews} from './syncCounts';

export type BrowserNotifierLink = {
  /** Shows at most one browser notification for the candidate; never rejects. */
  notify(candidate: NotificationCandidate): Promise<boolean>;
  /** Marks a room as open until the returned, idempotent release is called. */
  openRoom(roomId: string): () => void;
  enabled(): boolean;
  setEnabled(value: boolean): void;
  permission(): NotificationPermissionState;
  requestPermission(): Promise<NotificationPermissionState>;
};

export type BrowserNotifier = BrowserNotifierLink & {
  handleNews(news: SyncNews, ownUserId: string): void;
};

/** Coordinates preference, visibility, cross-tab claims and native display in one tab. */
export function createBrowserNotifier(options: {
  storage: KeyValueStorage;
  api: BrowserNotifications;
  claims: NotificationClaims;
  windowFocused(): boolean;
  documentVisible(): boolean;
  focusWindow(): void;
  $gettext: Gettext;
  /** Navigation: room id, or undefined for the view without room. */
  open(roomId?: string): void;
}): BrowserNotifier {
  const openRooms = new Map<string, number>();

  function enabled(): boolean {
    try {
      return readBrowserNotificationsEnabled(options.storage);
    } catch {
      return false;
    }
  }

  function setEnabled(value: boolean): void {
    try {
      writeBrowserNotificationsEnabled(options.storage, value);
    } catch {
      // Injected storage implementations must not leak errors into the UI.
    }
  }

  function permission(): NotificationPermissionState {
    try {
      return options.api.permission();
    } catch {
      return 'unsupported';
    }
  }

  async function requestPermission(): Promise<NotificationPermissionState> {
    try {
      // Keep the native call in this synchronous user-activation task.
      return await options.api.requestPermission();
    } catch {
      return 'denied';
    }
  }

  function openRoom(roomId: string): () => void {
    openRooms.set(roomId, (openRooms.get(roomId) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const holders = openRooms.get(roomId) ?? 0;
      if (holders <= 1) openRooms.delete(roomId);
      else openRooms.set(roomId, holders - 1);
    };
  }

  async function notify(candidate: NotificationCandidate): Promise<boolean> {
    try {
      const roomId = candidate.kind === 'message' ? candidate.roomId : null;
      const situation: NotificationSituation = {
        enabled: enabled(),
        permission: permission(),
        windowFocused: options.windowFocused(),
        documentVisible: options.documentVisible(),
        openRoomId: roomId !== null && openRooms.has(roomId) ? roomId : null,
      };
      const content = decideNotification(candidate, situation, options.$gettext);
      if (!content) {
        if (shouldClaimOpenRoomSuppression(candidate, situation)) {
          // The room is already visible here. Claim the event nevertheless so a
          // background tab cannot announce what this tab is already showing.
          await options.claims.claim(notificationKey(candidate));
        }
        return false;
      }
      if (!(await options.claims.claim(content.tag))) return false;

      return options.api.show(content, () => {
        try {
          options.focusWindow();
        } catch {
          // Navigation below is still useful when the window cannot be focused.
        }
        try {
          options.open(content.roomId ?? undefined);
        } catch {
          // Host navigation is outside this module and must not cause a rejection.
        }
      });
    } catch {
      return false;
    }
  }

  function handleNews(news: SyncNews, ownUserId: string): void {
    try {
      for (const candidate of candidatesFromNews(news, ownUserId)) {
        void notify(candidate);
      }
    } catch {
      // News comes from untrusted sync answers and live sources.
    }
  }

  return {
    notify,
    openRoom,
    enabled,
    setEnabled,
    permission,
    requestPermission,
    handleNews,
  };
}
