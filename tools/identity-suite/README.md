# Identity suite

One command runs the identity tests of the accounts package, the application and the browser:

```bash
pnpm test:identity
```

It needs Docker (the tests start Postgres) and the browser of `pnpm test:ux`. CI runs it in the `identity` job, and
those tests run in no other job.

The register below says what proves each case. A test of this package fails when a named test is gone, when the
command does not run its file, when CI does not run the command, or when a case has no row. The command ends by
printing what is not proved yet. A case that is proved in one mode and not yet in another has a row in each table.
The mode `no mode` marks a test that runs with no identity mode, with test principals where it needs a person.

A browser spec of sign-in is named `tools/ux/tests/identity-*.spec.ts`. The command runs the specs of that name and the
`ux` jobs of CI leave them out, so a spec of sign-in under another name is not part of the suite.

The time the password step takes is not checked by a test; it is measured on the built image.

## Proved

| Case | Mode | File | Test |
|---|---|---|---|
| A local sign-in needs a password and an authenticator code | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | goes from an invite to the person |
| A local sign-in needs a password and an authenticator code | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | is answered the same whatever was wrong |
| An authenticator code is accepted once | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | takes one code once, even from two requests at the same moment |
| An authenticator code is accepted once | user-based | `services/api/src/identity/password-change.integration.test.ts` | names a wrong current password or code and counts it, using no code |
| An invite link works once and expires | user-based | `services/api/src/identity/redeem.integration.test.ts` | then makes one account, once, with no session |
| An invite link works once and expires | user-based | `services/api/src/identity/redeem.integration.test.ts` | makes one account of two calls at once |
| An invite link works once and expires | user-based | `services/api/src/identity/redeem.integration.test.ts` | gives the name a new invite and the old link nothing |
| Disabling an account ends its sessions | user-based | `services/api/src/identity/account-refusal.integration.test.ts` | is refused from then on where the person signed in with a password and a code |
| Disabling an account ends its sessions | SSO | `services/api/src/identity/account-refusal.integration.test.ts` | is refused from then on in SSO mode |
| A restart refuses an earlier sign-in challenge | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | is what a challenge gets after five minutes, and after a restart |
| Every route refuses a request with no session | both | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route that needs a person |
| Every route refuses a request with no session | user-based | `services/api/src/identity/sessions.integration.test.ts` | answers 401 to an ended session that shows its proof |
| Every route refuses a person with no role | both | `services/api/src/identity/refusal-sweep.test.ts` | is refused by every route but their own facts |
| One person reaches nothing of another’s private work | no mode | `services/api/src/identity/saved-work-isolation.integration.test.ts` | answers either person for the other’s by ID exactly as an unknown ID does |
| One person reaches nothing of another’s private work | no mode | `services/api/src/identity/saved-evidence-isolation.integration.test.ts` | and another person can do none of it, by ID or by list |
| Passwords are stored as Argon2id hashes and authenticator secrets are encrypted | no mode | `ee/auth/src/password/password.test.ts` | carries its parameters and its own salt, and verifies that password alone |
| Passwords are stored as Argon2id hashes and authenticator secrets are encrypted | no mode | `ee/auth/src/authenticator/authenticator.test.ts` | opens with its key and context, and holds no copy of the secret |
| Passwords are stored as Argon2id hashes and authenticator secrets are encrypted | user-based | `services/api/src/identity/redeem.integration.test.ts` | then makes one account, once, with no session |
| No password, code, token or cookie is in a row or a log line | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | is no password, code, challenge or session token in any row or log line |
| The password step answers the same whoever is named | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | answers every name alike, and counts only the wrong password of an account that can sign in |
| The password step answers the same whoever is named | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | verifies one password whoever is named |
| A change of credentials ends a sign-in in progress | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | spends no code of credentials that changed since the password step |
| A change of credentials ends a sign-in in progress | user-based | `services/api/src/identity/account-refusal.integration.test.ts` | stays refused for a password step taken before a disable and an enable |
| A change of credentials ends a sign-in in progress | user-based | `services/api/src/identity/password-change.integration.test.ts` | signs in with the new password alone, and ends a sign-in begun before |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | goes from an invite to the person |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | user-based | `services/api/src/identity/local-sign-in.integration.test.ts` | is no password, code, challenge or session token in any row or log line |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | user-based | `services/api/src/identity/sessions.integration.test.ts` | ends that session alone, clears both cookies and records it once |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | user-based | `services/api/src/identity/sessions.integration.test.ts` | changes nothing until the request shows the proof |
| A link token travels in the fragment and no page sends a referrer | no mode | `services/api/src/identity/request-checks.test.ts` | are on every answer, errors, web files and unknown paths included |
| A link token travels in the fragment and no page sends a referrer | user-based | `services/api/src/identity/invite.integration.test.ts` | stores one invite with the hash of its token, records it and prints the link once |
| The last active Administrator stays | SSO | `services/api/src/identity/account-service.integration.test.ts` | keeps one of two disabled at the same moment |
| The last active Administrator stays | user-based | `services/api/src/identity/account-commands.integration.test.ts` | acts on the account the acceptance made when that is first |
| An installation keeps the identity mode of its first start | both | `services/api/src/identity/start.integration.test.ts` | from the first start on, and the same mode starts again |
| An installation keeps the identity mode of its first start | both | `services/api/src/identity/start.integration.test.ts` | with both named and changes no record |
| An installation keeps the identity mode of its first start | SSO | `services/api/src/identity/start.integration.test.ts` | refused at the start of the server, prints that one message and no address or password |
| An installation keeps the identity mode of its first start | both | `services/api/src/identity/start.integration.test.ts` | lets only the server whose mode is stored listen when two start at once on an empty database |
| With no identity mode the application behaves as without sign-in | no mode | `services/api/src/identity/sessions.integration.test.ts` | with no mode mounts no sign-out, adds no header and no task |
| An installation without sign-in keeps its work through an upgrade | no mode | `services/api/src/identity/start.integration.test.ts` | keeps the saved work of a database an earlier release set up, started with no mode |
| Failed authenticator codes count toward a lockout | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | by wrong passwords and wrong codes together, once, and says so to no one |
| Failed authenticator codes count toward a lockout | user-based | `services/api/src/identity/password-change.integration.test.ts` | locks the account at the failure that is one too many, wrong passwords and codes together, and then checks nothing |
| A restart clears request counts and keeps a lockout | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | starts again after a restart, which also ends a sign-in in progress |
| A restart clears request counts and keeps a lockout | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | by wrong passwords and wrong codes together, once, and says so to no one |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | by wrong passwords and wrong codes together, once, and says so to no one |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | holds one name to its limit, in any case, whether or not anybody has it |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | holds one address to its limit, whatever it says it forwards for |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | counts the clients behind a trusted proxy apart |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | says it is busy once everybody together reaches the limit, and records none of it |
| Lockout and request limits, read through trusted proxies only | user-based | `services/api/src/identity/sign-in-throttling.integration.test.ts` | holds a name and everybody to their limits also behind a trusted proxy |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-menu.spec.ts` | shows who is signed in, opens the menu above the block by keyboard and returns focus on Escape |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | signs in with the keyboard and opens the address that was asked for, keeping no secret |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | takes a pasted code, is walked with Tab, and shows nothing typed when the browser goes back to it |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | says to wait after a limit on the name, that sign-in is unavailable after the limit on everyone, and neither for a wrong code |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-invite.spec.ts` | joins from the link with the keyboard, asking for two things and keeping no secret |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-invite.spec.ts` | says what to fix after a wrong code and a common password, and gives a new key after a setup that timed out |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-invite.spec.ts` | shows only that the invite is over, or how to go on, and offers another try when it cannot be opened |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-invite.spec.ts` | keeps what was typed where a new setup cannot be read, and takes a truncated, overlong or unknown link as over |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-recovery.spec.ts` | resets the password from the link with the keyboard, asking for two things and keeping no secret |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-recovery.spec.ts` | replaces the authenticator from the link with the keyboard, keeping no secret |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-recovery.spec.ts` | says what to fix after a wrong code and a common password |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-recovery.spec.ts` | says a wrong current password under its field and gives a new key after a setup that timed out |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-recovery.spec.ts` | shows only that the link is over, or how to go on, and offers another try when it cannot be opened |
| A link token travels in the fragment and no page sends a referrer | user-based | `tools/ux/tests/identity-recovery.spec.ts` | resets the password from the link with the keyboard, asking for two things and keeping no secret |
| A recovery link works once and expires | user-based | `services/api/src/identity/recovery.integration.test.ts` | replaces the password once, ends every session and starts none, and is recorded |
| A recovery link works once and expires | user-based | `services/api/src/identity/recovery.integration.test.ts` | is a dead link when |
| A recovery link works once and expires | user-based | `services/api/src/identity/recovery.integration.test.ts` | cannot be finished when its link is |
| A recovery link works once and expires | user-based | `services/api/src/identity/recovery-link.integration.test.ts` | is printed once and stored as a hash for 72 hours |
| A recovery needs the other factor | user-based | `services/api/src/identity/recovery.integration.test.ts` | counts a wrong or used code and keeps the link, until the account locks |
| A recovery needs the other factor | user-based | `services/api/src/identity/recovery.integration.test.ts` | counts a wrong current password and keeps the link, until the account locks |
| An authenticator code is accepted once | user-based | `services/api/src/identity/recovery.integration.test.ts` | counts a wrong or used code and keeps the link, until the account locks |
| Failed authenticator codes count toward a lockout | user-based | `services/api/src/identity/recovery.integration.test.ts` | counts a wrong or used code and keeps the link, until the account locks |
| A change of credentials ends a sign-in in progress | user-based | `services/api/src/identity/recovery.integration.test.ts` | replaces the password once, ends every session and starts none, and is recorded |
| A change of credentials ends a sign-in in progress | user-based | `services/api/src/identity/recovery-link.integration.test.ts` | refuses a login challenge made before it |
| Every identity screen is usable by keyboard at laptop size | user-based | `tools/ux/tests/identity-password.spec.ts` | changes the password by keyboard, signs the other device out and keeps this one signed in |
| A disabled single sign-on account gets no session from a valid provider response | SSO | `services/api/src/identity/real-sessions.integration.test.ts` | gets no session from a valid response of the provider, stays disabled and records no successful sign-in |
| Every route refuses a request with no session | both | `services/api/src/identity/real-sessions.integration.test.ts` | is mounted as the contract has it, and refuses a request with no session, reading and changing nothing |
| Every route refuses a request with no session | both | `services/api/src/identity/real-sessions.integration.test.ts` | refuses insecure transport first, then a missing or dead session whatever its origin, and only then a navigation from elsewhere, reading and renewing nothing |
| Every route refuses a request with no session | both | `services/api/src/identity/real-sessions.integration.test.ts` | refuses a name that is not its own before the session, over cleartext on this machine |
| Every route refuses a disabled person and a person with no role, signed in for real | both | `services/api/src/identity/real-sessions.integration.test.ts` | refuses the session of a person disabled since they signed in, reading and changing nothing |
| Every route refuses a disabled person and a person with no role, signed in for real | both | `services/api/src/identity/real-sessions.integration.test.ts` | refuses a person with no role, but for their own facts, which name no source, and sign-out |
| One person reaches nothing of another’s private work | both | `services/api/src/identity/private-work.integration.test.ts` | is reached by neither of them for the other, by identifier or by list, and stays as it was |
| One person reaches nothing of another’s private work | both | `services/api/src/identity/private-work.integration.test.ts` | includes a shared pattern the other may read, run and copy, and not change |
| The break-glass account signs in with a password and an authenticator code | SSO | `services/api/src/identity/break-glass.integration.test.ts` | opens a session with no provider running, records it with the address, and the session is like any other |
| An authenticator code is accepted once | SSO | `services/api/src/identity/break-glass.integration.test.ts` | accepts an authenticator code once |
| The break-glass account is the only local sign-in with single sign-on, is never locked and is audited | SSO | `services/api/src/identity/break-glass.integration.test.ts` | answers every other name as it answers an unknown one, at the same cost, and records them without an address |
| The break-glass account is the only local sign-in with single sign-on, is never locked and is audited | SSO | `services/api/src/identity/break-glass.integration.test.ts` | never locks the account: after many failures the right password and code sign in |
| The break-glass account is the only local sign-in with single sign-on, is never locked and is audited | SSO | `services/api/src/identity/break-glass.integration.test.ts` | opens a session with no provider running, records it with the address, and the session is like any other |
| Lockout and request limits, read through trusted proxies only | SSO | `services/api/src/identity/break-glass.integration.test.ts` | admits one password step from an address in ten seconds, whatever the name, and no more limit but the total |
| Lockout and request limits, read through trusted proxies only | SSO | `services/api/src/identity/break-glass.integration.test.ts` | refuses %s on both routes, before the limit and every other check, recording no address |
| The break-glass account is throttled, limited to allowed addresses and alerts | SSO | `services/api/src/identity/break-glass.integration.test.ts` | admits one password step from an address in ten seconds, whatever the name, and no more limit but the total |
| The break-glass account is throttled, limited to allowed addresses and alerts | SSO | `services/api/src/identity/break-glass.integration.test.ts` | refuses %s on both routes, before the limit and every other check, recording no address |
| The break-glass account is throttled, limited to allowed addresses and alerts | SSO | `services/api/src/identity/break-glass.integration.test.ts` | comes once at the fifth failure in a quarter of an hour, unknown names counted, and again only after it |
| A change of credentials ends a sign-in in progress | SSO | `services/api/src/identity/break-glass.integration.test.ts` | keeps the account and its name, and leaves the old password, code, session and challenge dead |
| Passwords are stored as Argon2id hashes and authenticator secrets are encrypted | SSO | `services/api/src/identity/break-glass.integration.test.ts` | asks for a name, a password and a code of the key it shows, then stores one Administrator with its event |
| A new installation signs in its first person | user-based | `services/api/src/identity/install.integration.test.ts` | in %s mode signs in its first person, and /v1/me answers them |
| A new installation signs in its first person | SSO | `services/api/src/identity/install.integration.test.ts` | in %s mode signs in its first person, and /v1/me answers them |
| The break-glass account signs in with a password and an authenticator code | SSO | `services/api/src/identity/install.integration.test.ts` | in single sign-on mode signs in the break-glass account its command made, with the provider stopped |
| A restart refuses an earlier sign-in challenge | user-based | `services/api/src/identity/restart.integration.test.ts` | refuses a sign-in challenge, starts the request counts at zero and keeps a lockout |
| A restart clears request counts and keeps a lockout | user-based | `services/api/src/identity/restart.integration.test.ts` | refuses a sign-in challenge, starts the request counts at zero and keeps a lockout |
| No secret of any flow is in a log, an audit event or a table | user-based | `services/api/src/identity/secrets.integration.test.ts` | is no password, code, key, link, session, challenge or proof in any log line, audit event, diagnostic or table |
| No secret of any flow is in a log, an audit event or a table | SSO | `services/api/src/identity/secrets.integration.test.ts` | is no client secret, state, nonce, verifier, session token, key, password or code in any log line, audit event, diagnostic or table |
| No password, code, token or cookie is in a row or a log line | SSO | `services/api/src/identity/secrets.integration.test.ts` | is no client secret, state, nonce, verifier, session token, key, password or code in any log line, audit event, diagnostic or table |
| Single sign-on maps the provider’s groups to roles | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | is, for %s, %s |
| Single sign-on maps the provider’s groups to roles | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | is read from the configured claim |
| Single sign-on maps the provider’s groups to roles | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | is recorded when it changes, and not when it stays |
| Single sign-on maps the provider’s groups to roles | SSO | `ee/auth/src/sso/role.test.ts` | is read from the configured claim alone |
| Single sign-on maps the provider’s groups to roles | SSO | `ee/auth/src/sso/role.test.ts` | is none when no group is mapped to a role |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | refuses an ID token with the fault %s |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | refuses a callback without the cookie of its browser, or with another’s, and leaves the sign-in usable |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | uses a state once, also when two callbacks come at once |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | knows nothing of a sign-in after ten minutes |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `ee/auth/src/sso/provider.test.ts` | is not built where the setting is the address of the metadata and names another issuer than it |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `ee/auth/src/sso/provider.test.ts` | refuses one %s |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | signs in a new person with no role, who may see themselves and sign out and nothing else |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | SSO | `ee/auth/src/sessions/token.test.ts` | is stored as its SHA-256 |
| The session token is only in the cookie, stored hashed and revocable, and every change needs its proof | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | changes nothing for a person signed in through the provider until the request shows the proof of the session |
| Single sign-on checks issuer, audience, nonce, signature, state and lifetime | SSO | `services/api/src/identity/sso-sign-in.integration.test.ts` | refuses a callback with %s |

