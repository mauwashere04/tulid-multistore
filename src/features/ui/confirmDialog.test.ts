import { describe, expect, it } from 'vitest';
import { confirmOptions } from './confirmDialog';

// confirmOptions turns an element's data-confirm* attributes into dialog settings. It is the part of the styled-confirm
// replacement for window.confirm() that decides WHETHER to ask and HOW (destructive vs plain), so a wrong default here
// would either skip a destructive confirmation or paint a harmless one red. The DOM half needs a browser and is covered
// by the e2e run.
describe('confirmOptions', () => {
  it('asks nothing when there is no message', () => {
    expect(confirmOptions({})).toBeNull();
    expect(confirmOptions({ confirm: '   ' })).toBeNull();
  });

  it('defaults to a destructive confirmation with a neutral title and label', () => {
    expect(confirmOptions({ confirm: 'Delete this page?' })).toEqual({
      message: 'Delete this page?',
      title: 'Are you sure?',
      label: 'Confirm',
      tone: 'danger',
    });
  });

  it('takes a custom title, label and the primary tone', () => {
    expect(
      confirmOptions({ confirm: 'Publish now?', confirmTitle: 'Publish', confirmLabel: 'Publish', confirmTone: 'primary' }),
    ).toEqual({ message: 'Publish now?', title: 'Publish', label: 'Publish', tone: 'primary' });
  });

  it('treats any unknown tone as destructive, never as silently harmless', () => {
    expect(confirmOptions({ confirm: 'Remove?', confirmTone: 'whatever' })?.tone).toBe('danger');
  });
});
