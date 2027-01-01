/**
 * RECHERCHE QUOTIDIENNE (9 h par défaut), en arrière-plan, sans action de l'utilisateur.
 *  1. Rattrapage dans l'application (toujours actif) : si l'heure est passée et qu'aucune recherche n'a eu lieu aujourd'hui, on la lance.
 *  2. Tâche du système (installée seulement sur demande confirmée) : lance `src/cli/search.js`, c'est-à-dire UNIQUEMENT la recherche,
 *     jamais `daily` (qui peut envoyer des candidatures automatiques). Réveille l'appareil en veille là où le système le permet.
 * Rien n'exige les droits administrateur.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

export const TASK_NAME = 'Candidature - recherche quotidienne';
export const MAC_LABEL = 'fr.candidature.recherche';
export const LINUX_UNIT = 'candidature-recherche';
const CRON_MARK = '# Candidature recherche quotidienne';
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DEFAULT_SCHEDULE = { enabled: true, time: '09:00' };

// ─────────────────────────── réglage (data/search-schedule.json) ───────────────────────────

const file = (dataDir) => path.join(dataDir, 'search-schedule.json');

export function loadSchedule(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
    return { enabled: j.enabled !== false, time: TIME.test(j.time) ? j.time : DEFAULT_SCHEDULE.time };
  } catch {
    return { ...DEFAULT_SCHEDULE };
  }
}

export function saveSchedule(dataDir, { enabled, time }) {
  if (!TIME.test(String(time ?? ''))) throw new Error('Heure invalide (format HH:MM, par exemple 09:00).');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file(dataDir), `${JSON.stringify({ enabled: Boolean(enabled), time }, null, 2)}\n`);
  return { enabled: Boolean(enabled), time };
}

// ─────────────────────────── rattrapage dans l'application ───────────────────────────

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Une recherche a-t-elle déjà démarré aujourd'hui (jour local), par l'application, le terminal ou la tâche du système ? */
export function searchedToday(db, now = new Date()) {
  const today = localDay(now);
  return db.prepare('SELECT started_at FROM search_runs ORDER BY id DESC LIMIT 5').all().some((r) => localDay(new Date(r.started_at)) === today);
}

/** L'heure du jour est-elle passée sans recherche ? (réglage actif uniquement) */
export function catchUpDue(db, schedule, now = new Date()) {
  if (!schedule.enabled) return false;
  const [h, m] = schedule.time.split(':').map(Number);
  const due = new Date(now); due.setHours(h, m, 0, 0);
  return now >= due && !searchedToday(db, now);
}

/**
 * Surveillance d'une minute dans l'interface : lance `run()` (la recherche en arrière-plan) quand c'est dû.
 * Jamais pendant une autre recherche (`busy()`), jamais deux fois le même jour (le démarrage est inscrit dans search_runs).
 */
export function startSearchSchedule(ctx, { run, busy = () => false, now = () => new Date(), firstDelayMs = 30_000, everyMs = 60_000 } = {}) {
  let first = null; let every = null; let launching = false;
  const check = () => {
    if (launching || busy()) return false;
    if (ctx.config.search && !ctx.config.search.searchKeywords?.length) return false; // installation neuve : aucun métier choisi, rien à chercher
    try {
      if (!catchUpDue(ctx.db, loadSchedule(ctx.config.dataDir), now())) return false;
      launching = true;
      ctx.logger?.log({ source: 'schedule', action: 'search.catchup', result: 'recherche quotidienne lancée (rattrapage)' });
      Promise.resolve(run()).catch((e) => ctx.logger?.log({ source: 'schedule', action: 'search.catchup', result: 'échec', error: e })).finally(() => { launching = false; });
      return true;
    } catch (e) {
      ctx.logger?.log({ source: 'schedule', action: 'search.catchup', result: 'échec du contrôle', error: e });
      return false;
    }
  };
  first = setTimeout(check, firstDelayMs); first.unref?.();
  every = setInterval(check, everyMs); every.unref?.();
  return { check, stop: () => { clearTimeout(first); clearInterval(every); } };
}

