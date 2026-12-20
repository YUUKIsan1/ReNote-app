import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDump } from '../scripts/security-db.mjs';

test('CI column-version identifiers vary per DB without hiding schema or permissions', () => {
  const before = 'CREATE TABLE public.tasks (id bigint NOT NULL);\nALTER TABLE ONLY public.tasks ALTER COLUMN id SET (pg_attver=40335112);\nALTER TABLE ONLY public.channels ALTER COLUMN "position" SET (pg_attver=40510104);\n';
  const after = before.replace('40335112', '43638168').replace('40510104', '42254480');
  assert.equal(normalizeDump(before), normalizeDump(after));
  for (const changed of [
    after.replace('bigint', 'integer'),
    after.replace('NOT NULL', ''),
    after + 'ALTER TABLE public.tasks DISABLE ROW LEVEL SECURITY;\n',
    after + 'GRANT SELECT ON public.tasks TO anon;\n',
    after + 'ALTER TABLE public.tasks ALTER COLUMN id SET DEFAULT 9;\n',
    after.replace('pg_attver=43638168', 'n_distinct=43638168'),
  ]) assert.notEqual(normalizeDump(before), normalizeDump(changed));
});
