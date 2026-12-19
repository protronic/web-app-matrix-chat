import {describe, expect, it} from 'vitest';
import {deriveNotificationSwitch} from '../../src/ui/notificationSwitch';

describe('notification switch state', () => {
  it('is off by default and effective only with opt-in and granted permission', () => {
    expect(
      deriveNotificationSwitch({enabled: false, permission: 'default', lastResult: null}),
    ).toEqual({checked: false, disabled: false, hint: null});
    expect(
      deriveNotificationSwitch({enabled: true, permission: 'default', lastResult: null}),
    ).toMatchObject({checked: false, disabled: false});
    expect(
      deriveNotificationSwitch({enabled: true, permission: 'granted', lastResult: null}),
    ).toEqual({checked: true, disabled: false, hint: null});
    expect(
      deriveNotificationSwitch({enabled: false, permission: 'granted', lastResult: null}),
    ).toMatchObject({checked: false, disabled: false});
  });

  it('disables an unsupported switch and explains the state', () => {
    expect(
      deriveNotificationSwitch({
        enabled: false,
        permission: 'unsupported',
        lastResult: null,
      }),
    ).toEqual({checked: false, disabled: true, hint: 'unsupported'});
  });

  it('keeps a denied switch off and explains how to change the site setting', () => {
    expect(
      deriveNotificationSwitch({enabled: false, permission: 'denied', lastResult: 'denied'}),
    ).toEqual({checked: false, disabled: false, hint: 'denied'});
    expect(
      deriveNotificationSwitch({enabled: true, permission: 'denied', lastResult: null}),
    ).toMatchObject({checked: false, hint: 'denied'});
    expect(
      deriveNotificationSwitch({enabled: false, permission: 'denied', lastResult: null}),
    ).toMatchObject({checked: false, hint: null});
  });

  it('keeps the switch off after a request closed without a decision', () => {
    expect(
      deriveNotificationSwitch({enabled: false, permission: 'default', lastResult: 'default'}),
    ).toEqual({checked: false, disabled: false, hint: 'default'});
  });

  it('lets a newer granted permission supersede an earlier result', () => {
    expect(
      deriveNotificationSwitch({enabled: true, permission: 'granted', lastResult: 'denied'}),
    ).toEqual({checked: true, disabled: false, hint: null});
  });
});
