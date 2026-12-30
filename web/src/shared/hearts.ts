// Health is hearts, on the phones and over every mech on the TV. The shield stays what it is on the cards: a block.
const SHAPE = 'M16 28.5C5.5 20.6 2 15.8 2 10.6 2 6.2 5.3 3 9.3 3c2.8 0 5.3 1.5 6.7 4 1.4-2.5 3.9-4 6.7-4 4 0 7.3 3.2 7.3 7.6 0 5.2-3.5 10-14 17.9z';
const CRACK = 'M17 7l-4 6 6 3-5 5 2.5 6';
const FULL = `<svg viewBox="0 0 32 31" aria-hidden="true"><path d="${SHAPE}" fill="currentColor"/><path d="M8 8.5c1-1.6 2.6-2.2 4-2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".75"/></svg>`;
const LOST = `<svg viewBox="0 0 32 31" aria-hidden="true"><path d="${SHAPE}" fill="#0a0e15" fill-opacity=".8" stroke="currentColor" stroke-width="2.6"/><path d="${CRACK}" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
/** A mech that is down: the heart in two halves, and a flat line through it. */
export const BROKEN_HEART = `<svg viewBox="0 0 96 72" aria-hidden="true"><g fill="currentColor"><path d="M45 14c-3-5-8-8-14-8C22 6 15 13 15 22c0 11 8 21 28 37l3-13-9-9 10-8z"/><path d="M52 15c3-5 8-9 14-9 9 0 16 7 16 16 0 11-9 22-33 40l4-15-9-9 11-9z" transform="rotate(7 60 40)"/></g><path d="M0 40h26l4-5 4 9 3-4h59" fill="none" stroke="#fff" stroke-width="3"/></svg>`;

/** `n` of `max` hearts; the ones between `n` and `old` have only just gone. */
export const heartsHtml = (n: number, max: number, old = n) => Array.from({ length: max }, (_, i) => `<i class="${i < n ? 'on' : i < old ? 'lost' : ''}">${i < n ? FULL : LOST}</i>`).join('');
/** The heart inside a line of text; the selector keeps phones from turning it into an emoji. */
export const HEART = '♥\uFE0E';
