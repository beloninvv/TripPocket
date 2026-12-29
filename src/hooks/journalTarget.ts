import { createContext, type RefObject } from 'react';

export type SavedEntry = { id: string; spentAt: number };

// One-shot jump within the mounted wallet. Keep the date and record ID out
// of the URL, browser history and server logs.
export const JournalTarget = createContext<RefObject<SavedEntry | null> | null>(null);
