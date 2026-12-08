/**
 * Each kind of file the import reads, from the File the person chose to what the page shows next:
 * a converted project (mspdi.js, gan.js) or, for a spreadsheet, its table, whose columns the
 * person matches before it is converted (sheet.js, mapping.js). The same in the Worker
 * (convert-worker.js) and, in a browser without module Workers, on the page.
 */
export const CONVERTERS = {
  'ms-project': async (file, options) => (await import('./mspdi.js')).convertMspdi(await file.text(), options),
  ganttproject: async (file, options) => (await import('./gan.js')).convertGan(await file.text(), options),
  spreadsheet: async (file) => (await import('./sheet.js')).readTable(new Uint8Array(await file.arrayBuffer()), file.name),
};
