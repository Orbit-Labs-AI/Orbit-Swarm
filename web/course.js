/**
 * Where a moment of the record stands in the band: time runs evenly up to REED, the place where the record ends now. VIEW is {now, reed, rate, isNear, laneAt, slots}: now is a second of the
 * record, rate says how many pixels a second has, and each of slots is {y, pitch, alpha}. From near everybody has a lane, laneAt says how many lanes from the middle it runs; otherwise
 * he stands at his place in the bundle. The same lines stand once more in loom.js, for the graphics card.
 */
export const along = (view, second) => view.reed - view.rate * (view.now - second);
export const secondAt = (view, x) => view.now - (view.reed - x) / view.rate;
/** The height of somebody whose PLACE in the bundle of SLOT is known, and his LANE. */
export const across = ({ slots, isNear, laneAt }, slot, place, lane = 0) => slots[slot].y + (isNear ? laneAt[lane] : place) * slots[slot].pitch;
