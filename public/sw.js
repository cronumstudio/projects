/* Service worker: the suite's (web kit, suite/sw-core.js), which Projects' own
   became. It keeps the application shell for opening without a network, and
   never caches data (/api, /mcp, /auth, /version…): the kit says why for each.
   The kit's files (suite/…) join the shell by themselves.

   When `version` goes up, the previous cache is wiped whole on activating.
   v5: the names in English, and the interface languages (i18n.js and the
   catalogs) joined the shell.
   v6: the suite's web kit: its frame, sign-in, Settings and this worker.
   v7: t() and the language are the kit's (suite/i18n.js).
   v9: every path relative to the worker, so the same file serves Projects on
   its own (/) and as a module of a host (/projects/); the kit adds its
   base.js. (v8 was the plans'.)
   v10: the kit's links.js, the Linked row of a task in Cronum Work.
   v11: copy.js, what the device keeps to draw the app at once.
   v14: the theme before the first paint is the kit's (suite/theme.js, which
   joins the shell with the rest of the kit); js/theme.js is gone.
   v15: the page starts at js/boot.js, and js/place.js says where Projects is
   (the page, or a window of Cronum Work's one-document shell).
   v16: js/images.js is gone: the photo code is the kit's (suite/images.js).
   v17: buttons, fields, chips, swatches, round checks, avatars, group
   headings and empty views are the kit's (kit.css), and css/styles.css
   names the kit's variables.
   v18: js/sync.js and js/offline-model.js, the changes made without a signal.
   v19: js/fresh.js, the copy kept up to date while Projects is not on screen.
   v20: js/croc.js, the way into Croc from a task's details in Cronum Work.
   v21: views.js, the copy offered before a project is deleted, at the module's own path.
   v22: js/board.js and js/board-model.js, a project's board.
   v23: js/push-prompt.js, the offer to turn notices on, on entering.
   A project's public page (shared.html, js/shared-page.js, css/shared.css) is
   never in the shell: it is for visitors without the app, its navigation goes
   to the network like any page, and its data (/api/public/…) is never kept, so
   a page turned off stops showing at once. */

importScripts('suite/sw-core.js');

suiteWorker({
  version: 'projects-v23',
  shell: [
    './',
    'index.html',
    'css/styles.css',
    'js/boot.js',
    'js/main.js',
    'js/place.js',
    // The version this copy is: the new-version notice compares it with the server's.
    'js/app-version.js',
    // The texts: without them (and the catalog below) the app would start showing keys.
    'js/api.js',
    'js/store.js',
    'js/copy.js',
    'js/sync.js',
    'js/fresh.js',
    'js/offline-model.js',
    'js/util.js',
    'js/frame.js',
    'js/push-prompt.js',
    'js/settings.js',
    'js/standing.js',
    'js/views.js',
    'js/croc.js',
    'js/modals.js',
    'js/palette.js',
    'js/labels.js',
    'js/gantt.js',
    'js/gantt-model.js',
    'js/dashboard.js',
    'js/board.js',
    'js/board-model.js',
    'js/charts.js',
    'js/overview.js',
    'js/row-drag.js',
    'js/tree-model.js',
    'js/attachments.js',
    // The base language, which every other one falls back to key by key. The
    // server serves every catalog already merged (the suite's texts with
    // Projects' over them).
    'i18n/en.json',
    'manifest.webmanifest',
    // Versioned, the same as in the HTML and the manifest: a new URL is what
    // makes Cloudflare, the browser and the installed app let go of the old icon.
    'icons/favicon.svg?v=2',
    'icons/favicon-32.png?v=2',
    'icons/favicon.png?v=2',
    'icons/icon-192.png?v=2',
    'icons/icon-512.png?v=2',
    'icons/badge-96.png?v=2',
  ],
  // The other interface languages: switching to one offline is a nicety, so a
  // failure fetching them must not fail the install.
  optional: ['i18n/es.json', 'i18n/fr.json', 'i18n/de.json', 'i18n/it.json'],
  // The server writes each notice in the language of whoever receives it, and
  // says where tapping it goes (`url`: its project, its task), which the kit
  // puts under the worker's scope. These paths, relative to the worker too, are
  // read where it is: /icons/… and / on its own, /projects/icons/… and
  // /projects/ in a host.
  push: {
    title: 'Projects',
    icon: 'icons/icon-192.png?v=2',
    // Android only uses the alpha channel: the bare glyph, not the whole square.
    badge: 'icons/badge-96.png?v=2',
    url: './',
  },
});