## Screens

Each screen or state names the browser test that completes it with the keyboard alone at 1440 and 1280 wide. The check of this register reads the spec: its file is in the list of specs that run at both widths, and the test calls `expectInsideViewport` (nothing is cut off) and `expectFocusVisible` (the focus outline of the tokens is drawn). A screen of the plan that is not here is in the table after this one.

| Screen | Mode | File | Test |
|---|---|---|---|
| The sign-in page, its password and code steps | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | signs in with the keyboard and opens the address that was asked for |
| The sign-in page after a wrong code, and when sign-in is unavailable | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | returns to the password step with one message after a wrong code |
| The sign-in page after a limit on the name or on everyone | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | says to wait after a limit on the name |
| The sign-in page after a session ended | user-based | `tools/ux/tests/identity-session-ended.spec.ts` | says that a session revoked during work has ended |
| The sign-in page of single sign-on | SSO | `tools/ux/tests/identity-sso.spec.ts` | sends a signed-out person to the provider by keyboard |
| The single sign-on notices of a return that did not complete, timed out or found it busy | SSO | `tools/ux/tests/identity-sso.spec.ts` | says what the return from the provider said |
| The signed-in state of a person with no role | SSO | `tools/ux/tests/identity-sso.spec.ts` | shows a person with no role who they are |
| The sign-in page after a session ended, with single sign-on | SSO | `tools/ux/tests/identity-sso.spec.ts` | says on this page that a session ended while working |
| The invite page and its account-ready state | user-based | `tools/ux/tests/identity-invite.spec.ts` | joins from the link with the keyboard |
| The invite page, its refusals of a code and a common password | user-based | `tools/ux/tests/identity-invite.spec.ts` | says what to fix after a wrong code and a common password |
| The invite page where the invite is over or cannot be opened | user-based | `tools/ux/tests/identity-invite.spec.ts` | shows only that the invite is over |
| The reset-password page | user-based | `tools/ux/tests/identity-recovery.spec.ts` | resets the password from the link with the keyboard |
| The reset-authenticator page | user-based | `tools/ux/tests/identity-recovery.spec.ts` | replaces the authenticator from the link with the keyboard |
| The recovery pages, their refusals of a code and a common password | user-based | `tools/ux/tests/identity-recovery.spec.ts` | says what to fix after a wrong code and a common password |
| The recovery pages where the link is over or cannot be opened | user-based | `tools/ux/tests/identity-recovery.spec.ts` | shows only that the link is over |
| The identity menu | user-based | `tools/ux/tests/identity-menu.spec.ts` | shows who is signed in, opens the menu above the block by keyboard |
| The identity menu, with single sign-on | SSO | `tools/ux/tests/identity-menu.spec.ts` | with single sign-on, ends the session first |
| The change-password dialog and its Account entry | user-based | `tools/ux/tests/identity-password.spec.ts` | offers Account above Sign out and opens the dialog by keyboard |
| The change-password dialog, with the password changed | user-based | `tools/ux/tests/identity-password.spec.ts` | changes the password by keyboard |
| The change-password dialog, under a refused field | user-based | `tools/ux/tests/identity-password.spec.ts` | says under its field what was refused |
| The change-password dialog, with a refusal above the fields | user-based | `tools/ux/tests/identity-password.spec.ts` | above the fields and stays signed in |
| The reset-authenticator page, its refusal of the current password and its new key | user-based | `tools/ux/tests/identity-recovery.spec.ts` | says a wrong current password under its field |
| The sign-in page while who is signed in cannot be told | user-based | `tools/ux/tests/identity-sign-in.spec.ts` | asks for nothing but who is there while that cannot be told |
| The identity menu on the workspace rail | user-based | `tools/ux/tests/identity-menu.spec.ts` | opens the menu on the workspace rail by keyboard |
| The identity menu after a sign-out that did not work | user-based | `tools/ux/tests/identity-menu.spec.ts` | says that a sign-out did not work |
| The break-glass sign-in page, its password step | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | at its address, with its warning and no way to single sign-on |
| The break-glass sign-in page, its code step | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | goes to the code step of |
| The identity menu of the break-glass account | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | signs in with a code, opens the application, and the menu offers Account and Sign out |
| The break-glass sign-in page after a sign-out | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | signs out to its own page and never asks the identity provider |
| The break-glass sign-in page after a session ended | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | says that a session revoked during work has ended, at its own page |
| The break-glass sign-in page after a failed sign-in | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | says that sign-in failed, for a wrong code |
| The break-glass sign-in page asking to wait at the password step | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | asks to wait a few seconds between the password and Continue |
| The break-glass sign-in page asking to wait at the code step | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | asks to wait a few seconds under the code |
| The break-glass sign-in page when sign-in is unavailable | SSO | `tools/ux/tests/identity-break-glass.spec.ts` | says that sign-in is unavailable when the server is busy |
| The change-password dialog, with the line for a change too soon after the last | SSO | `tools/ux/tests/identity-password.spec.ts` | says a change too soon after the last above the fields |
| The Investigations list of a signed-in person | user-based | `tools/ux/tests/identity-investigations.spec.ts` | lists the person’s own work with each owner’s whole name, and opens a row by keyboard |
| The Investigations list of a signed-in person with no investigation | user-based | `tools/ux/tests/identity-investigations.spec.ts` | shows the panel of a signed-in ${role} with no investigation |
| The Investigations list after a person’s last grant was removed | user-based | `tools/ux/tests/identity-investigations.spec.ts` | says that no source is granted to a signed-in ${role} whose last grant was removed while the page was open |
| The Investigations list of everyone, in oversight | user-based | `tools/ux/tests/identity-oversight.spec.ts` | lists everyone’s work, marked, and opens a row by keyboard as a read-only workspace with its locks |
| Another person’s investigation open read-only in oversight | user-based | `tools/ux/tests/identity-oversight.spec.ts` | lists everyone’s work, marked, and opens a row by keyboard as a read-only workspace with its locks |
| The refusal of an oversight open whose source is no longer granted | user-based | `tools/ux/tests/identity-oversight.spec.ts` | says that the source of a row is no longer granted, and goes back to the list read again |