// ─────────────────────────── tâche du système : générateurs (purs) ───────────────────────────

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const [HH, MM] = [(t) => t.split(':')[0], (t) => t.split(':')[1]];

/** Une minute avant l'heure de recherche, pour laisser l'appareil se réveiller. */
export function minusMinute(time) {
  const total = (Number(HH(time)) * 60 + Number(MM(time)) + 1439) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function windowsTaskXml({ time, node, script, cwd }) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Candidature : recherche quotidienne d'offres (aucune candidature n'est envoyée).</Description></RegistrationInfo>
  <Triggers><CalendarTrigger><StartBoundary>2026-01-01T${time}:00</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger></Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <WakeToRun>true</WakeToRun>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(node)}</Command><Arguments>"${xml(script)}"</Arguments><WorkingDirectory>${xml(cwd)}</WorkingDirectory></Exec></Actions>
</Task>
`;
}

export function macPlist({ time, node, script, cwd, logFile }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${MAC_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(script)}</string></array>
  <key>WorkingDirectory</key><string>${xml(cwd)}</string>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${Number(HH(time))}</integer><key>Minute</key><integer>${Number(MM(time))}</integer></dict>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict></plist>
`;
}

export function systemdUnits({ time, node, script, cwd }) {
  return {
    service: `[Unit]\nDescription=Candidature : recherche quotidienne d'offres (aucune candidature n'est envoyée)\n\n[Service]\nType=oneshot\nWorkingDirectory=${cwd}\nExecStart=${node} ${script}\n`,
    timer: `[Unit]\nDescription=Candidature : recherche quotidienne à ${time}\n\n[Timer]\nOnCalendar=*-*-* ${time}:00\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`,
  };
}

export const cronLine = ({ time, node, script, cwd }) => `${Number(MM(time))} ${Number(HH(time))} * * * cd ${sh(cwd)} && ${sh(node)} ${sh(script)} >/dev/null 2>&1 ${CRON_MARK}`;

// ─────────────────────────── installation, retrait, état ───────────────────────────

const defaultExec = (cmd, args = [], opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input: opts.input, timeout: 30_000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? String(r.error.message) : '') };
};

function paths(platform, home) {
  return {
    plist: path.join(home, 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`),
    unitDir: path.join(home, '.config', 'systemd', 'user'),
  };
}

/**
 * @param {{ platform?: string, home?: string, node?: string, repo: string, dataDir: string, exec?: Function, time: string }} o
 */
export function installTask(o) {
  const platform = o.platform ?? process.platform;
  const home = o.home ?? os.homedir();
  const exec = o.exec ?? defaultExec;
  if (!TIME.test(o.time)) throw new Error('Heure invalide (format HH:MM).');
  const spec = { time: o.time, node: o.node ?? process.execPath, script: path.join(o.repo, 'src', 'cli', 'search.js'), cwd: o.repo };
  const p = paths(platform, home);
  if (platform === 'win32') {
    const tmp = path.join(o.dataDir, 'candidature-task.xml');
    fs.mkdirSync(o.dataDir, { recursive: true });
    fs.writeFileSync(tmp, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(windowsTaskXml(spec), 'utf16le')]));
    const r = exec('schtasks', ['/Create', '/TN', TASK_NAME, '/XML', tmp, '/F']);
    fs.rmSync(tmp, { force: true });
    if (r.code !== 0) throw new Error(`Le Planificateur de tâches a refusé la tâche : ${r.stderr || r.stdout}`.trim());
    return { kind: 'windows' };
  }
  if (platform === 'darwin') {
    fs.mkdirSync(path.dirname(p.plist), { recursive: true });
    fs.mkdirSync(o.dataDir, { recursive: true });
    fs.writeFileSync(p.plist, macPlist({ ...spec, logFile: path.join(o.dataDir, 'search-schedule.log') }));
    const uid = process.getuid?.() ?? 501;
    exec('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`]);
    const r = exec('launchctl', ['bootstrap', `gui/${uid}`, p.plist]);
    if (r.code !== 0) throw new Error(`launchctl a refusé la tâche : ${r.stderr || r.stdout}`.trim());
    return { kind: 'launchd' };
  }
  const hasSystemd = exec('systemctl', ['--user', '--version']).code === 0;
  if (hasSystemd) {
    const u = systemdUnits(spec);
    fs.mkdirSync(p.unitDir, { recursive: true });
    fs.writeFileSync(path.join(p.unitDir, `${LINUX_UNIT}.service`), u.service);
    fs.writeFileSync(path.join(p.unitDir, `${LINUX_UNIT}.timer`), u.timer);
    exec('systemctl', ['--user', 'daemon-reload']);
    const r = exec('systemctl', ['--user', 'enable', '--now', `${LINUX_UNIT}.timer`]);
    if (r.code !== 0) throw new Error(`systemd a refusé le minuteur : ${r.stderr || r.stdout}`.trim());
    return { kind: 'systemd' };
  }
  const cur = exec('crontab', ['-l']);
  const kept = (cur.code === 0 ? cur.stdout : '').split('\n').filter((l) => l && !l.includes(CRON_MARK));
  const r = exec('crontab', ['-'], { input: `${[...kept, cronLine(spec)].join('\n')}\n` });
  if (r.code !== 0) throw new Error(`cron a refusé la tâche : ${r.stderr || r.stdout}`.trim());
  return { kind: 'cron' };
}

