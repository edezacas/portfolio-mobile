import { createContext, use } from 'react';

/** Whether the user is hiding what the portfolio is worth, to show the screen to someone. */
export const AmountsHidden = createContext(false);

/** For an amount or a number of shares, already formatted: while hidden, not even its length or its sign is seen. */
export function useMask(): (text: string) => string {
  const hidden = use(AmountsHidden);
  return (text) => (hidden ? text.replace(/[+-]?\d[\d.,]*/, '••••') : text);
}
