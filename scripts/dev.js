/**
 * Start for developing on the PC, without Docker.
 *
 *   npm run dev
 *
 * It exists for one concrete reason: `data/` can be the SAME folder a container
 * mounts, perhaps over a network share. Starting the server here against
 * `data/` while that container is running would open the same SQLite file from
 * two processes, one of them possibly over the network — which is a known way
 * to corrupt the database.
 *
 * That is why the development server writes to `data-dev/`, which is shared
 * with nobody and is ignored by git. It can be deleted at any time:
 * on the next start it is created again, with the admin user below.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

process.env.DATA_DIR ??= path.join(root, 'data-dev');
process.env.PORT ??= '3457';
process.env.ADMIN_USER ??= 'admin';
process.env.ADMIN_PASSWORD ??= 'desarrollo';
process.env.BASE_URL ??= `http://localhost:${process.env.PORT}`;
process.env.SECURE_COOKIES ??= 'false';

console.log(`[dev] data in ${process.env.DATA_DIR}`);
console.log(`[dev] user "${process.env.ADMIN_USER}", password "${process.env.ADMIN_PASSWORD}"`);

await import('../server/index.js');
