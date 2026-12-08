/**
 * The app's version.
 *
 * It lives here and not in package.json because `server/` is one of the folders
 * the container reads mounted from the project, while package.json stays the
 * one the image carried inside: otherwise the app would announce forever the
 * version of the day it was built, however many restarts it got.
 *
 * When raising it, change it in package.json too — a test checks that both
 * match, so it can't be forgotten silently.
 */
export const APP_VERSION = '0.148.2';
