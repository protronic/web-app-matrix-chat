import type {NotificationPermissionState} from '../notify/decide';

export type NotificationSwitchHint = 'unsupported' | 'denied' | 'default' | null;

export type NotificationSwitchInput = {
  enabled: boolean;
  permission: NotificationPermissionState;
  lastResult: NotificationPermissionState | null;
};

export type NotificationSwitchState = {
  checked: boolean;
  disabled: boolean;
  hint: NotificationSwitchHint;
};

/** Derives the accessible switch state without Vue or browser globals. */
export function deriveNotificationSwitch(
  input: NotificationSwitchInput,
): NotificationSwitchState {
  const {enabled, permission, lastResult} = input;
  let hint: NotificationSwitchHint = null;
  if (permission === 'unsupported') hint = 'unsupported';
  else if (permission === 'denied' && (enabled || lastResult === 'denied')) hint = 'denied';
  else if (permission === 'default' && lastResult === 'default') hint = 'default';

  return {
    checked: enabled && permission === 'granted',
    disabled: permission === 'unsupported',
    hint,
  };
}
