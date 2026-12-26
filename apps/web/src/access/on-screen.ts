import { createContext, useContext } from 'react';

/** Whether what is drawn here is on screen: a view left for another stays mounted and hidden, and what it holds is then shown again when it comes back. */
const OnScreen = createContext(true);

export const OnScreenProvider = OnScreen.Provider;

export const useOnScreen = (): boolean => useContext(OnScreen);
