import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { isEmergencyAccount, signInPathOf } from '../session/sign-in-path.js';
import { IdentityMenu } from './identity-menu.js';
import { ROLE_NAMES, signedInPerson } from './person.js';
import { answeredData, retainedFailure, useShellData } from './shell-data.js';

export function IdentityBlock() {
  const { me, organization, reloadMe } = useShellData();
  const failure = retainedFailure(me);
  const answered = answeredData(me);
  const person = signedInPerson(answered);
  return (
    <section aria-label="Identity">
      {failure !== undefined ? (
        <FailureBox failure={failure} retry={{ name: RETRY_NAMES.account, run: reloadMe }} />
      ) : answered === undefined ? (
        <p role="status">Loading</p>
      ) : person === undefined ? (
        <p>Local workspace</p>
      ) : (
        <IdentityMenu principalId={person.id} atProvider={answered.identityMode === 'sso' && !isEmergencyAccount(answered)} signInPath={signInPathOf(answered)} localAccount={person.localAccount === true} side="above" className="identity-button">
          <span className="identity-name">{person.displayName}</span>
          {person.role === null ? null : <span>{ROLE_NAMES[person.role]}</span>}
          {organization === undefined ? null : <span>{organization}</span>}
        </IdentityMenu>
      )}
    </section>
  );
}
