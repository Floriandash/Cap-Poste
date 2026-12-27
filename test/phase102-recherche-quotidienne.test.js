import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seededCtx } from './helpers.js';
import * as S from '../src/search-schedule.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cand-sched-'));
const fakeExec = (calls, replies = {}) => (cmd, args = [], opts = {}) => {
  calls.push({ cmd, args, input: opts.input });
  const key = `${cmd} ${args.join(' ')}`;
  for (const [k, v] of Object.entries(replies)) if (key.startsWith(k)) return { code: 0, stdout: '', stderr: '', ...v };
  return { code: 0, stdout: '', stderr: '' };
};

test('réglage : 9 h activé par défaut, heure validée, relu depuis le fichier', () => {
  const dir = tmp();
  assert.deepEqual(S.loadSchedule(dir), { enabled: true, time: '09:00' });
  S.saveSchedule(dir, { enabled: false, time: '07:30' });
  assert.deepEqual(S.loadSchedule(dir), { enabled: false, time: '07:30' });
  assert.throws(() => S.saveSchedule(dir, { enabled: true, time: '25:00' }), /Heure invalide/);
  fs.writeFileSync(path.join(dir, 'search-schedule.json'), '{ pas du json');
  assert.equal(S.loadSchedule(dir).time, '09:00', 'fichier abîmé : valeurs par défaut');
});

test('rattrapage : seulement si l’heure est passée, activé et sans recherche aujourd’hui', async () => {
  const ctx = await seededCtx({});
  const at = (h, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
  const on = { enabled: true, time: '09:00' };
  assert.equal(S.catchUpDue(ctx.db, on, at(8, 59)), false, 'avant l’heure');
  assert.equal(S.catchUpDue(ctx.db, on, at(9, 0)), true);
  assert.equal(S.catchUpDue(ctx.db, { ...on, enabled: false }, at(15)), false, 'désactivé');
  ctx.db.prepare('INSERT INTO search_runs (started_at) VALUES (?)').run(at(9, 1).toISOString());
  assert.equal(S.catchUpDue(ctx.db, on, at(15)), false, 'déjà cherché aujourd’hui (appli, terminal ou tâche système)');
  ctx.db.prepare('DELETE FROM search_runs').run();
  ctx.db.prepare('INSERT INTO search_runs (started_at) VALUES (?)').run(new Date(Date.now() - 2 * 86400_000).toISOString());
  assert.equal(S.catchUpDue(ctx.db, on, at(15)), true, 'une recherche d’avant-hier ne compte pas');
});

test('surveillance : lance une fois, jamais pendant une recherche', async () => {
  const ctx = await seededCtx({});
  let runs = 0; let busy = true;
  const w = S.startSearchSchedule(ctx, { run: () => { runs++; return Promise.resolve(); }, busy: () => busy, now: () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; }, firstDelayMs: 1e9, everyMs: 1e9 });
  try {
    ctx.config.dataDir = tmp();
    assert.equal(w.check(), false);
    busy = false;
    assert.equal(w.check(), true);
    assert.equal(runs, 1);
  } finally { w.stop(); }
});

