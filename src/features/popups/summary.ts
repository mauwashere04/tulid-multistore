import type { PopupConfig } from './popup';
import { isWithinWindow } from '../announcement/schedule';

/** Short phrases for the popup list. Pure. */

export type PopupStatus = { label: string; tone: 'live' | 'idle' };

/** What shoppers get from this popup right now (saved state, not an unsaved form). */
export function popupStatus(popup: Pick<PopupConfig, 'enabled' | 'startsAt' | 'endsAt'>, now: Date): PopupStatus {
  if (!popup.enabled) return { label: 'Off', tone: 'idle' };
  if (popup.startsAt && now.getTime() < Date.parse(popup.startsAt)) return { label: 'Scheduled', tone: 'idle' };
  if (!isWithinWindow(popup.startsAt, popup.endsAt, now)) return { label: 'Ended', tone: 'idle' };
  return { label: 'Live', tone: 'live' };
}

export function triggerSummary(popup: Pick<PopupConfig, 'triggerType' | 'triggerValue'>): string {
  switch (popup.triggerType) {
    case 'time':
      return popup.triggerValue === 0 ? 'Right away' : `After ${popup.triggerValue}s`;
    case 'scroll':
      return `At ${popup.triggerValue}% scroll`;
    case 'exit':
      return `Exit intent (phones: after ${popup.triggerValue}s)`;
  }
}

export function frequencySummary(popup: Pick<PopupConfig, 'frequencyType' | 'frequencyDays'>): string {
  switch (popup.frequencyType) {
    case 'every_visit':
      return 'Every visit';
    case 'session':
      return 'Once per session';
    case 'days':
      return popup.frequencyDays === 1 ? 'Once a day' : `Once every ${popup.frequencyDays} days`;
    case 'once':
      return 'Once ever';
  }
}

export function pagesSummary(popup: Pick<PopupConfig, 'pagesMode' | 'paths'>): string {
  switch (popup.pagesMode) {
    case 'all':
      return 'All pages';
    case 'home':
      return 'Home page';
    case 'paths':
      return popup.paths.length === 1 ? popup.paths[0] : `${popup.paths.length} pages`;
  }
}
