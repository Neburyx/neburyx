/**
 * A look at the person to be made inside a store's write. A store answers every failure with its own fixed error, so a refusal of the look is kept here, for the caller to throw as it was.
 */
export function writeLook(look: () => Promise<unknown> | undefined): { readonly beforeWrite: () => Promise<void>; readonly throwRefusal: () => void } {
  let refused: { readonly error: unknown } | undefined;
  return {
    beforeWrite: async () => {
      try {
        await look();
      } catch (error) {
        refused = { error };
        throw error;
      }
    },
    throwRefusal: () => {
      if (refused !== undefined) throw refused.error;
    },
  };
}
