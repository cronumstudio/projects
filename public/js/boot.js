/**
 * Projects on its own page: the whole document is its, with its own service worker (/sw.js on
 * its own, /projects/sw.js as a module of a host; in Cronum Work, the host's one worker at /
 * instead, with this one retired, suite-core worker.js), the keyboard fitted and the iPhone's canvas
 * checked by the kit. Inside Cronum Work's one-document shell, the shell mounts Projects itself
 * (main.js mount) and has the page's worker and keyboard for every window once; nobody checks the
 * canvas there.
 */
import { mount } from './main.js';
import { registerWorker } from '../suite/worker.js';
import { fitToKeyboard } from '../suite/keyboard.js';
import { markCroppedCanvas } from '../suite/app-start.js';

// On a phone the keyboard covers the lower part of the screen and the browser slides the whole
// view up to keep the field in sight: the bar and the task's head slid out of reach, and a
// sheet's buttons stayed under the keyboard. The kit fits them to the part it leaves (keyboard.js).
fitToKeyboard();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // At the app's base: /sw.js on its own (its URL and scope never change), and
    // /projects/sw.js, with the scope /projects/, as a module of a host; in Cronum Work, the
    // host's one worker at / instead, with this one retired (suite-core worker.js).
    registerWorker();
  });
}

/* ------------------------------ the iPhone canvas ------------------------- */

// Installed on an iPhone, iOS draws less of the screen than it has and fills the rest with the
// document's background: the kit checks it and marks it on the document, and the stylesheet decides
// (`data-canvas="cropped"`). Checked again whenever the phone is turned.
window.addEventListener('resize', markCroppedCanvas);
markCroppedCanvas();

mount(document.body);
