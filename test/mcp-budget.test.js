/**
 * What Projects's tools cost every conversation: `tools/list` goes whole into the assistant's
 * context on most clients (claude.ai, ChatGPT), each time. Each long parameter description is said
 * in full once and by its first sentence after (suite-core mcp-kit.js, trimRepeats), and this
 * fails when the list grows past its budget: a new tool or a longer description is then a
 * decision, with the budget raised in the same change, not an accident.
 *
 * And the list is the same wherever it is served: on its own (/mcp, createApp) and in Cronum
 * Work's host (suite-core host.js hostMcp, which takes the module's tools as they are and puts
 * `projects_` before their names).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the module opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'projects-budget-'));
const { createModule } = await import('../server/module.js');
const { hostMcp } = await import('../server/suite/host.js');
const { toolsListSize, trimRepeats } = await import('../server/suite/mcp-kit.js');

// The characters of tools/list in 0.70.0 (12 987, from 13 854 before trimRepeats), and in 0.90.0 the
// ceilings on every text and list a tool takes (13 761: test/mcp-limits.test.js); 12 760 in 0.98.2, with shorter
// texts so that Cronum Work's whole list fits in 45 500; 13 358 with share_project (about 600, the
// least it says: Work's whole list has to stay under 55 000); with a little room for a fix.
const BUDGET = 13_700;

const { mcp } = createModule();

test('tools/list stays within its budget', () => {
  const size = toolsListSize(mcp.tools);
  assert.ok(size <= BUDGET, `tools/list takes ${size} characters, over the budget of ${BUDGET}: shorten what was added, or raise BUDGET on purpose`);
});

test('each long parameter description is said in full only once', () => {
  assert.equal(toolsListSize(trimRepeats(mcp.tools)), toolsListSize(mcp.tools));
});

test("Cronum Work's host announces the same tools, with the module's prefix", () => {
  const host = hostMcp({ modules: [{ mount: 'projects', parts: { mcp } }] });
  const announced = (t) => ({ description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });
  const own = host.tools.filter((t) => t.module === 'projects');
  assert.deepEqual(own.map((t) => t.name), mcp.tools.map((t) => `projects_${t.name}`));
  assert.deepEqual(own.map(announced), mcp.tools.map(announced));
});

// Editing a project or a task writes over what it had: the directories (ChatGPT's) flag it if it is
// not destructive. Idempotent all the same: the same values twice leave it as it was.
test('update_project and update_task are destructive, so clients ask before they run them', () => {
  for (const name of ['update_project', 'update_task']) {
    const t = mcp.tools.find((x) => x.name === name);
    assert.deepEqual({ ...t.annotations },
      { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, name);
  }
});
