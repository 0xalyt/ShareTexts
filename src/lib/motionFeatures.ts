// Loaded only after the first render through LazyMotion. Keeping the feature
// bundle out of the entry is what lets the first paint stay small while the
// interface keeps Motion's full animation, gesture and layout behavior.
export { domMax as default, animate } from 'motion/react';
