/**
 * What Settings shows of Projects under Your AI, and where its website is: the same on its own and
 * in Cronum Work, where every module's are listed together. The page passes these to the kit
 * (settings.js) and server/module.js declares them to the host.
 *
 * The instruction to paste into the assistant's own instructions, a key of the catalogs. It names
 * Projects, not its tools: each tool's description already says when it is used, and Cronum
 * Work's four modules' instructions together have to fit in the 1,500 characters ChatGPT keeps
 * (the smoke test checks it in every language).
 *
 * Under it, in Cronum Work and on its own, what to say to the assistant (STANDING_MORE).
 */
const EXAMPLES = ['newProject', 'morning', 'status', 'blocked', 'delay', 'agent'];

export const STANDING = 'settings.standing.text';

const ASK = [
  'settings.standing.examplesTitle',
  ...EXAMPLES.map((k) => [`settings.standing.examples.${k}`, `settings.standing.examples.${k}Ask`]),
];

export const STANDING_MORE = Object.freeze([...ASK]);

export const SITE = 'https://cronumstudio.com/work/projects/';
