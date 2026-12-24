export const AUTH_COPY = {
  syntheticData: 'Synthetic data',
  product: 'Neburyx',
  headline: 'Investigate connected data with confidence',
  summary: 'A precise workspace for exploring connections, preserving context and reviewing evidence.',
  readOnly: 'Read-only by design. Your source graph stays unchanged.',
  organization: 'Organization',
} as const;

export const SSO_COPY = {
  continue: 'Continue with single sign-on',
  reference: 'Support reference',
  retry: 'Try again',
  notSignedIn: 'Not signed in.',
  failed: { chip: 'Sign-in failed', title: 'Sign-in did not complete', text: 'Signing in with your organization’s identity provider did not work. Try again, or give the support reference to your administrator.' },
  timeout: { chip: 'Unavailable', title: 'Identity provider timed out', text: 'Your organization’s identity provider did not respond in time. Try signing in again.' },
  busy: { chip: 'Unavailable', title: 'Sign-in is unavailable right now', text: 'Try again shortly.' },
} as const;

export const NO_ROLE_COPY = {
  chip: 'Access denied',
  title: 'Signed in · no role',
  text: 'Your groups do not give you a role here. Contact your organization administrator to request access.',
  signOut: 'Sign out',
  signOutFailed: 'Sign out did not work. Try again.',
} as const;

/** What the line under a heading and the sidebar say of a person who was admitted and has since lost their last grant. */
export const NO_SOURCE_GRANTED = 'No source granted';

export const NO_SOURCE_COPY = {
  chip: 'Access denied',
  title: 'Signed in · no source access',
  text: 'No source grant. Contact your organization administrator to request access.',
  signOut: 'Sign out',
  signOutFailed: 'Sign out did not work. Try again.',
} as const;

/** The page of the emergency account, as frames 44 to 44d draw it. */
export const EMERGENCY_COPY = {
  title: 'Emergency sign-in',
  intro: 'For the emergency administrator only. Use it when single sign-on is unavailable.',
  warning: 'Every sign-in here is recorded in the audit log and shown to administrators.',
  passwordStep: 'Step 1 of 2. A one-time code follows.',
  tooMany: 'Too many attempts. Try again in a few seconds.',
} as const;

export const SIGN_IN_COPY = {
  title: 'Sign in',
  passwordStep: 'Step 1 of 2. Enter your sign-in name and password. You will be asked for a one-time code next.',
  name: 'Sign-in name',
  namePlaceholder: 'e.g. maya.chen',
  password: 'Password',
  passwordPlaceholder: '••••••••••••',
  continue: 'Continue',
  managed: 'Authentication is managed by your organization. Activity is recorded in the audit log.',
  codeTitle: 'Enter your code',
  codeStep: 'Step 2 of 2. Open your authenticator app and type the 6-digit code.',
  retry: 'Try again',
  missingName: 'Enter your sign-in name.',
  missingPassword: 'Enter your password.',
  missingCode: 'Enter all six digits.',
  codeLabel: 'One-time code',
  digit: (position: number) => `Digit ${position} of 6`,
  signIn: 'Sign in',
  back: 'Back to the sign-in name and password',
  failed: 'Sign-in failed. Check your details and try again.',
  unavailable: 'Sign-in is unavailable right now. Try again shortly.',
  tooMany: 'Too many attempts. Try again in a minute.',
  endedTitle: 'Your session ended.',
  ended: 'Sign in again to continue.',
  linkTitle: 'Sign in to open this link.',
  link: 'After you sign in, you go to the page the link points to.',
} as const;