test('Windows : XML avec réveil et rattrapage, installé via schtasks sans droits administrateur', () => {
  const x = S.windowsTaskXml({ time: '09:00', node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\c\\src\\cli\\search.js', cwd: 'C:\\c' });
  for (const t of ['<WakeToRun>true</WakeToRun>', '<StartWhenAvailable>true</StartWhenAvailable>', '<RunLevel>LeastPrivilege</RunLevel>', '2026-01-01T09:00:00', 'search.js']) assert.ok(x.includes(t), t);
  assert.ok(!x.includes('daily.js'), 'jamais le traitement quotidien (envois automatiques)');
  const calls = []; const dataDir = tmp();
  S.installTask({ platform: 'win32', repo: 'C:\\c', dataDir, time: '09:00', exec: fakeExec(calls) });
  assert.deepEqual([calls[0].cmd, calls[0].args.slice(0, 3)], ['schtasks', ['/Create', '/TN', S.TASK_NAME]]);
  assert.ok(calls[0].args.includes('/XML'));
  assert.equal(S.taskState({ platform: 'win32', exec: fakeExec([]) }).installed, true);
  assert.equal(S.taskState({ platform: 'win32', exec: fakeExec([], { schtasks: { code: 1 } }) }).installed, false);
  S.removeTask({ platform: 'win32', exec: fakeExec(calls) });
  assert.equal(calls.at(-1).args[0], '/Delete');
});

test('macOS : LaunchAgent écrit, aucune commande administrateur', () => {
  const home = tmp(); const calls = [];
  const r = S.installTask({ platform: 'darwin', home, repo: '/r', dataDir: tmp(), time: '09:00', node: '/usr/bin/node', exec: fakeExec(calls) });
  const plist = fs.readFileSync(path.join(home, 'Library/LaunchAgents', `${S.MAC_LABEL}.plist`), 'utf8');
  assert.match(plist, /<key>Hour<\/key><integer>9<\/integer>/);
  assert.match(plist, /src\/cli\/search\.js/);
  assert.equal(r.kind, 'launchd');
  assert.ok(!calls.some((c) => c.cmd === 'sudo' || c.cmd === 'pmset' || c.args.includes('pmset')), 'aucune commande administrateur exécutée');
  assert.equal(S.taskState({ platform: 'darwin', home, time: '09:00', exec: fakeExec([], { pmset: { stdout: 'No scheduled events' } }) }).wake, 'none');
  assert.equal(S.taskState({ platform: 'darwin', home, time: '09:00', exec: fakeExec([], { pmset: { stdout: 'wakeorpoweron at 8:59' } }) }).wake, 'yes');
  S.removeTask({ platform: 'darwin', home, exec: fakeExec([]) });
  assert.equal(fs.existsSync(path.join(home, 'Library/LaunchAgents', `${S.MAC_LABEL}.plist`)), false);
});

test('Linux : minuteur systemd persistant ; repli cron ; aucune commande administrateur', () => {
  const home = tmp(); const calls = [];
  const r = S.installTask({ platform: 'linux', home, repo: '/r', dataDir: tmp(), time: '09:00', node: '/usr/bin/node', exec: fakeExec(calls) });
  const timer = fs.readFileSync(path.join(home, '.config/systemd/user', `${S.LINUX_UNIT}.timer`), 'utf8');
  assert.match(timer, /OnCalendar=\*-\*-\* 09:00:00/);
  assert.match(timer, /Persistent=true/);
  assert.equal(r.kind, 'systemd');
  assert.ok(!calls.some((c) => c.cmd === 'sudo' || c.cmd === 'rtcwake'));
  assert.equal(S.taskState({ platform: 'linux', home, exec: fakeExec([]) }).installed, true);
  S.removeTask({ platform: 'linux', home, exec: fakeExec([]) });
  assert.equal(S.taskState({ platform: 'linux', home, exec: fakeExec([], { crontab: { stdout: '' } }) }).installed, false);
  // sans systemd : cron, en conservant les lignes existantes
  const cronCalls = [];
  S.installTask({ platform: 'linux', home: tmp(), repo: '/r', dataDir: tmp(), time: '07:05', node: '/usr/bin/node', exec: fakeExec(cronCalls, { 'systemctl --user --version': { code: 1 }, 'crontab -l': { stdout: '0 1 * * * ma-sauvegarde\n' } }) });
  const written = cronCalls.find((c) => c.cmd === 'crontab' && c.args[0] === '-').input;
  assert.match(written, /ma-sauvegarde/);
  assert.match(written, /^5 7 \* \* \* cd '\/r'/m);
});

test('page : réglage, confirmation obligatoire, installation avec exécution simulée, retrait', async () => {
  const ctx = await seededCtx({});
  ctx.config.dataDir = tmp();
  const calls = []; const home = tmp();
  ctx.scheduleSystem = { platform: 'linux', home, exec: fakeExec(calls) };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  try {
    assert.match(await get('/reglages'), /href="\/planification"/);
    const page = await get('/planification');
    assert.match(page, /Recherche quotidienne/);
    assert.match(page, /value="09:00"/);
    assert.match(page, /non installée/);
    assert.equal((await post('/planification/installer', { confirme: 'on' }, false)).status, 403);
    await post('/planification/installer', {});
    assert.equal(calls.some((c) => c.args.includes('enable')), false, 'sans confirmation : rien n’est installé');
    await post('/planification/enregistrer', { enabled: 'on', time: '08:15' });
    assert.equal(S.loadSchedule(ctx.config.dataDir).time, '08:15');
    await post('/planification/enregistrer', { time: 'tard' });
    assert.equal(S.loadSchedule(ctx.config.dataDir).time, '08:15', 'heure invalide refusée');
    await post('/planification/installer', { confirme: 'on' });
    assert.ok(calls.some((c) => c.cmd === 'systemctl' && c.args.includes('enable')));
    const after = await get('/planification');
    assert.match(after, /installée/);
    assert.doesNotMatch(after, /rtcwake|sudo /);
    await post('/planification/retirer', {});
    assert.equal(fs.existsSync(path.join(home, '.config/systemd/user', `${S.LINUX_UNIT}.timer`)), false);
  } finally { srv.server.close(); }
});
