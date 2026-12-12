import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readOriginal } from '../../knowledge/index.mjs';

export async function openStore(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'hub.sqlite'), { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS browser_sites (
      project_id TEXT PRIMARY KEY REFERENCES projects(id), document TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analyst_decisions (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, document TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );
    CREATE TABLE IF NOT EXISTS tester_notes (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, version INTEGER NOT NULL,
      document TEXT NOT NULL, PRIMARY KEY (project_id, id, version)
    );
    CREATE TABLE IF NOT EXISTS runs (project_id TEXT NOT NULL REFERENCES projects(id),
      id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY (project_id, id));
    CREATE TABLE IF NOT EXISTS reruns (project_id TEXT NOT NULL REFERENCES projects(id),
      id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY (project_id, id));
  `);
  const lock = new DatabaseSync(join(directory, 'instance.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    db.close();
    throw new Error('Another QA Hub is using this data folder.', { cause: error });
  }
  const sql = (text) => db.prepare(text);
  const parse = (row) => row ? JSON.parse(row.document) : null;
  const parseAll = (rows) => rows.map(parse);
  const projectRoot = (projectId) => join(directory, 'projects', projectId);
  const artifactDir = (projectId, runId) => join(projectRoot(projectId), 'runs', runId, 'artifacts');
  const insertRun = run => sql('INSERT INTO runs (project_id, id, document) VALUES (?, ?, ?)')
    .run(run.projectId, run.id, JSON.stringify(run));
  const replaceRerun = group => sql('UPDATE reruns SET document = ? WHERE project_id = ? AND id = ?')
    .run(JSON.stringify(group), group.projectId, group.id);

  return {
    close() {
      db.close();
      lock.close();
    },
    projectRoot,
    artifactDir,
    async saveOriginal(projectId, digest, bytes) {
      const folder = join(projectRoot(projectId), 'originals');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const target = join(folder, digest);
      try {
        await readOriginal(projectRoot(projectId), { sha256: digest });
        return;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const temp = join(folder, randomUUID());
      try {
        const handle = await open(temp, 'wx', 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temp, target);
        // libuv uses FlushFileBuffers on Windows, which requires a writable handle.
        // Windows uses the flushed file and rename without the Unix directory flush.
        if (process.platform !== 'win32') {
          const parent = await open(folder, 'r');
          try {
            await parent.sync();
          } finally {
            await parent.close();
          }
        }
      } finally {
        await rm(temp, { force: true });
      }
    },
    projects() {
      return parseAll(sql('SELECT document FROM projects ORDER BY rowid DESC').all());
    },
    project(id) {
      return parse(sql('SELECT document FROM projects WHERE id = ?').get(id));
    },
    insertProject(project) {
      sql('INSERT INTO projects (id, document) VALUES (?, ?)').run(project.id, JSON.stringify(project));
    },
    insertSampleProject(project, site) {
      db.exec('BEGIN');
      try {
        sql('INSERT INTO projects (id, document) VALUES (?, ?)').run(project.id, JSON.stringify(project));
        sql('INSERT INTO browser_sites (project_id, document) VALUES (?, ?)').run(project.id, JSON.stringify(site));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    replaceProject(project) {
      sql('UPDATE projects SET document = ? WHERE id = ?').run(JSON.stringify(project), project.id);
    },
    browserSite(projectId) {
      return parse(sql('SELECT document FROM browser_sites WHERE project_id = ?').get(projectId));
    },
    saveBrowserSite(projectId, site) {
      if (!site) return sql('DELETE FROM browser_sites WHERE project_id = ?').run(projectId);
      sql(`INSERT INTO browser_sites (project_id, document) VALUES (?, ?)
        ON CONFLICT(project_id) DO UPDATE SET document = excluded.document`).run(projectId, JSON.stringify(site));
    },
    runs(projectId) {
      return parseAll(sql('SELECT document FROM runs WHERE project_id = ? ORDER BY rowid DESC').all(projectId));
    },
    possibleUnknownWrites(projectId) {
      return parseAll(sql(`SELECT document FROM runs WHERE project_id = ?
        AND instr(document, 'effect_unknown') > 0`).all(projectId));
    },
    noteRuns(projectId) {
      // Read receipts and reviewed bindings, without reloading every saved
      // browser observation, source excerpt or execution history into JS.
      return parseAll(sql(`SELECT json_object(
        'id', id, 'rerun', json_extract(document, '$.rerun.mode') IS 'frozen',
        'confirmation', json_object('noteRefs', json_extract(document, '$.confirmation.noteRefs')),
        'research', (SELECT json_group_array(json_object('id', t.value ->> '$.id',
          'noteRefs', t.value -> '$.noteRefs', 'inherited', t.value ->> '$.inherited',
          'calls', t.value -> '$.result.calls')) FROM json_each(document, '$.research') t
          WHERE t.value -> '$.noteRefs' IS NOT NULL),
        'designReview', json_extract(document, '$.designReview.result.calls'),
        'execution', json_extract(document, '$.execution.result.calls'),
        'executionReview', json_object('dispatched', json_extract(document, '$.executionReview.dispatched'),
          'checks', json_extract(document, '$.executionReview.result.data.checks'))
      ) AS document FROM runs WHERE project_id = ? AND instr(document, '"noteRefs":[') > 0
      ORDER BY rowid DESC`).all(projectId)).map(row => ({ ...row, rerun: row.rerun ? { mode: 'frozen' } : null }));
    },
    run(projectId, id) {
      return parse(sql('SELECT document FROM runs WHERE project_id = ? AND id = ?').get(projectId, id));
    },
    insertRun,
    replaceRun(run) {
      sql('UPDATE runs SET document = ? WHERE project_id = ? AND id = ?').run(JSON.stringify(run), run.projectId, run.id);
    },
    reruns(projectId) {
      return parseAll(sql('SELECT document FROM reruns WHERE project_id = ? ORDER BY rowid DESC').all(projectId));
    },
    rerun(projectId, id) {
      return parse(sql('SELECT document FROM reruns WHERE project_id = ? AND id = ?').get(projectId, id));
    },
    insertRerun(group) {
      sql('INSERT INTO reruns (project_id, id, document) VALUES (?, ?, ?)')
        .run(group.projectId, group.id, JSON.stringify(group));
    },
    replaceRerun,
    insertRerunChild(group, run) {
      db.exec('BEGIN IMMEDIATE');
      try {
        insertRun(run);
        replaceRerun(group);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    decisions(projectId) {
      return parseAll(sql('SELECT document FROM analyst_decisions WHERE project_id = ? ORDER BY rowid DESC').all(projectId));
    },
    decision(projectId, id) {
      return parse(sql('SELECT document FROM analyst_decisions WHERE project_id = ? AND id = ?').get(projectId, id));
    },
    insertDecision(projectId, decision) {
      sql('INSERT INTO analyst_decisions (project_id, id, document) VALUES (?, ?, ?)')
        .run(projectId, decision.id, JSON.stringify(decision));
    },
    replaceDecision(projectId, decision) {
      sql('UPDATE analyst_decisions SET document = ? WHERE project_id = ? AND id = ?')
        .run(JSON.stringify(decision), projectId, decision.id);
    },
    noteVersions(projectId, id) {
      return parseAll(id === undefined
        ? sql('SELECT document FROM tester_notes WHERE project_id = ? ORDER BY rowid').all(projectId)
        : sql('SELECT document FROM tester_notes WHERE project_id = ? AND id = ? ORDER BY version').all(projectId, id));
    },
    appendNote(note) {
      sql('INSERT INTO tester_notes (project_id, id, version, document) VALUES (?, ?, ?, ?)')
        .run(note.projectId, note.id, note.version, JSON.stringify(note));
    },
    insertCaseFamily(study, cases) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const insert = sql('INSERT INTO runs (project_id, id, document) VALUES (?, ?, ?)');
        for (const child of cases) insert.run(study.projectId, child.id, JSON.stringify(child));
        sql('UPDATE runs SET document = ? WHERE project_id = ? AND id = ?')
          .run(JSON.stringify(study), study.projectId, study.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async readArtifact(projectId, runId, relativePath) {
      if (!/^browser\/[\w-]+(?:\.[\w-]+)+$/u.test(relativePath)) throw new Error('The evidence path could not be read.');
      return readFile(join(artifactDir(projectId, runId), relativePath));
    },
  };
}
