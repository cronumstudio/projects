/**
 * What a host's admin "Usage" tab asks of Projects (createModule().metrics): what people made
 * by day and a few figures, counted only, never anything anyone wrote. Read-only and
 * synchronous, in a fixed number of statements however many accounts there are.
 *
 * The words are here, in the five languages of the interface, because the host picks the
 * administrator's language and falls back to English; each line is marked i18n-exempt for the
 * check of texts written on the server.
 */
import { all, get } from './db.js';
import { FINISHED } from './store.js';

const WORDS = {
  made: { en: 'Tasks created', es: 'Tareas creadas', fr: 'Tâches créées', de: 'Aufgaben erstellt', it: 'Attività create' }, // i18n-exempt: the admin's language is picked by the host
  projectsCreated: { en: 'Projects created', es: 'Proyectos creados', fr: 'Projets créés', de: 'Projekte erstellt', it: 'Progetti creati' }, // i18n-exempt: the admin's language is picked by the host
  projectsFinished: { en: 'Projects finished', es: 'Proyectos terminados', fr: 'Projets terminés', de: 'Projekte abgeschlossen', it: 'Progetti conclusi' }, // i18n-exempt: the admin's language is picked by the host
  people: { en: 'People with a project', es: 'Personas con algún proyecto', fr: 'Personnes avec un projet', de: 'Personen mit einem Projekt', it: 'Persone con un progetto' }, // i18n-exempt: the admin's language is picked by the host
  shared: { en: 'Shared projects', es: 'Proyectos compartidos', fr: 'Projets partagés', de: 'Geteilte Projekte', it: 'Progetti condivisi' }, // i18n-exempt: the admin's language is picked by the host
  dependencies: { en: 'Dependencies between tasks', es: 'Dependencias entre tareas', fr: 'Dépendances entre tâches', de: 'Abhängigkeiten zwischen Aufgaben', it: 'Dipendenze tra attività' }, // i18n-exempt: the admin's language is picked by the host
  period: { en: 'since the first week shown', es: 'desde la primera semana mostrada', fr: 'depuis la première semaine affichée', de: 'seit der ersten angezeigten Woche', it: 'dalla prima settimana mostrata' }, // i18n-exempt: the admin's language is picked by the host
  now: { en: 'right now', es: 'ahora mismo', fr: 'en ce moment', de: 'aktuell', it: 'in questo momento' }, // i18n-exempt: the admin's language is picked by the host
};

/** SQLite's own timestamps have a space, the newer ones a T: compared as ISO either way. */
const ISO = (column) => `replace(${column}, ' ', 'T')`;

/**
 * @param {{ since: string, excluded?: number[], lang?: string }} options
 *   `since`: ISO date-time of the first week shown; `excluded`: user ids to leave out of
 *   everything (test accounts and administrators). `lang` is the host's to pick words with.
 */
export function metrics({ since, excluded = [] } = {}) {
  const out = JSON.stringify(excluded);
  const notOut = (column) => `${column} NOT IN (SELECT value FROM json_each(?))`;

  // Tasks created, by whoever made them (the project's owner when nobody remembers: an account
  // that went), by UTC day. The ones thrown away count: they were made.
  const rows = all(
    `SELECT COALESCE(t.created_by, p.owner_id) AS user_id, substr(t.created_at, 1, 10) AS day, COUNT(*) AS count
       FROM projects_tasks t JOIN projects_projects p ON p.id = t.project_id
      WHERE ${ISO('t.created_at')} >= ? AND ${notOut('COALESCE(t.created_by, p.owner_id)')}
      GROUP BY user_id, day ORDER BY day, user_id`, since, out,
  ).map(({ user_id, day, count }) => ({ user_id, day, count }));

  // The projects: made and finished in the period, and whose they are now (the ones in the
  // trash are no longer anyone's).
  const projects = get(
    `SELECT COUNT(CASE WHEN ${ISO('created_at')} >= ? THEN 1 END) AS created,
            COUNT(CASE WHEN status IN (${FINISHED.map((s) => `'${s}'`).join(', ')}) AND ${ISO('finished_at')} >= ? THEN 1 END) AS finished,
            COUNT(DISTINCT CASE WHEN deleted_at IS NULL THEN owner_id END) AS people
       FROM projects_projects WHERE ${notOut('owner_id')}`, since, since, out,
  );

  // Shared: more than one person in the team (the owner has a row of their own there).
  const shared = get(
    `SELECT COUNT(*) AS n FROM (
       SELECT m.project_id FROM project_members m JOIN projects_projects p ON p.id = m.project_id
        WHERE p.deleted_at IS NULL AND ${notOut('p.owner_id')} AND ${notOut('m.user_id')}
        GROUP BY m.project_id HAVING COUNT(*) > 1)`, out, out,
  );

  const dependencies = get(
    `SELECT COUNT(*) AS n FROM dependencies d JOIN projects_projects p ON p.id = d.project_id
      WHERE d.deleted_at IS NULL AND ${ISO('d.created_at')} >= ? AND ${notOut('p.owner_id')}`, since, out,
  );

  return {
    made: { label: WORDS.made, rows },
    figures: [
      { label: WORDS.projectsCreated, value: projects.created, hint: WORDS.period },
      { label: WORDS.projectsFinished, value: projects.finished, hint: WORDS.period },
      { label: WORDS.people, value: projects.people, hint: WORDS.now },
      { label: WORDS.shared, value: shared.n, hint: WORDS.now },
      { label: WORDS.dependencies, value: dependencies.n, hint: WORDS.period },
    ],
  };
}