export function removeTask(o = {}) {
  const platform = o.platform ?? process.platform;
  const home = o.home ?? os.homedir();
  const exec = o.exec ?? defaultExec;
  const p = paths(platform, home);
  if (platform === 'win32') { exec('schtasks', ['/Delete', '/TN', TASK_NAME, '/F']); return; }
  if (platform === 'darwin') {
    exec('launchctl', ['bootout', `gui/${process.getuid?.() ?? 501}/${MAC_LABEL}`]);
    fs.rmSync(p.plist, { force: true });
    return;
  }
  exec('systemctl', ['--user', 'disable', '--now', `${LINUX_UNIT}.timer`]);
  fs.rmSync(path.join(p.unitDir, `${LINUX_UNIT}.timer`), { force: true });
  fs.rmSync(path.join(p.unitDir, `${LINUX_UNIT}.service`), { force: true });
  exec('systemctl', ['--user', 'daemon-reload']);
  const cur = exec('crontab', ['-l']);
  if (cur.code === 0 && cur.stdout.includes(CRON_MARK)) exec('crontab', ['-'], { input: `${cur.stdout.split('\n').filter((l) => l && !l.includes(CRON_MARK)).join('\n')}\n` });
}

/** État honnête : tâche présente ? réveil de la veille assuré, à autoriser, ou dépendant d'un réglage ? */
export function taskState(o = {}) {
  const platform = o.platform ?? process.platform;
  const home = o.home ?? os.homedir();
  const exec = o.exec ?? defaultExec;
  const p = paths(platform, home);
  if (platform === 'win32') {
    const installed = exec('schtasks', ['/Query', '/TN', TASK_NAME]).code === 0;
    return { platform, installed, wake: installed ? 'setting' : 'none', wakeNote: 'Windows réveille l’ordinateur si « Autoriser les minuteurs de réveil » est activé (Options d’alimentation, Paramètres avancés, Veille).' };
  }
  if (platform === 'darwin') {
    const installed = fs.existsSync(p.plist);
    const sched = installed ? exec('pmset', ['-g', 'sched']).stdout : '';
    const wakes = /wake/i.test(sched);
    return { platform, installed, wake: wakes ? 'yes' : 'none', wakeNote: wakes ? 'Réveil programmé.' : 'Si le Mac est en veille à l’heure dite, la recherche a lieu à son réveil.' };
  }
  const timer = fs.existsSync(path.join(p.unitDir, `${LINUX_UNIT}.timer`));
  const cron = !timer && exec('crontab', ['-l']).stdout.includes(CRON_MARK);
  const installed = timer || cron;
  return { platform, installed, kind: timer ? 'systemd' : cron ? 'cron' : null, wake: 'none', wakeNote: 'Si l’ordinateur est en veille à l’heure dite, la recherche a lieu à son réveil.' };
}

/** Racine du programme (là où se trouve src/cli/search.js). */
export const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
