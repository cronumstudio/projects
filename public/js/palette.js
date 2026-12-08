/**
 * The colours offered for a project: the kit's palette, the same as in every module
 * (suite/palette.js), without those that come close to the app's
 * magenta (the accent) or to the colours that already mean a state: amber at risk, violet
 * blocked. Teal goes first, the colour a project gets when none is given (server/api.js).
 * A project keeps the colour it has: one not offered any more is still shown, first, in the
 * dialog (modals.js).
 *
 * It goes in its own module, without DOM, so that the smoke test can check it.
 */
import { KIT_COLORS } from '../suite/palette.js';

/** The kit's colours a project isn't offered: brown (amber), pink and plum (magenta), violet and indigo (blocked). */
export const LEFT_OUT = ['brown', 'pink', 'plum', 'violet', 'indigo'];

const offered = KIT_COLORS.filter((c) => !LEFT_OUT.includes(c.name)).map((c) => c.hex);
const teal = KIT_COLORS.find((c) => c.name === 'teal').hex;

/** The hexes offered, teal first. */
export const COLORS = [teal, ...offered.filter((c) => c !== teal)];
