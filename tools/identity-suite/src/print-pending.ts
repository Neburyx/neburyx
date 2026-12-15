import { readRegister } from './register.ts';

const { pending, oncePerEpic, pendingScreens = [] } = readRegister();
const lines = [`\nIdentity cases not proved yet (${pending.length}):`, ...pending.map(({ name, mode, missing }) => `  [${mode}] ${name}: missing ${missing}`)];
if (pendingScreens.length > 0) lines.push(`\nIdentity screens not proved yet (${pendingScreens.length}):`, ...pendingScreens.map(({ name, mode, missing }) => `  [${mode}] ${name}: missing ${missing}`));
if (oncePerEpic.length > 0) lines.push(`\nProved by a run made once, not by this command (${oncePerEpic.length}):`, ...oncePerEpic.map(({ name, run }) => `  ${name}: ${run}`));
process.stdout.write(`${lines.join('\n')}\n`);
