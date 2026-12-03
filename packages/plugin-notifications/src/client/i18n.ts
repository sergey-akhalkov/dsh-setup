/**
 * The bundle's one locale namespace and its English dictionary. Visible text
 * outside the component tree (the system notification and the notice labels)
 * also comes from here.
 */

/** The Client locale namespace. */
export const NS = 'dsh-studio-notifications'

/** The locale service's translate function. */
export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** Every visible string the bundle owns. */
export const EN: Readonly<Record<string, string>> = {
  'notice.region': 'Notifications',
  'notice.finished': 'Turn finished',
  'notice.summary': '{count} sessions finished',
  'notice.untitled': 'Session',
  'notice.waiting': 'Waiting for you',
  'notice.approval': 'Approval needed',
  'notice.question': 'A question needs your answer',
  'notice.planReview': 'A plan needs your review',
  'os.finished': 'Turn finished',
  'os.summary': '{count} sessions finished',
  'os.waiting': 'Waiting for you',
  'os.approval': 'Approval needed',
  'os.question': 'A question needs your answer',
  'os.planReview': 'A plan needs your review',
  'settings.title': 'Notifications',
  'settings.enabled': 'Notify when a turn finishes or an interaction waits',
  'settings.sound': 'Play a sound',
  'settings.system': 'Use system notifications',
  'settings.permission': 'Allow system notifications',
  'settings.permissionDenied': 'System notifications are blocked in the browser settings.',
  'settings.permissionUnsupported': 'This surface has no system notifications.',
}

/** The label for one waiting interaction kind. */
export function interactionLabel(kind: string | undefined): string {
  switch (kind) {
    case 'approval':
      return 'notice.approval'
    case 'question':
      return 'notice.question'
    case 'plan-review':
      return 'notice.planReview'
    default:
      return 'notice.waiting'
  }
}