## Pending screens

| Screen | Mode | Missing |
|---|---|---|

## Run once per epic

Runs that need more than CI has. Each row names the run that was made: a date, the commit and each image the run used. The run against a real identity provider is `pnpm test:identity:keycloak` (needs Docker and `openssl`); the two paths in a real browser are `pnpm test:identity:paths` (needs Docker and the browser of `pnpm test:ux`).

| Case | Mode | File | Test | Recorded run |
|---|---|---|---|---|
| Single sign-on works against an independent identity provider | SSO | `services/api/src/identity/real-provider.keycloak.test.ts` | ends the session here, then at the provider, which returns to the sign-in page | 2026-12-15, commit 7d2f47e8d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Single sign-on works with a provider whose certificate a private authority signed, once the authority is named in `NODE_EXTRA_CA_CERTS`, and is refused without it | SSO | `services/api/src/identity/private-ca.keycloak.test.ts` | signs a person in when the application is started with the authority named in NODE_EXTRA_CA_CERTS | 2026-12-15, commit 7d2f47e8d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Single sign-on works with a provider whose certificate a private authority signed, once the authority is named in `NODE_EXTRA_CA_CERTS`, and is refused without it | SSO | `services/api/src/identity/private-ca.keycloak.test.ts` | refuses a sign-in with the error of the product, and stays up, when the application is started without it | 2026-12-15, commit 7d2f47e8d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Sign-in and sign-out work in a real browser against the real application | user-based | `services/api/src/identity/identity.paths.test.ts` | takes a person invited by the host command from the link to the workspace, and out again | 2027-01-01, commit 71403c28d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Sign-in and sign-out work in a real browser against the real application | user-based | `services/api/src/identity/identity.paths.test.ts` | shows a person with no grant that they have no source, and signs them out from there | 2027-01-01, commit 71403c28d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Sign-in and sign-out work in a real browser against the real application | SSO | `services/api/src/identity/identity.paths.test.ts` | takes a person of a mapped group to the workspace and out through the provider’s end-session page | 2027-01-01, commit 71403c28d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |
| Sign-in and sign-out work in a real browser against the real application | SSO | `services/api/src/identity/identity.paths.test.ts` | shows a person of no mapped group the no-access state and nothing else | 2027-01-01, commit 71403c28d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15 |

`pnpm test:identity:paths` runs more than the four cases above, and all ten of its tests passed on 2027-01-01, commit 71403c28d, images quay.io/keycloak/keycloak:26.8.2, postgres:16.15. The other six: the console is closed to an Administrator who is made one no longer, and to Investigators and Viewers (user-based and SSO), and to the local workspace user where nobody signs in; a signed link followed while signed out arrives at its address after sign-in (user-based and SSO); and a removed grant is said on an application that was already open (user-based).

## Pending

| Case | Mode | Missing |
|---|---|---|
