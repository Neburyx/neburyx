/** @public the tests of services/api run the commands and the service through these, by package name through dist, which knip cannot follow */
export { accountSubcommands } from './accounts/account-commands.js';
/** @public the same */
export { createAccountService } from './accounts/account-service.js';
/** @public the same */
export { lockSignInName } from './accounts/sign-in-name.js';
export { createIdentityExtension } from './identity.js';
