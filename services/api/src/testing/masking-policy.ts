import { communityDecision } from '@neburyx/contracts';
import type { PolicyProvider } from '../seams/seams.js';

/** A policy that allows everything and masks the `pii` properties of what is read while `on` answers true. */
export const maskingPolicy = (on: () => boolean = () => true): PolicyProvider => ({
  authorizeSource: () => Promise.resolve({ allowed: true }),
  decidePerson: () => Promise.resolve({ ...communityDecision(), maskSensitive: on() }),
});
