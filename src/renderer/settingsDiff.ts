import type { Settings } from '../shared/types';

/** Only send actually edited preferences. Sending an entire settings draft
 * causes unintended side effects (such as collapsing the window when only
 * changing the voice or microphone).
 */
export function changedSettings(before: Settings, after: Settings): Partial<Settings> {
  const patch: Partial<Settings> = {};
  for (const key of Object.keys(after) as (keyof Settings)[]) {
    if (before[key] !== after[key]) {
      Object.assign(patch, { [key]: after[key] });
    }
  }
  return patch;
}
