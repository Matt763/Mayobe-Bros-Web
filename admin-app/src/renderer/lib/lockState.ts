// Whether the app is locked, in a module of its own so a component can read it without pulling in the whole app state.
import { writable } from 'svelte/store';

export const locked = writable(false);
