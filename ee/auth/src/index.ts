/** @public the tests of services/api run the commands and the service through these, by package name through dist, which knip cannot follow */
export { accountServiceOpener, accountSubcommands } from './accounts/account-commands.js';
/** @public the same */
export { createAccountService, type SignInNames } from './accounts/account-service.js';
export { createIdentityExtension } from './identity.js';
