/**
 * The Settings → General preference row: the master, sound, and system switches
 * over the page store, plus the one permission control while the browser
 * permission is unset and the denied reason when it is blocked.
 */

import type { ReactNode } from 'react'
import type { Translate } from './i18n.ts'
import type { NotificationPermissionState } from './permission.ts'
import type { PreferenceName, Preferences } from './preferences.ts'

/** The row's style block. */
export const SETTINGS_CSS = `
.dsh-notifications-settings {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1));
  color: var(--dsw-alias-label-primary, #111827);
  font-size: 14px;
  line-height: 22px;
}
.dsh-notifications-settings-title {
  font-weight: 600;
}
.dsh-notifications-switch {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.dsh-notifications-switch input {
  accent-color: var(--dsw-alias-brand-primary, #4d6bfe);
}
.dsh-notifications-permission {
  align-self: flex-start;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.16));
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.dsh-notifications-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #4b5563);
  font-size: 12px;
}
`

/** What the row needs from the runtime. */
export interface NotificationsSettingsProps {
  readonly usePreferences: <T>(selector: (preferences: Preferences) => T) => T
  readonly usePermission: <T>(selector: (permission: NotificationPermissionState) => T) => T
  readonly t: Translate
  readonly setPreference: (name: PreferenceName, value: boolean) => void
  readonly requestPermission: () => void
}

function Switch(props: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (value: boolean) => void
}): ReactNode {
  return (
    <label className="dsh-notifications-switch">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      <span>{props.label}</span>
    </label>
  )
}

/** Render the preference row. */
export function NotificationsSettingsRow(props: NotificationsSettingsProps): ReactNode {
  const preferences = props.usePreferences((value) => value)
  const permission = props.usePermission((value) => value)
  return (
    <div className="dsh-notifications-settings">
      <style>{SETTINGS_CSS}</style>
      <div className="dsh-notifications-settings-title">{props.t('settings.title')}</div>
      <Switch
        label={props.t('settings.enabled')}
        checked={preferences.enabled}
        onChange={(value) => props.setPreference('enabled', value)}
      />
      <Switch
        label={props.t('settings.sound')}
        checked={preferences.sound}
        onChange={(value) => props.setPreference('sound', value)}
      />
      <Switch
        label={props.t('settings.system')}
        checked={preferences.system}
        onChange={(value) => props.setPreference('system', value)}
      />
      {permission === 'default' ? (
        <button
          type="button"
          className="dsh-notifications-permission"
          onClick={props.requestPermission}
        >
          {props.t('settings.permission')}
        </button>
      ) : null}
      {permission === 'denied' ? (
        <p className="dsh-notifications-hint" role="status">
          {props.t('settings.permissionDenied')}
        </p>
      ) : null}
      {permission === 'unsupported' ? (
        <p className="dsh-notifications-hint" role="status">
          {props.t('settings.permissionUnsupported')}
        </p>
      ) : null}
    </div>
  )
}
