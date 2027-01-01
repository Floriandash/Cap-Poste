import { STATUT_LABELS } from '../statuts.js';
import { COCKPIT_CSS } from './styles-cockpit.js';
import { PRESENTATION_CSS } from './styles-presentation.js';
import { THEME_CSS } from './styles-theme.js';
import { OFFERS_CSS } from './styles-offres.js';
import { SETTINGS_CSS } from './styles-reglages.js';
import { icon } from './icons.js';
import { adText, adBlocks } from './ad-text.js';
import { journalDays } from './log-fr.js';
import { settingsBack, scoreBadge } from './ui.js';
import { publishedLine, whyLine, offerMeta } from './views-offres.js';
import { html, raw, esc } from './html.js';
import fs from 'node:fs';
import { safeJson } from '../db/jobs.js';
import { searchCard, searchResult, readingCard } from './views-search-status.js';
import { siteNameOf, sourceLabel, originLabel, originOf, jobspySiteOf, alertSiteOf, isSpontaneous } from '../sources/labels.js';
import { STAGES } from '../interview-stages.js';
import { dateTimeFr, dateFr, momentFr } from '../util/date.js';
import { FT_ENDPOINTS } from '../sources/francetravail.js';
import { homeBody, homeTop } from './views-home.js';
export { goalPage } from './views-home.js';


/** Version de l'application, affichée en bas de page : permet de vérifier que la page vient bien de la dernière version. */
export const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '?';
  }
})();

export const CSS = `
.home-top{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin:4px 0 10px}.home-top h1{margin:0;font-size:24px}
.home-launch{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.home-launch form{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.metiers summary{cursor:pointer;font-size:13px;color:var(--mute)}.status-dot{font-size:12px;color:var(--mute);text-decoration:none}
.todo h2,.best h2,.home-stats h2{font-size:16px;margin:10px 0 6px}
.todo-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.todo-item{display:flex;flex-direction:column;gap:2px;border:1px solid var(--line);border-radius:12px;padding:8px 12px;background:var(--card);text-decoration:none;color:inherit}
.todo-item b{font-size:22px;line-height:1.1}.todo-item span{font-size:12px;color:var(--mute)}
.todo-item.zero{opacity:.55}.todo-item.urgent{border-color:var(--bad);background:color-mix(in srgb,var(--bad) 10%,var(--card))}.todo-item.urgent b{color:var(--bad)}
.best-head,.stats-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.best-card{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:8px 12px;margin:6px 0;background:var(--card)}
.best-card .score{min-width:38px;height:38px}.best-actions{display:flex;gap:6px;flex-wrap:wrap}
.shortcuts{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
.goal{padding:10px 14px}.goal .bar{margin:6px 0}
@media (max-width:640px){.best-card{grid-template-columns:auto 1fr}.best-actions{grid-column:1 / -1}}

.fiche-head{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:flex-start;margin:6px 0 12px}
.fiche-chips{display:flex;gap:6px;flex-wrap:wrap}.fiche-tabs{margin-bottom:12px}
.grid-form{display:flex;flex-direction:column;gap:8px}.grid-form label{display:flex;flex-direction:column;gap:3px;font-size:13px}
.checklist .cl-head{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:6px}
.tasks{list-style:none;margin:8px 0;padding:0}.task{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:5px 0;border-bottom:1px solid var(--line)}
.task.done .task-title{text-decoration:line-through;opacity:.6}.task .chk{border:0;background:none;cursor:pointer;font-size:18px;padding:0 4px;color:inherit}
.task-edit{margin-left:auto}.task-edit summary{cursor:pointer;list-style:none;padding:0 6px}.task-edit form{display:flex;flex-direction:column;gap:6px;margin-top:6px;min-width:240px}
.cl-more summary{cursor:pointer;font-size:13px;color:var(--mute)}.cl-actions{display:flex;flex-direction:column;gap:8px;margin-top:8px}.cl-actions form{display:flex;gap:6px;flex-wrap:wrap}
.cl-mini{margin:6px 0}.desc-full{white-space:pre-wrap;font-family:inherit;max-height:360px;overflow:auto;background:color-mix(in srgb,var(--line) 25%,transparent);padding:10px;border-radius:8px}
.contacts{list-style:none;margin:0 0 10px;padding:0}.contacts li{padding:6px 0;border-bottom:1px solid var(--line)}.note-body{white-space:pre-wrap}

.cal-item{display:block;font-size:11px;line-height:1.3;border-radius:4px;padding:1px 5px;margin:2px 0;text-decoration:none;color:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:color-mix(in srgb,var(--brand) 14%,transparent)}
.cal-item.k-reponse{background:color-mix(in srgb,var(--ok) 20%,transparent)}.cal-item.k-relance{background:color-mix(in srgb,var(--warn) 22%,transparent)}.cal-item.k-conseil{background:color-mix(in srgb,var(--bad) 18%,transparent)}
.cal-item.k-entretien{background:color-mix(in srgb,var(--brand2) 24%,transparent);font-weight:600}.cal-item.k-appel{background:color-mix(in srgb,var(--accent) 18%,transparent)}
.cal-item.k-tache{background:transparent;border:1px dashed var(--line);white-space:normal}.cal-item.k-tache.done{text-decoration:line-through;opacity:.6}
.cal-item .chk{border:0;background:none;cursor:pointer;padding:0 4px 0 0;font-size:13px;color:inherit}
.cal-item .meta{font-size:11px}
.inl{display:inline;margin:0}
.cal-num{font-size:12px;font-weight:700;margin-bottom:2px;display:inline-block;color:inherit;text-decoration:none}
.cal-more{font-size:11px;display:block}
.cal-title{min-width:150px;text-align:center;}.cal-title::first-letter{text-transform:uppercase}
.cal-week{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px}
.cal-wday{border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:var(--card)}
.cal-wday.today{border-color:var(--ok);border-width:2px}.cal-wday.single{max-width:640px}
.cal-wday h3{margin:0 0 6px;font-size:14px;}.cal-wday h3::first-letter{text-transform:uppercase}.cal-wday .cal-item{white-space:normal}
.add-task{display:flex;gap:6px;margin-top:8px}.add-task input[type=text]{flex:1;min-width:0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@keyframes kbshake{0%,100%{transform:none}20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
.kb-move summary{font-size:12px;cursor:pointer;color:var(--mute)}.kb-move form{display:flex;flex-direction:column;gap:5px;margin-top:6px}
.kb-toast{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);background:var(--card);border:1px solid var(--ok);border-radius:10px;padding:10px 16px;box-shadow:var(--shadow);z-index:20;max-width:90vw}
.pl-nav{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}.pl-week{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin:12px 0}
.pl-day{background:color-mix(in srgb,var(--line) 30%,transparent);border-radius:12px;padding:8px;min-height:160px;outline:2px dashed transparent;transition:outline-color .15s,background .15s}
.pl-day h3{margin:0 0 6px;font-size:1rem}.pl-day.today{box-shadow:inset 0 0 0 2px var(--brand)}.pl-day.over{outline-color:var(--brand);background:color-mix(in srgb,var(--brand) 12%,transparent)}
.pl-task{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:6px 8px;margin-bottom:6px;list-style:none;cursor:grab}.pl-task.done .task-title{text-decoration:line-through;color:var(--mute)}.pl-task.dragging{opacity:.5}
.pl-task form.inline{display:inline}.pl-move{display:flex;gap:4px;margin-top:4px}.pl-move select{min-width:0;flex:1}.pl-event{font-size:.85rem;margin-bottom:4px}.pl-day ul.tasks{padding:0;margin:0}
.pl-day form input[type=text]{width:100%}.note .cl-head{margin-bottom:4px}
@media(max-width:900px){.pl-week{grid-template-columns:1fr}}
.gsearch{display:inline-block;margin:0 6px}.gsearch input{width:150px;padding:4px 8px;font-size:13px}.bell{position:relative;margin-left:8px;font-size:12.5px;padding:2px 10px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--mute);text-decoration:none}.bell .badge{position:absolute;top:-6px;right:-6px;background:var(--bad);color:#fff;border-radius:999px;font-size:10px;padding:1px 5px}
.gs{list-style:none;padding:0;margin:0}.gs li{padding:4px 0;border-bottom:1px solid var(--line)}.gs li.urgent a{color:var(--bad)}.qa-form{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}.qa-form input{min-width:0;flex:1}
.list-block{margin-bottom:12px}.list-tools{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}.list-tools form{display:inline}.list-tools .btn:disabled{opacity:.4}
.idees .idee{display:block;padding:4px 0}.list-add form{display:flex;flex-wrap:wrap;gap:8px}.list-add input{flex:1;min-width:200px}
.rel-row{padding:10px 0;border-bottom:1px solid var(--line);list-style:none}.rel-line{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px}.rel-line form.inline{display:inline}.bad-text{color:var(--bad);font-weight:600}
.gs li.read{opacity:.55}.gs-actions{display:inline-flex;gap:6px;margin-left:8px}.gs-actions form{display:inline}
.doc-head{display:flex;justify-content:space-between;gap:8px;align-items:baseline;margin-bottom:6px}.regen{margin-top:8px}.regen summary{cursor:pointer;color:var(--mute);font-size:13px}.regen label{display:block;margin:6px 0}
.warn-card{border-color:var(--warn)}
@media(max-width:600px){.card table{display:block;overflow-x:auto;max-width:100%}}
.pic-badge{display:inline-flex;width:26px;height:26px;border-radius:6px;color:#fff;font-size:11px;font-weight:700;align-items:center;justify-content:center;vertical-align:middle}
.row .t,.row .meta{overflow-wrap:anywhere;min-width:0}
.ck-card{padding:12px 14px}.ck-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;margin-bottom:6px}
.ck-title{font-size:1.05rem;min-width:0;overflow-wrap:anywhere}.ck-tools{display:flex;flex-wrap:wrap;gap:2px;align-items:center}
.ck-btn{background:none;border:1px solid transparent;font-size:17px;line-height:1;padding:5px 7px;border-radius:9px;cursor:pointer;color:inherit;text-decoration:none;list-style:none}
.ck-btn:hover:not(:disabled){background:color-mix(in srgb,var(--brand) 14%,transparent)}.ck-btn:disabled{opacity:.3;cursor:default}
.ck-danger:hover:not(:disabled){background:color-mix(in srgb,var(--bad) 18%,transparent)}
.ck-more{display:inline-block}.ck-more>summary{list-style:none}.ck-more>summary::-webkit-details-marker{display:none}.ck-more[open]{position:relative}
.ck-inline{display:flex;gap:6px;align-items:center;margin-top:4px}.ck-inline input{min-width:0;flex:1}
.ck-items{list-style:none;padding:0;margin:8px 0 0}.ck-item{display:flex;align-items:center;gap:6px;padding:6px 0;border-bottom:1px solid var(--line)}
.ck-item .ck-btn{padding:2px 4px}.ck-text{flex:1;min-width:0;overflow-wrap:anywhere}.ck-item.done .ck-text{text-decoration:line-through;color:var(--mute)}
.ck-add{display:flex;gap:6px;align-items:center;margin-top:8px}.ck-add input{flex:1;min-width:0;padding:8px 10px}.ck-empty{margin:8px 0 0}
.ck-new{padding:10px 14px;margin-bottom:12px}.list-block{margin-bottom:12px}.ck-card form{margin:0;display:inline}.ck-card .ck-add{display:flex}.ck-card .ck-inline{display:flex}
.sent-banner{border-color:var(--brand)}.sent-row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid var(--line)}.sent-row .actions form{display:inline}
.ev-item{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--line)}.ev-item form{margin:0}
.review-bar .review-stats{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}.review-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0}.review-tabs a{padding:6px 10px;border:1px solid var(--line);border-radius:8px;text-decoration:none}.review-tabs a.on{border-color:var(--ok);font-weight:700}.review-text{white-space:pre-wrap;font-family:inherit;background:var(--bg2,transparent);border:1px solid var(--line);border-radius:8px;padding:10px;max-height:420px;overflow:auto}.review-go button.big{font-size:1.1em;padding:10px 18px}.msg.warn{border-left:4px solid #d97706}details.inline{display:inline-block;margin-left:8px}
.intake textarea{width:100%}.intake-steps{list-style:none;padding:0}.intake-steps li{padding:6px 0;border-bottom:1px solid var(--line)}.intake-steps .st-error b{color:var(--bad)}
.kb-toast.bad{border-color:var(--bad)}
.list-filters{display:flex;flex-direction:column;gap:8px;margin-bottom:8px}.list-filters label{display:flex;flex-direction:column;font-size:13px;gap:2px}
.list-filters .chipcheck,.cols .chipcheck{flex-direction:row}.cols{margin:2px 0}
.saved-views{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:8px 0}.saved-views .x{border:0;background:none;cursor:pointer;color:inherit}
.table-wrap{overflow-x:auto}table.liste th a{color:inherit;text-decoration:none;white-space:nowrap}
.tl-day h3{margin:14px 0 4px}.tl-day h3::first-letter{text-transform:uppercase}.tl{list-style:none;margin:0;padding:0;border-left:2px solid var(--line)}
.tl li{display:flex;gap:8px;align-items:flex-start;padding:5px 0 5px 10px}.tl-time{font-size:12px;color:var(--mute);min-width:42px}
@media (max-width:640px){.cal-week{grid-template-columns:1fr}}

.srow{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,2fr) auto;gap:10px;align-items:center;border:1px solid var(--line,#d8dde6);border-radius:10px;padding:10px 12px;margin:8px 0;background:var(--card,#fff)}
.srow .sact{display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start}
.srow .step{position:relative}
.srow .step summary{list-style:none;cursor:pointer}
.srow .step summary::-webkit-details-marker{display:none}
.srow .step form{position:absolute;z-index:5;background:var(--card,#fff);border:1px solid var(--line,#d8dde6);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:6px;min-width:230px;box-shadow:0 6px 20px rgba(0,0,0,.12)}
.srow .more summary{list-style:none;cursor:pointer;padding:4px 8px}
.srow .more[open] > a, .srow .more[open] a{margin:4px 0}
.srow .more-inline{margin-top:6px}
.srow .more-inline input{margin-top:4px}
.srow.st-refus,.srow.st-offre{opacity:.7}
@media (max-width:720px){.srow{grid-template-columns:1fr;gap:6px}.srow .sact{gap:4px}}

.cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;margin:12px 0}
.cal-head{font-size:12px;font-weight:700;text-align:center;color:var(--muted,#6b7280);padding:4px 0}
.cal-day{min-height:86px;border:1px solid var(--line,#d8dde6);border-radius:8px;padding:4px;background:var(--card,#fff);min-width:0}
.cal-day.empty{border-style:dashed;opacity:.4}
.cal-day.today{border-color:var(--ok,#16a34a);border-width:2px}
.cal-num{font-size:12px;font-weight:700;margin-bottom:2px}
.cal-nav{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0}
@media (max-width:640px){.cal{gap:2px}.cal-day{min-height:64px;padding:2px}.cal-item{font-size:9px}.cal-head{font-size:10px}}

.swipe-card{position:relative;touch-action:pan-y}
.js .swipe-card{transition:transform .25s,opacity .25s;cursor:grab}
.swipe-stamp{position:absolute;top:14px;font-weight:700;font-size:18px;border:3px solid;border-radius:8px;padding:2px 10px;opacity:0;transform:rotate(-8deg);background:var(--card);pointer-events:none}
.swipe-stamp.keep{right:16px;color:var(--ok)}.swipe-stamp.skip{left:16px;color:var(--bad)}
.swipe-count,.swipe-hint{text-align:center;margin:4px 0}.swipe-hint{margin-bottom:14px}
.sort-card .ad{max-height:220px;overflow:auto}
@media (max-width:720px){.sort-card .ad{max-height:150px}.swipe-bar{position:sticky;bottom:calc(62px + env(safe-area-inset-bottom));background:var(--card);padding-bottom:8px;gap:14px}.swipe-bar .round{width:52px;height:52px}}
.swipe-bar{display:flex;justify-content:center;gap:28px;margin:18px 0 0;padding-top:14px;border-top:1px solid var(--line)}.swipe-bar form{margin:0}.swipe-bar button{display:grid;justify-items:center;gap:6px;border:0;background:none;padding:0;min-width:84px;font-size:13px;color:var(--mute)}
.swipe-bar .round{display:grid;place-items:center;width:58px;height:58px;border-radius:50%;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:22px;box-shadow:var(--shadow);transition:transform .12s}.swipe-bar button:hover{background:none}.swipe-bar button:hover .round{transform:scale(1.07)}.swipe-bar .go .round{background:var(--cta);border-color:var(--cta);color:#fff}

*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--brand)}header{background:var(--card);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:20}
.wrap{max-width:980px;margin:0 auto;padding:0 16px}.tiles{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;padding:10px 0}
.tiles a{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-width:0;padding:8px 4px;border:1px solid var(--line);border-radius:12px;color:var(--ink,inherit);text-decoration:none;font-size:12.5px;text-align:center;line-height:1.15;overflow-wrap:anywhere}
.tiles a:hover{background:var(--chip)}.tiles a.on{background:var(--brand);border-color:var(--brand);color:#fff}
.tiles .pic{font-size:22px;line-height:1.1}
header .wrap{max-width:1320px}
.originform{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin:8px 0}.originform select,.originform button{width:auto;margin:0}.originform .count{opacity:.7}.vues{display:flex;flex-wrap:wrap;gap:6px}
.uppop{position:fixed;inset:0;background:rgba(10,12,30,.55);z-index:60;display:flex;align-items:center;justify-content:center;padding:16px}.uppop .box{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);max-width:460px;width:100%;padding:22px}.uppop h2{margin:0 0 8px}.uppop .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.gprog-top{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px}.gprog-top b{font-size:20px}.gprog .bar{height:12px}.launch{min-width:240px}.launch .meta{color:#fff;opacity:.92}
.updbar{display:flex;justify-content:flex-end;padding:6px 0 0;font-size:12.5px}.updbar a{text-decoration:none;border-radius:999px;padding:2px 12px;font-weight:600}
.upd-red{background:var(--bad);color:#fff}.upd-green{background:var(--chip);color:var(--ok)}.upd-none{color:var(--mute);font-weight:500}

.org-line{display:flex;gap:8px;align-items:center}.org-line input[type=text]{flex:1;min-width:0;font-size:16px;padding:10px}.org-line input[type=date]{width:auto}.org-line button{font-size:20px;padding:6px 16px}.org-more{margin-top:8px}.org-modes .org-pic{font-size:20px}.org-modes .btn{display:inline-flex;align-items:center;gap:6px}@media (max-width:640px){.org-modes .org-lab{display:none}}.setgroup{margin:18px 0}.setgroup h2{margin-bottom:2px}.hub{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}.hubcard{display:flex;flex-direction:column;gap:6px;text-decoration:none;color:inherit}.hubcard:hover{border-color:var(--accent)}.hubcard .pic{font-size:22px}.theme-to-light{display:none}@media (prefers-color-scheme:dark){.theme-to-dark{display:none}.theme-to-light{display:inline-block}}:root[data-theme="dark"] .theme-to-dark{display:none}:root[data-theme="dark"] .theme-to-light{display:inline-block}:root[data-theme="light"] .theme-to-light{display:none}:root[data-theme="light"] .theme-to-dark{display:inline-block}
.theme-btn{margin-left:8px;font-size:12.5px;padding:2px 10px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--mute);text-decoration:none}.theme-btn:hover{color:var(--ink)}
.kb-on{outline:2px solid var(--brand);outline-offset:3px}.kb-help{position:fixed;right:16px;bottom:16px;max-width:300px;background:Canvas;color:CanvasText;border:1px solid var(--line,#ccc);border-radius:12px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.18);z-index:50;font-size:14px;line-height:1.5}
.upd-news{border-left:6px solid var(--ok,#0f9d6b)}.upd-news ul{margin:8px 0 12px 18px}
.daysum{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}.daysum-n{display:flex;flex-wrap:wrap;gap:6px 16px}.daysum-n b{font-size:18px}
.freshstrip{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}.fresh-cell{display:inline-flex;align-items:baseline;gap:6px;padding:6px 10px;border-radius:999px;border:1px solid var(--line);font-size:14px}.fresh-cell small{opacity:.75}.fresh-cell.have-ok{border-color:var(--ok)}.fresh-cell.have-partial{border-color:var(--warn)}.fresh-cell.have-missing{border-color:var(--bad,#c33)}
.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 12px}
.tiles .more{position:relative;min-width:0}.tiles summary.tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;height:100%;padding:8px 4px;border:1px solid var(--line);border-radius:14px;font-size:12.5px;text-align:center;line-height:1.15;cursor:pointer;list-style:none;font-weight:550}
.tiles summary.tile::-webkit-details-marker{display:none}.tiles summary.tile:hover,.tiles .more[open] summary.tile{background:var(--chip)}.tiles summary.tile.on,.tiles .more[open] summary.tile.on{background:var(--grad);border-color:transparent;color:#fff}
.tiles .menu{position:absolute;right:0;top:calc(100% + 6px);width:290px;max-width:calc(100vw - 32px);background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);padding:8px;z-index:40}
.tiles .menu .menu-h{margin:6px 8px 4px;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute)}
.tiles .menu a{flex-direction:row;justify-content:flex-start;gap:10px;text-align:left;font-size:14px;padding:8px 10px;border:0;border-radius:10px}.tiles .menu a .pic{font-size:17px;width:22px;text-align:center;display:inline-block}
.tiles .menu a.on{background:var(--chip);color:var(--ink,inherit);box-shadow:none;transform:none;font-weight:700}
@media (max-width:720px){.tiles{grid-template-columns:repeat(4,1fr)}.tiles .menu{position:fixed;left:16px;right:16px;top:auto;width:auto;max-height:70vh;overflow:auto}}
@media (max-width:420px){.tiles{grid-template-columns:repeat(4,1fr)}.tiles a,.tiles summary.tile{font-size:11px}}

@media (max-width:720px){.tiles{grid-template-columns:repeat(4,1fr);gap:5px}.tiles a{font-size:11.5px;padding:7px 3px}}
@media (max-width:420px){.tiles{grid-template-columns:repeat(3,1fr)}}
h1{font-size:22px;margin:24px 0 12px}h2{font-size:17px;margin:28px 0 10px}h3{font-size:15px;margin:0 0 6px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}.stat b{display:block;font-size:26px}.stat span{color:var(--mute);font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:10px 0}
.job{display:grid;grid-template-columns:56px 1fr;gap:14px;align-items:start}.score{font-size:24px;font-weight:700;text-align:center;border-radius:10px;padding:8px 0;background:var(--chip)}
.score.good{color:var(--ok)}.score.mid{color:var(--warn)}.score.low{color:var(--bad)}
.meta{color:var(--mute);font-size:14px}.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.btn,button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:6px 12px;border-radius:8px;cursor:pointer;text-decoration:none;display:inline-block}
.btn.primary,button.primary{background:var(--brand);border-color:var(--brand);color:#fff}button.danger{color:var(--bad)}
.chip{display:inline-block;background:var(--chip);border-radius:999px;padding:1px 10px;font-size:12px;margin-right:6px}
.depgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:4px 10px;margin:8px 0}
.x-btn{padding:0 6px;min-height:0;line-height:1.3;font-size:13px;border-radius:50%;margin:0 4px 0 -2px;color:inherit;opacity:.6;background:transparent;border:0}
.x-btn:hover,.x-btn:focus{opacity:1}
.tabs{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0}
.tab{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line,#d8dde6);border-radius:999px;padding:6px 14px;text-decoration:none;color:inherit;font-size:14px}
.tab.on{background:var(--ok,#1f6f4a);color:#fff;border-color:transparent;font-weight:600}
.tab .count{font-size:12px;background:rgba(0,0,0,.08);border-radius:999px;padding:0 7px}
.tab.on .count{background:rgba(255,255,255,.25)}
.day-banner{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;border-left:5px solid var(--ok,#1f6f4a)}
.day-banner.today-todo{border-left-color:#c77d00;background:color-mix(in srgb,#c77d00 14%,var(--card,#fff))}
.day-banner .actions{display:flex;gap:8px;flex-wrap:wrap}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
@media (max-width:640px){.grid2{grid-template-columns:1fr}}
.msg{background:var(--chip);border-left:4px solid var(--brand);padding:10px 14px;border-radius:6px;margin:14px 0}.msg.err{border-color:var(--bad)}
table{border-collapse:collapse;width:100%}td,th{padding:5px 8px;border-bottom:1px solid var(--line);text-align:left;font-size:14px}
.bar.indet i{width:35%;animation:indet 1.4s ease-in-out infinite}@keyframes indet{0%{margin-left:-35%}100%{margin-left:100%}}.bar{height:8px;background:var(--line);border-radius:4px;overflow:hidden;min-width:80px}.bar i{display:block;height:100%;background:var(--brand)}
ul.plain{margin:6px 0 0;padding-left:20px}li.warn::marker{color:var(--warn)}li.ok::marker{color:var(--ok)}
pre.text{white-space:pre-wrap;font:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:12px;margin:6px 0}
label{display:block;margin:12px 0 4px;font-weight:600}input[type=text],input[type=url],select,textarea{width:100%;font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
textarea{min-height:240px}ol.steps{list-style:none;padding:0;margin:14px 0}ol.steps li{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:10px 0;background:var(--card)}ol.steps li.now{border-color:var(--brand);box-shadow:0 0 0 2px var(--chip)}ol.steps li.done{opacity:.75}ol.steps li.todo{opacity:.6}iframe{width:100%;height:760px;border:1px solid var(--line);border-radius:8px}
.attrib{font-size:13px;color:var(--mute);display:flex;gap:10px;align-items:center}.attrib img{max-height:28px;max-width:120px}
details summary{cursor:pointer;color:var(--brand)}
.today{border-left:6px solid var(--brand);padding:16px 18px}.today.excellent{border-left-color:var(--ok)}.today.moyenne,.today.faible{border-left-color:var(--warn)}
.today .head{display:flex;gap:14px;align-items:flex-start}.today h3{font-size:18px;margin:0}
.pct{font-size:30px;font-weight:800;line-height:1;min-width:84px}.pct small{display:block;font-size:11px;font-weight:600;color:var(--mute);letter-spacing:.04em}
.band{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.06em;padding:2px 9px;border-radius:999px;background:var(--chip);margin-top:4px}
.band.excellent,.band.tres-bonne{color:var(--ok)}.band.moyenne,.band.faible{color:var(--warn)}
dl.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 18px;margin:12px 0 4px}dl.facts div{min-width:0}dl.facts dt{font-size:12px;color:var(--mute)}dl.facts dd{margin:0;font-weight:600}
.row{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--line)}.row:last-child{border:0}.row .t{min-width:0}
.logo{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:9px;color:#fff;font-weight:700;font-size:13px;letter-spacing:-.5px;vertical-align:middle;margin-right:8px;flex:none}
img.logo{background:#fff;object-fit:contain;padding:3px;border:1px solid var(--line)}
.steps{border-left:3px solid var(--line);padding:6px 12px;margin:8px 0}
.pill{display:inline-block;border:1px solid var(--line);border-radius:8px;padding:1px 8px;font-size:12px;margin-left:6px;color:var(--mute)}
.stats.stats.slim{grid-template-columns:repeat(auto-fit,minmax(110px,1fr))}
.slim .stat{padding:8px 10px}
.srcs .src{padding:10px 0;border-bottom:1px solid var(--line)}.srcs .src:last-child{border:0}
.src-head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}.src-head label{margin:0}
.src-opts{margin-top:8px}.src-opts summary{cursor:pointer;color:var(--mute)}
.chips{display:flex;flex-wrap:wrap;gap:6px 14px;margin:4px 0 10px}.chipcheck{display:inline-flex;gap:4px;align-items:center;margin:0}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
details.fold{margin:12px 0}details.fold>summary{cursor:pointer;padding:8px 0}.legend{margin:6px 0 4px}
.quick .btn{margin:2px}.modes{display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center;margin:8px 0}.stats.slim .stat b{font-size:20px}
.brief h3{margin-top:14px}.brief ul{margin:4px 0 0;padding-left:20px}.have-ok{color:var(--ok)}.have-partial{color:var(--warn)}.have-missing{color:var(--bad)}
.proof{font-size:12px;color:var(--mute)}footer{color:var(--mute);font-size:13px;padding:30px 0}

/* ── Thème moderne : assistant de recherche d'emploi (IA + agrégateurs) ─────────────────────────────────────────────── */
body{font-family:ui-sans-serif,Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased}
header{background:color-mix(in srgb,var(--card) 80%,transparent);backdrop-filter:saturate(1.4) blur(14px);-webkit-backdrop-filter:saturate(1.4) blur(14px);border-bottom:1px solid var(--line)}
.tiles a{border-color:transparent;background:transparent;border-radius:14px;font-weight:550;transition:transform .12s,background .12s,box-shadow .12s}
.tiles a:hover{background:var(--chip);transform:translateY(-1px)}
.tiles a.on{background:var(--grad);border-color:transparent;color:#fff;box-shadow:none}
h1{font-size:26px;font-weight:800;letter-spacing:-.02em}h2{font-size:18px;font-weight:750;letter-spacing:-.01em}
.card,.stat{border-radius:16px;box-shadow:var(--shadow);border-color:var(--line)}
.stat{padding:14px 16px}.stat b{font-size:28px;font-weight:800;background:var(--grad);-webkit-background-clip:text;background-clip:text;color:transparent}
.stats.slim .stat b{font-size:22px}
.btn,button{border-radius:10px;padding:7px 14px;font-weight:550;transition:transform .12s,box-shadow .12s,background .12s,filter .12s}
.btn:hover,button:hover{background:var(--chip);transform:translateY(-1px)}
.btn.primary,button.primary{background:var(--grad);border-color:transparent;color:#fff;box-shadow:none}
.btn.primary:hover,button.primary:hover{background:var(--grad);filter:brightness(1.08)}
button.danger:hover{background:color-mix(in srgb,var(--bad) 12%,transparent)}
.pill{border-radius:999px;padding:2px 11px;background:var(--chip);border-color:transparent}
.chip{background:var(--chip)}
.pill+.chip[class*="origin-"]{margin-left:10px}
@media (max-width:600px){.pill+.chip[class*="origin-"]{margin-left:6px;margin-top:4px}}
.msg{border-radius:12px;border-left:0;box-shadow:inset 4px 0 0 var(--brand)}.msg.err{box-shadow:inset 4px 0 0 var(--bad)}
input[type=text],input[type=url],input[type=password],select,textarea{border-radius:10px;border-color:var(--line)}
input:focus,select:focus,textarea:focus,button:focus-visible,.btn:focus-visible,.tiles a:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.today{border-left:0;box-shadow:var(--shadow),inset 5px 0 0 var(--brand)}.today.excellent{box-shadow:var(--shadow),inset 5px 0 0 var(--ok)}.today.moyenne,.today.faible{box-shadow:var(--shadow),inset 5px 0 0 var(--warn)}
.score{border-radius:14px}.band{background:var(--chip)}
.row{border-color:var(--line)}
details.fold>summary,details summary{font-weight:600}
.hero{position:relative;background:var(--grad);color:#fff;border-radius:22px;padding:24px 26px;margin:20px 0 14px;display:flex;gap:18px;justify-content:space-between;align-items:center;flex-wrap:wrap}
.hero h1{margin:0;font-size:26px;color:#fff}.hero p{margin:6px 0 0;opacity:.92;max-width:640px}
.hero .chips{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}.hero .chips a,.hero .chips span{background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.3);border-radius:999px;padding:3px 13px;font-size:13px;color:#fff;text-decoration:none}
.hero .chips a:hover{background:rgba(255,255,255,.28)}
.hero button.primary{background:#fff;color:#4338ca;box-shadow:0 8px 20px rgba(0,0,0,.18);font-size:16px;padding:11px 20px}
.hero button.primary:hover{background:#fff;filter:none;transform:translateY(-2px)}
footer{border-top:1px solid var(--line);margin-top:30px}
${COCKPIT_CSS}${PRESENTATION_CSS}${THEME_CSS}${OFFERS_CSS}${SETTINGS_CSS}`;

export const scoreClass = (s, cfg) => (s >= cfg.scoreGood ? 'good' : s >= cfg.scoreReview ? 'mid' : 'low');
export const STATUS_FR = STATUT_LABELS;

/** Pages du menu « Réglages & outils » (pour mettre l'entrée en évidence quand l'une d'elles est affichée). */
export const MENU_PATHS = ['/settings', '/ia', '/comptes', '/agregateurs', '/importer-annonce', '/planification', '/configuration', '/reglages/objectif', '/reglages/suivi', '/improvements', '/diagnostic', '/maj', '/logs', '/aide'];

/** Entrées du menu (l'accueil s'ouvre par le logo « Cap Poste »). Sur téléphone : les quatre premières en bas de l'écran, les autres dans « Plus ». */
const NAV = [
  ['/all', 'search', 'Offres', 'Toutes les offres'], ['/candidatures', 'send', 'Candidatures', 'Candidatures'], ['/organisation', 'check', 'Organisation', 'Organisation'],
  ['/profile', 'user', 'Profil', 'Mon profil : parcours, CV, lettres, réalisations'], ['/analytics', 'chart', 'Analyse', 'Analyse'], ['/reglages', 'settings', 'Réglages', 'Réglages'],
];
const NAV_HTML = html`<nav class="tiles" aria-label="Navigation principale">${NAV.map(([href, ic, label, title]) => html`<a href="${href}" title="${title}"><span class="pic" aria-hidden="true">${icon(ic)}</span><span>${label}</span></a>`)}</nav>
<details class="nav-more"><summary>${icon('more')}<span>Plus</span></summary><div>${NAV.slice(4).map(([href, ic, label]) => html`<a href="${href}">${icon(ic)}${label}</a>`)}</div></details>`;

/** `refresh` : rechargement régulier ; `refreshNoJs` : seulement sans JavaScript (sinon la page se met à jour sur place). */
export function layout({ title, body, msg, err, refresh = 0, refreshNoJs = 0 }) {
  return html`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark">${refresh ? raw(`<meta http-equiv="refresh" content="${Number(refresh)}">`) : ''}${refreshNoJs ? raw(`<noscript><meta http-equiv="refresh" content="${Number(refreshNoJs)}"></noscript>`) : ''}
<title>${title} · Cap Poste</title><link rel="stylesheet" href="/static/style.css"><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" media="(prefers-color-scheme: light)" content="#f9f8f6"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a1030"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Emploi"><link rel="apple-touch-icon" href="/icones/icone-180.png"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/icon.svg" type="image/svg+xml"></head><body>
<header><div class="wrap"><!--update-badge--><div class="navbar">${NAV_HTML}</div></div></header>
<!--update-popup--><main class="wrap">${msg ? html`<div class="msg ${err ? 'err' : ''}" role="status">${msg}</div>` : ''}${body}</main>
<div class="wrap"><footer>Vos données restent sur cette machine. Rien n'est envoyé sans votre validation. · <span class="ver" title="Page ancienne ? Ouvrez la page Mise à jour."><!--version-->Version ${APP_VERSION}<!--/version--></span></footer></div></body></html>`;
}

export const csrfField = (t) => html`<input type="hidden" name="_csrf" value="${t}">`;
export const postForm = (action, csrf, inner, { cls = '' } = {}) => html`<form method="post" action="${action}" style="display:inline" class="${cls}">${csrfField(csrf)}${inner}</form>`;

/** « Ouvrir sur LinkedIn ↗ » : l'annonce d'origine, dans un nouvel onglet, sous le même nom sur toutes les pages. */
export const adMain = (j, cls = 'btn') => {
  const url = [j.url, j.apply_url].find((u) => /^https?:\/\//i.test(u ?? ''));
  return url ? html`<a class="${cls}" href="${url}" target="_blank" rel="noopener noreferrer">Ouvrir sur ${siteNameOf(url) ?? 'le site'} ↗</a>` : '';
};
/** France Travail : la fiche FT reste utilisable quand le site de l'employeur est lent ou ne répond plus. */
export const ficheFt = (j) => (j.source === 'francetravail' && j.source_id ? html`<a class="btn" href="${FT_ENDPOINTS.detailUrl(j.source_id)}" target="_blank" rel="noopener noreferrer" title="Fiche France Travail : disponible tant que France Travail publie l'offre">Fiche France Travail ↗</a>` : '');

/** Accueil : recherche en cours ou terminée, puis les offres à regarder, l'objectif et ce qu'il reste à faire. */
export function dashboard({ onboarding = null, cfg, csrf, msg, err, targets = [], job = null, timing = {}, lastRun = null, running = false, searchStale = false, home, reading = null, siteReads = [] }) {
  return layout({
    title: 'Accueil', msg, err, refreshNoJs: running ? 5 : 0,
    body: html`${homeTop({ running, csrf, targets, lastRun, jobDone: job?.state === 'done', offers: home.offers })}
${running ? searchCard(job, { timing, csrf }) : job ? searchResult(job, { csrf, already: siteReads, reading }) : ''}${readingCard(reading)}
${onboarding ? html`<div class="msg" role="status"><b>Bienvenue</b> Première utilisation : <a class="btn primary" href="/demarrage">Ouvrir l'assistant de démarrage</a></div>` : ''}
${searchStale ? html`<div class="msg err" role="status"><b>Relancez une recherche :</b> un CV a été retiré, les candidatures non envoyées qui s'appuyaient dessus ont été supprimées. La prochaine recherche propose celles qui correspondent à votre profil actuel.</div>` : ''}
${homeBody({ home, cfg, csrf })}`,
  });
}

/** Recherches précédentes : ce que chacune a trouvé. */
export function searchHistoryPage({ rows, msg, err }) {
  const n = (x) => Number(x ?? 0);
  return layout({
    title: 'Recherches précédentes', msg, err,
    body: html`<p class="crumb"><a href="/">← Accueil</a></p><h1>Recherches précédentes</h1>
${rows.length ? html`<ul class="todo-list">${rows.map((r) => html`<li><span class="go-line"><b>${n(r.new_offers)} nouvelle${n(r.new_offers) > 1 ? 's' : ''} offre${n(r.new_offers) > 1 ? 's' : ''}</b><span>${dateTimeFr(r.started_at)} · ${n(r.found)} annonces lues, ${n(r.duplicates)} déjà connues</span></span></li>`)}</ul>` : html`<div class="card"><p>Aucune recherche pour l’instant.</p></div>`}`,
  });
}

export function interviewPage({ full, prep, debrief = '', practice, csrf, msg, err }) {
  const { offer: o, app } = full;
  const okStatus = ['INTERVIEW', 'OFFER'].includes(app.status);
  return layout({
    title: `Entretien : ${o.title}`, msg, err,
    body: html`<p class="crumb"><a href="/offer/${o.id}">← ${o.title}</a></p><h1>Préparer mon entretien</h1>
<div class="why-line">${app.interview_at ? html`<b>${momentFr(app.interview_at)}</b>${app.interview_place ? html` · ${app.interview_place}` : ''}` : html`<b>Date à noter</b>`} · ${o.company ?? 'Entreprise non précisée'}, ${o.title} · <a href="/offer/${o.id}?onglet=entretien">${app.interview_at ? 'Modifier la date' : 'Noter la date'}</a></div>
${!okStatus ? html`<div class="msg err">La préparation est disponible quand la candidature a le statut « Entretien » (statut actuel : ${STATUS_FR[app.status]}). Enregistrez la réponse reçue depuis la fiche de l'offre.</div>` : html`<div class="card"><form method="post" action="/offer/${o.id}/interview/generate">${csrfField(csrf)}<label for="etape">Quel entretien préparez-vous ?</label><select id="etape" name="stage">${Object.entries(STAGES).map(([k, s]) => html`<option value="${k}" ${prep?.stage === k ? raw('selected') : ''}>${s.label}</option>`)}</select>
<label for="retour">Retour du tour précédent <span class="meta">(facultatif : questions posées, points où vous avez hésité)</span></label><textarea id="retour" name="debrief" rows="3" style="min-height:84px">${debrief ?? ''}</textarea><div class="actions"><button class="primary">${prep ? 'Refaire' : 'Préparer'} le plan pour cette étape</button></div></form></div>`}
${prep && okStatus ? html`<p class="meta">Préparé le ${dateFr(prep.generatedAt)} · réponses tirées uniquement de vos CV. « À préparer » : vos CV n’en parlent pas, à vous de compléter.</p>
${prep.stage ? html`<h2>${STAGES[prep.stage].label}</h2><div class="card"><p>${prep.goal}</p><ul class="plain">${prep.tips.map((t) => html`<li>${t}</li>`)}</ul></div>` : ''}
${prep.followUps?.length ? html`<h2>À reprendre du tour précédent</h2><div class="card"><ul class="plain">${prep.followUps.map((f) => html`<li><b>${f.point}</b><div class="meta">${f.how}</div></li>`)}</ul></div>` : ''}
<h2>Pitch de 30 secondes</h2><div class="card"><p>${prep.pitch30s}</p></div>
<h2>Présentation de parcours</h2><div class="card"><ul class="plain">${prep.journey.map((x) => html`<li>${x}</li>`)}</ul></div>
<h2>Pourquoi ce poste · pourquoi cette entreprise</h2><div class="card"><ul class="plain">${prep.whyRole.map((x) => html`<li>${x}</li>`)}</ul><ul class="plain">${prep.whyCompany.map((x) => html`<li>${x}</li>`)}</ul></div>
<h2>3 expériences à mettre en avant</h2><div class="card">${prep.topExperiences.length ? html`<ul class="plain">${prep.topExperiences.map((e) => html`<li><b>${e.title}, ${e.employer} (${e.period})</b> : ${e.bullet}<div class="proof">source : ${e.proof.join(', ') || 'CV'}</div></li>`)}</ul>` : html`<p class="meta">Aucune expérience ne recoupe nettement l'annonce.</p>`}</div>
<h2>10 questions probables</h2>${prep.questions.map((q, i) => html`<div class="card"><h3>${i + 1}. ${q.question} <span class="pill">${q.category}</span>${q.answer.gap ? html`<span class="pill have-partial">À préparer</span>` : ''}</h3><p>${q.answer.text}</p>
<details><summary>M'entraîner sur cette question</summary>${postForm(`/offer/${o.id}/interview/practice`, csrf, html`<input type="hidden" name="question" value="${q.question}"><label for="a${i}">Ma réponse</label><textarea id="a${i}" name="answer" style="min-height:140px"></textarea><div class="actions"><button class="primary">Analyser ma réponse</button></div>`, { cls: 'blk' })}</details></div>`)}
<h2>Points faibles potentiels</h2><div class="card">${prep.weaknesses.length ? html`<ul class="plain">${prep.weaknesses.map((w) => html`<li><b>${w.point}</b> : ${w.how}</li>`)}</ul>` : html`<p class="meta">Aucun écart majeur détecté.</p>`}</div>
<h2>Questions à poser au recruteur</h2><div class="card"><ul class="plain">${prep.askRecruiter.map((x) => html`<li>${x}</li>`)}</ul></div>
<h2>Mots-clés de l'offre</h2><div class="card">${prep.keywords.map((k) => html`<span class="chip">${k}</span>`)}</div>` : ''}
${practice.length ? html`<h2>Mes entraînements</h2>${practice.map((p) => html`<div class="card"><b>${p.question}</b> <span class="pill">score ${p.analysis.score}/100</span> <span class="meta">${dateTimeFr(p.created_at)} · ${p.analysis.words} mots</span><pre class="text">${p.answer}</pre><ul class="plain">${p.analysis.tips.map((t) => html`<li class="${/^⚠/.test(t) ? 'warn' : ''}">${t}</li>`)}</ul>${p.analysis.ai ? html`<p class="meta">Avis de l’IA, points forts : ${p.analysis.ai.strengths.join(' ; ')} · à améliorer : ${p.analysis.ai.improvements.join(' ; ')}</p>` : ''}</div>`)}` : ''}`,
  });
}

export function outcomeCard({ o, app, csrf }) {
  if (!app.applied_at) return html``;
  return html`<h2 class="sec" id="reponse">Enregistrer une réponse</h2><div class="card"><p class="meta">Pour une réponse reçue par téléphone, sur LinkedIn ou ailleurs que dans votre messagerie. Elle alimente les statistiques et le suivi.</p>${postForm(`/offer/${o.id}/outcome`, csrf, html`<label for="ot">Type de réponse</label><select id="ot" name="type"><option value="REFUSAL">Refus</option><option value="INTERVIEW">Invitation à un entretien</option><option value="AVAILABILITY">Demande de disponibilités</option><option value="INFO_REQUEST">Demande d'informations</option><option value="POSITIVE">Réponse positive</option><option value="OFFER">Proposition (offre)</option></select>
<label for="on">Note</label><input type="text" id="on" name="note">
<details><summary>Si refus : enseignements (facultatif, uniquement ce qui est écrit)</summary><label for="or">Raison explicite</label><input type="text" id="or" name="reason"><label for="os">Compétences citées (séparées par des virgules)</label><input type="text" id="os" name="skills"><label for="oe">Niveau d'expérience évoqué</label><input type="text" id="oe" name="experience_level"><label for="op">Profil retenu (si indiqué)</label><input type="text" id="op" name="profile_type"></details>
<div class="actions"><button>Enregistrer</button></div>`)}</div>`;
}

export function editPage({ full, resumes, flags, csrf, msg, err }) {
  const { offer: o, app } = full;
  const ready = app.status === 'READY';
  const mail = Boolean(o.contact_email || app.email_body);
  return layout({
    title: `Modifier : ${o.title}`, msg, err,
    body: html`<p class="crumb"><a href="${ready ? `/a-valider?id=${o.id}` : `/offer/${o.id}`}">← ${ready ? 'Relecture' : o.title}</a></p><div class="page-head"><div><h1>Modifier ma candidature</h1><p>${[o.company, o.title].filter(Boolean).join(' · ')}</p></div></div>
${app.status === 'APPROVED' ? html`<div class="msg">Cette candidature est validée : toute modification retire la validation, il faudra la relire.</div>` : ''}
${flags?.length ? html`<div class="msg err"><b>À vérifier dans la lettre :</b><ul>${flags.map((f) => html`<li>${f}</li>`)}</ul>Ces passages ne figurent ni dans vos CV ni dans l’annonce.</div>` : ''}
<div class="duo wide"><form method="post" action="/offer/${o.id}/edit" class="card">${csrfField(csrf)}
<label for="letter">Lettre de motivation</label><textarea id="letter" name="cover_letter" class="grow tall">${app.cover_letter ?? ''}</textarea>
<div class="grid2"><div><label for="cv">CV à joindre</label><select id="cv" name="cv_resume_id">${resumes.map((r) => html`<option value="${r.id}" ${r.id === app.cv_resume_id ? raw('selected') : ''}>${r.label}${r.layout ? ` (${r.layout})` : ''}</option>`)}</select></div>
<div><label for="variant">Version du CV</label><select id="variant" name="cv_variant"><option value="original" ${app.cv_variant !== 'adapted' ? raw('selected') : ''}>D’origine, votre PDF</option><option value="adapted" ${app.cv_variant === 'adapted' ? raw('selected') : ''}>Réordonnée pour ce poste</option></select></div></div>
<details class="fold"${mail ? raw(' open') : ''}><summary>E-mail</summary><label for="subj">Objet</label><input type="text" id="subj" name="email_subject" value="${app.email_subject ?? ''}">
<label for="body">Texte</label><textarea id="body" name="email_body" class="grow">${app.email_body ?? ''}</textarea></details>
<details class="fold"${mail ? '' : raw(' open')}><summary>Message court, pour un formulaire</summary><textarea id="short" name="short_message" class="grow" aria-label="Message court">${app.short_message ?? ''}</textarea></details>
<details class="fold"${app.notes ? raw(' open') : ''}><summary>Mes notes</summary><textarea id="notes" name="notes" class="grow" aria-label="Notes">${app.notes ?? ''}</textarea></details>
<div class="actions"><button class="primary">Enregistrer</button><a class="btn" href="${ready ? `/a-valider?id=${o.id}` : `/offer/${o.id}`}">${ready ? 'Revenir à la relecture' : 'Revenir à l’offre'}</a></div></form>
<aside class="card stick"><h2>L’annonce</h2>${o.description ? adText(o.description) : html`<p class="meta">Texte de l’annonce non enregistré.</p>`}</aside></div>`,
  });
}

/** Postuler : trois étapes, une seule en cours. Ce qui est déjà fait se réduit à une ligne. */
export function applyPage({ full, plan, csrf, msg, err }) {
  const { offer: o, app } = full;
  const stage = app.status === 'APPLIED' ? 3 : app.status === 'APPROVED' ? 2 : 1;
  const step = (n, title, inner) => html`<li class="${stage > n || stage === 3 ? 'done' : stage === n ? 'now' : 'todo'}"><b>${stage > n || stage === 3 ? '✓ ' : `${n}. `}${title}</b>${inner}</li>`;
  const ft = o.source === 'francetravail';
  const letter = html`${app.short_message ? html`<section class="card"><div class="sect2"><h2>${ft ? 'Message à coller dans France Travail' : 'Message court, pour un formulaire'}</h2></div><p class="meta">${app.short_message.length} caractères${ft ? ' sur 1 500 au maximum : collez ce message, pas la lettre' : ''}.</p><pre class="text">${app.short_message}</pre></section>` : ''}
${app.cover_letter ? html`<section class="card"><div class="sect2"><h2>Ma lettre</h2><span><a href="/offer/${o.id}/letter.docx">Word</a> · <a href="/offer/${o.id}/letter.pdf" target="_blank">PDF</a></span></div><pre class="text">${app.cover_letter}</pre></section>` : ''}`;
  return layout({
    title: `Postuler : ${o.title}`, msg, err,
    body: html`<p class="crumb"><a href="/offer/${o.id}">← ${o.title}</a></p><div class="page-head"><div><h1>Postuler</h1><p>${[o.company, o.title, app.cv_used ? `CV : ${app.cv_used}` : null].filter(Boolean).join(' · ')}</p></div></div>
${!app.cv_resume_id ? html`<div class="msg err">Aucun CV n’est choisi pour cette candidature. <a href="/offer/${o.id}/edit">Choisir un CV</a></div>` : ''}
<div class="duo"><ol class="steps">
${step(1, 'Relire et valider', stage === 1 ? html`<p>${app.status === 'READY' ? 'Votre lettre est prête : relisez-la, puis validez.' : 'La candidature n’est pas encore préparée.'}</p><div class="actions">${app.status === 'READY' ? html`<a class="btn primary" href="/a-valider?id=${o.id}">Relire et valider</a>` : html`<a class="btn primary" href="/offer/${o.id}?onglet=candidature">Préparer ma candidature</a>`}</div>` : '')}
${step(2, 'Envoyer', stage === 2 ? html`<p>${plan.description}</p>${plan.email ? html`<p class="meta">À : <b>${plan.email}</b>, adresse publiée dans l’annonce. Pièces jointes : ${app.cv_used ?? 'CV'}${app.cover_letter ? ' et lettre' : ''}.</p><div class="actions">${postForm(`/offer/${o.id}/draft`, csrf, html`<button class="primary">Déposer dans mes brouillons</button>`)}<a class="btn" href="/offer/${o.id}/draft.eml">Télécharger le brouillon</a>${plan.url ? html`<a class="btn" href="${plan.url}" target="_blank" rel="noopener noreferrer">Ouvrir l’annonce</a>` : ''}</div><p class="meta">Le message arrive dans vos brouillons avec ses pièces jointes. Rien n’est envoyé : vous le relisez et l’envoyez vous-même.</p>` : plan.url ? html`<div class="actions"><a class="btn primary" href="${plan.url}" target="_blank" rel="noopener noreferrer">Ouvrir la page de candidature</a></div>` : ''}` : stage === 1 ? html`<p class="meta">${plan.email ? html`Par e-mail à <b>${plan.email}</b>.` : 'Sur le site de l’annonce, par vous : l’outil n’envoie jamais de formulaire à votre place.'}</p>` : '')}
${step(3, stage === 3 ? 'Candidature envoyée' : 'Dire que c’est envoyé', stage === 3 ? html`<p class="meta">${app.applied_at ? `Enregistrée le ${dateFr(app.applied_at)}. ` : ''}Le suivi des réponses est lancé.</p>` : stage === 2 ? html`<p>Avez-vous envoyé ou déposé votre candidature ?</p><div class="actions">${postForm(`/offer/${o.id}/applied`, csrf, html`<button>Oui, j’ai postulé</button>`)}${postForm(`/offer/${o.id}/not-applied`, csrf, html`<button>Pas encore</button>`)}</div>` : '')}
</ol><aside>${letter}</aside></div>`,
  });
}

/** Candidature envoyée HORS de l'outil (site d'une entreprise, e-mail, réseau…) : saisie rapide, annonce copiée pour la retrouver. */
export const CANAUX = [['site', 'Site de l’entreprise ou job board'], ['email', 'E-mail direct'], ['spontanee', 'Candidature spontanée'], ['reseau', 'Réseau ou recommandation'], ['salon', 'Salon ou événement'], ['autre', 'Autre']];
export function externalTrackPage({ csrf, msg, err, values = {} }) {
  const sel = (cur, opts) => opts.map(([v, l]) => html`<option value="${v}"${String(v) === String(cur ?? '') ? raw(' selected') : ''}>${l}</option>`);
  const today = new Date().toISOString().slice(0, 10);
  return layout({
    title: 'Noter une candidature', msg, err,
    body: html`<p class="crumb"><a href="/candidatures">← Mes candidatures</a></p><div class="page-head"><h1>Noter une candidature faite ailleurs</h1></div>
<p class="lead">Vous avez postulé sur un site, par e-mail ou grâce à un contact ? Notez-la ici : relances et réponses seront suivies comme les autres.</p>
<form method="post" action="/suivi/nouvelle" class="card narrow">${csrfField(csrf)}
<label for="company">Entreprise</label><input type="text" id="company" name="company" value="${values.company ?? ''}" required>
<label for="title">Poste</label><input type="text" id="title" name="title" value="${values.title ?? ''}" required>
<label for="sent">Envoyée le</label><input type="date" id="sent" name="sent" value="${values.sent ?? today}">
<details class="fold"${values.url || values.description || values.notes || values.relance ? raw(' open') : ''}><summary>Ajouter l’annonce, une relance ou une note</summary>
<label for="canal">Comment avez-vous postulé ?</label><select id="canal" name="canal">${sel(values.canal ?? 'site', CANAUX)}</select>
<label for="url">Lien de l’annonce</label><input type="url" id="url" name="url" value="${values.url ?? ''}" placeholder="https://…">
<label for="description">Texte de l’annonce, pour la retrouver si elle disparaît</label><textarea id="description" name="description" class="grow">${values.description ?? ''}</textarea>
<label for="relance">Relance prévue le</label><input type="date" id="relance" name="relance" value="${values.relance ?? ''}">
<label for="notes">Notes</label><textarea id="notes" name="notes" class="grow" placeholder="Contact, salaire évoqué, étape suivante…">${values.notes ?? ''}</textarea></details>
<div class="actions"><button class="primary">Enregistrer</button></div></form>`,
  });
}

/** Journal : des phrases, jour par jour ; le relevé technique complet reste au clic. */
export function logsPage({ rows }) {
  const days = journalDays(rows);
  const hour = (ts) => { const d = new Date(ts); return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, '0')}`; };
  return layout({
    title: 'Journal',
    body: html`${settingsBack}<h1>Journal</h1>
${days.length ? days.map(([day, list]) => html`<h2 class="log-day">${dateFr(day)}</h2><ul class="act-list flat log-list">${list.map((x) => html`<li><div class="t"><b>${x.what}</b>${x.on ? html`<span>${x.on}</span>` : ''}</div>${x.failed ? html`<span class="val bad">n’a pas marché</span>` : ''}<span class="val">${hour(x.ts)}</span></li>`)}</ul>`) : html`<div class="card"><p>Rien à raconter pour l’instant.</p></div>`}
${rows.length ? html`<details class="card fold" style="margin-top:22px"><summary>Relevé technique (${rows.length} dernières lignes)</summary><div class="table-wrap"><table><thead><tr><th>Date</th><th>Source</th><th>Offre</th><th>Action</th><th>Résultat</th><th>Erreur</th></tr></thead><tbody>${rows.map((r) => html`<tr><td>${momentFr(r.ts)}</td><td>${r.source ?? ''}</td><td>${r.offer ?? ''}</td><td>${r.action}</td><td>${r.result ?? ''}</td><td>${r.error ?? ''}</td></tr>`)}</tbody></table></div></details>` : ''}`,
  });
}

/** Étiquette d'origine d'une offre (d'après sa source et sa donnée brute). */
export function originTag(j) {
  if (isSpontaneous(j)) return html`<span class="chip" title="Aucune annonce : vous écrivez à l’entreprise de vous-même">Candidature spontanée</span>`;
  const o = originOf(j.source, j.raw);
  const site = o === 'jobspy' ? jobspySiteOf(j.raw) : o === 'alertes' ? alertSiteOf(j.source) : null;
  const also = [].concat((typeof j.raw === 'string' ? safeJson(j.raw, {}) : j.raw ?? j.rawMeta ?? {}).alsoFoundBy ?? []).map((x) => (String(x).startsWith('alert:') ? 'alerte e-mail' : sourceLabel(String(x)))).filter(Boolean);
  const label = o === 'alertes' ? 'Alerte e-mail' : originLabel(o);
  return html`<span class="chip origin-${o}" title="Origine de l'offre">${label}${site ? ` · ${site}` : ''}</span>${also.length ? html`<span class="chip" title="Retrouvée par plusieurs voies : une seule offre, fusionnée">aussi : ${[...new Set(also)].join(', ')}</span>` : ''}${statusChips(j)}`;
}

/** Signaux sur l'état réel de l'annonce : retirée de France Travail, lien mort ou fermée (vérifications locales). */
export function statusChips(j) {
  const meta = j.rawMeta ?? (typeof j.raw === 'string' ? safeJson(j.raw, {}) : j.raw ?? {});
  const gone = meta.absentSince ? html`<span class="chip warn" title="N'apparaît plus dans les résultats de France Travail : l'offre est probablement retirée. Vérifiez la fiche avant de candidater.">${icon('alert')} plus publiée sur France Travail depuis le ${String(meta.absentSince).slice(8, 10)}/${String(meta.absentSince).slice(5, 7)}</span>` : '';
  const checked = meta.linkCheck?.status === 'incertaine' ? html`<span class="chip warn">? fermeture incertaine</span>` : meta.linkCheck?.status === 'expiree' ? html`<span class="chip warn">✗ annonce introuvable (lien mort)</span>` : meta.linkCheck?.status === 'fermee' ? html`<span class="chip warn">✗ annonce fermée sur le site</span>` : '';
  return html`${gone}${checked}`;
}


/** Les sites et l'IA répondent-ils ? Une phrase par connexion ; « connexion » et « résultats » restent deux constats distincts. */
export function healthBody(h, csrf, ret = '') {
  const say = (i) => (i.connection === 'skipped' ? 'pas connecté' : i.connection === 'unknown' ? 'vérification en cours' : i.connection === 'error' ? `ne répond pas (${i.detail})` : i.results === 'empty' ? `répond, mais aucune offre lisible (${i.detail})` : i.level === 'warn' || i.level === 'error' ? `à regarder (${i.detail})` : 'répond');
  return html`${h ? html`<ul class="ok-list">${h.items.map((i) => html`<li${i.level === 'error' ? html` class="no"` : i.level === 'warn' ? html` class="warn"` : i.connection === 'ok' ? '' : html` class="na"`}><b>${i.label}</b> : ${say(i)}</li>`)}</ul><p class="meta">Vérifié le ${dateTimeFr(h.checkedAt)}.</p>` : html`<p class="meta">Aucune vérification pour l'instant.</p>`}
${postForm('/sante/verifier', csrf, html`<input type="hidden" name="ret" value="${ret}"><button>Vérifier maintenant</button>`)}`;
}

/** Durée lisible (« 1 min 20 s »). */
export const durationFr = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')} s`);

/** Barre d'avancement : déterminée si `max` est connu, sinon animée (durée inconnue). */
export function progressBar(value, max) {
  if (!(max > 0)) return html`<div class="bar indet" role="progressbar" aria-label="en cours"><i></i></div>`;
  const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
  return html`<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>`;
}

/** Temps restant estimé d'après le rythme observé ; rien tant que le rythme n'est pas mesurable. */
export function etaOf(done, total, startedAt, nowMs = Date.now()) {
  if (!(total > 0) || !(done > 0) || done >= total || !startedAt) return null;
  const perItem = (nowMs - startedAt) / done;
  return perItem * (total - done);
}


/** Premier démarrage : trois étapes, le reste plus tard. */
export function onboardingPage({ st, csrf, msg, err }) {
  const main = st.steps.filter((x) => x.required || x.recommended);
  const more = st.steps.filter((x) => !x.required && !x.recommended);
  // l'IA est mise en avant tant qu'aucun CV n'est ajouté ; ensuite, la première étape obligatoire restante
  const next = main.find((x) => !x.done && (x.required || !st.steps.some((s) => s.id === 'cv' && s.done))) ?? main.find((x) => !x.done);
  return layout({
    title: 'Démarrage', msg, err,
    body: html`<div class="narrow-page"><h1>Préparons votre recherche</h1>
<p>Quelques étapes, et l’outil cherche pour vous. Rien n’est envoyé sans votre validation.</p>
<ol class="steps3 open-list">${main.map((x) => html`<li${x.done ? html` class="done"` : ''}><div class="t"><b>${x.title}</b><span>${x.detail}</span></div><a class="btn ${x === next ? 'primary' : ''}" href="${x.href}">${x.done ? 'Modifier' : 'Commencer'}</a></li>`)}</ol>
<div class="actions" style="margin-top:18px">${postForm('/demarrage/terminer', csrf, html`<button class="${st.ready ? 'primary' : ''}">${st.ready ? 'Terminer et lancer ma première recherche' : 'Terminer plus tard'}</button>`)}</div>
<div class="sect2" style="margin-top:28px"><h2>Plus tard, si vous voulez</h2><span class="meta">facultatif</span></div>
<ul class="set-list">${more.map((x) => html`<li><a class="set-line" href="${x.href}"><span class="t"><b>${x.title}</b><span>${x.detail}</span></span><span class="val${x.done ? ' ok' : ''}">${x.done ? '✓ fait' : 'à faire'}</span></a></li>`)}</ul></div>`,
  });
}

/** Toutes les offres : titre, une ligne de filtres, une page de résultats à la fois, entretien de la liste en bas. */
export { esc };

/** Marque-page « Envoyer à mon agent » : envoie à l'aperçu local le texte de la fiche ouverte dans VOTRE navigateur (rien n'est enregistré sans votre validation). */
export const bookmarkletHref = (origin) => {
  const code = `(function(){var t=(document.body&&document.body.innerText||'').slice(0,60000);try{navigator.clipboard.writeText(t)}catch(e){}var f=document.createElement('form');f.method='post';f.action='${origin}/importer-annonce';f.target='_blank';[['url',location.href],['title',document.title],['text',t]].forEach(function(p){var i=document.createElement('textarea');i.name=p[0];i.value=p[1];f.appendChild(i)});document.body.appendChild(f);f.submit();f.remove()})()`;
  return `javascript:${encodeURIComponent(code)}`;
};

/** Aperçu avant enregistrement d'une annonce envoyée par le marque-page (aucune écriture tant que vous n'avez pas validé). */
export function importPage({ url, title, text, match, csrf, msg, err }) {
  return layout({
    title: 'Importer une annonce', msg, err,
    body: html`<p class="crumb"><a href="/add">← Ajouter une offre</a></p><h1>Importer l'annonce</h1>
${match ? html`<div class="msg" role="status">Cette annonce correspond à l'offre déjà suivie <a href="/offer/${match.id}"><b>${match.title}</b> · ${match.company}</a> : son texte sera complété (pas de doublon).</div>` : html`<div class="msg" role="status">Nouvelle annonce : elle sera ajoutée à vos offres.</div>`}
${postForm('/importer-annonce/enregistrer', csrf, html`<input type="hidden" name="url" value="${url}"><input type="hidden" name="offer_id" value="${match?.id ?? ''}">
<label for="t">Intitulé</label><input type="text" id="t" name="title" value="${match?.title ?? title}">
<label for="d">Texte de l'annonce (relisez, retirez ce qui n'en fait pas partie)</label><textarea id="d" name="description" rows="18">${text}</textarea>
<p><button class="primary">Enregistrer l'annonce</button> <a class="btn" href="/add">Annuler</a></p>`)}`,
  });
}


/** L'essentiel d'une annonce : la liste des missions si elle existe, sinon les premières phrases. Mots de l'annonce, jamais réécrits. */
export function adEssential(text) {
  const blocks = adBlocks(text);
  const at = blocks.findIndex((b) => b.kind === 'h' && /mission|poste|r[ôo]le|responsabilit/i.test(b.text));
  const list = blocks.slice(Math.max(0, at)).find((b) => b.kind === 'ul') ?? null;
  if (list) return { title: at >= 0 && blocks.indexOf(list) > at ? blocks[at].text : 'Dans l’annonce', items: list.items.slice(0, 6), all: blocks.length === 1 && list.items.length <= 6 };
  const p = blocks.filter((b) => b.kind === 'p').map((b) => b.text).join(' ');
  return { text: p.length > 420 ? `${p.slice(0, p.lastIndexOf(' ', 420))}…` : p, all: p.length <= 420 };
}

/** Trier une par une : une offre à la fois, l'essentiel de l'annonce, trois boutons nommés. Glisser et les flèches font la même chose. */
export function swipePage({ cards, total, back, csrf, msg, err }) {
  const card = (x, i) => {
    const j = x.offer;
    const ad = adEssential(j.description);
    const act = (path, kind, pic, label, cls = '') => html`<form method="post" action="/swipe/${j.id}/${path}" data-sort="${kind}">${csrfField(csrf)}<input type="hidden" name="back" value="${back}"><button class="${cls}" title="${label}"><span class="round">${icon(pic)}</span><span>${label}</span></button></form>`;
    return html`<article class="card swipe-card sort-card" data-id="${j.id}" ${i ? raw('hidden') : ''}>
<span class="swipe-stamp keep">PRÉPARER</span><span class="swipe-stamp skip">PAS INTÉRESSÉ</span>
<div class="sort-head">${scoreBadge(x.app.match_score)}<div><h2><a href="/offer/${j.id}">${j.title}</a></h2><p class="meta">${offerMeta(j, x.app)}</p><p class="meta">${publishedLine(j)}</p></div></div>
${whyLine({ score: x.app.match_score, wants: x.wants ?? [] })}
<div class="ad">${ad.items ? html`<h3>${ad.title}</h3><ul>${ad.items.map((t) => html`<li>${t}</li>`)}</ul>` : html`<p>${ad.text || 'Pas de description.'}</p>`}</div>
${j.rawMeta?.incomplete ? html`<p class="msg">Cette annonce est incomplète. <a href="/offer/${j.id}#completer">La récupérer</a></p>` : ad.all ? '' : html`<details class="read-all"><summary>Lire toute l’annonce</summary>${adText(j.description)}</details>`}
<p class="read-all">${adMain(j)}</p>
<div class="swipe-bar">${act('ecarter', 'skip', 'close', 'Pas intéressé')}${act('garder', 'pass', 'skip', 'Plus tard')}${act('retenir', 'keep', 'tick', 'Préparer', 'go')}</div></article>`;
  };
  return layout({
    title: 'Trier une par une', msg, err,
    body: html`<p class="crumb"><a href="/all">← Offres</a></p><div class="page-head"><h1>Trier une par une</h1></div>
<p class="swipe-count meta" id="swipe-count" data-total="${total}">À trier : <b id="swipe-left">${cards.length}</b> · Préparées : <span id="swipe-kept">0</span> · Plus tard : <span id="swipe-later">0</span> · Écartées : <span id="swipe-skipped">0</span> <button type="button" class="linkish" id="swipe-undo" hidden>${icon('undo')} Annuler</button></p>
<p class="swipe-hint meta">Glissez la carte à droite pour préparer, à gauche pour écarter.</p>
${cards.length ? html`<div class="swipe-stack" id="swipe-stack">${cards.map(card)}</div>` : ''}
<div class="card sort-card" id="swipe-end" ${cards.length ? raw('hidden') : ''}><p><b>Tout est trié.</b></p><p><a href="/all">Retour aux offres</a></p></div>`,
  });
}

/** Page « Affichage » (bulle de Réglages) : suivre l'ordinateur (défaut) ou garder un seul mode (le bouton de la barre du haut disparaît). */
export function affichagePage({ csrf, current = 'auto', msg, err }) {
  return layout({ title: 'Affichage', msg, err, body: html`${settingsBack}<h1>Affichage</h1>${themeSettingsForm({ csrf, current })}` });
}

export function themeSettingsForm({ csrf, current = 'auto' }) {
  const opt = (v, label) => html`<label class="check"><input type="radio" name="mode" value="${v}" ${current === v ? raw('checked') : ''}> ${label}</label>`;
  return html`<div class="card"><p class="meta" style="margin-top:0">Par défaut, l’affichage suit le réglage de votre ordinateur. Le bouton Nuit / Jour de la barre du haut permet de changer à tout moment ; il disparaît si vous gardez un seul mode. Ce réglage vaut pour ce navigateur.</p><form method="post" action="/reglages/affichage">${csrfField(csrf)}${opt('auto', 'Suivre l’ordinateur (recommandé)')}${opt('dark', 'Toujours en mode nuit')}${opt('light', 'Toujours en mode jour')}<div class="actions"><button class="primary">Enregistrer</button></div></form></div>`;
}

export { aiPage } from './views-ia.js';
export { documentsPage } from './views-documents.js';
export { profilePage, cvFichePage } from './views-profil.js';
export { dossierPage, ongletOf } from './views-dossier.js';
export { mailboxPage, accountsPage, addAccountPage } from './views-messagerie.js';
export { settingsPage, reglagesPage, aggregatorsPage, effacerPage } from './views-settings.js';
export { diagnosticPage, configurationPage, updatePage } from './views-maintenance.js';

/** Onglets partagés (ex. Offres / Candidatures, Analyse / Améliorations). */
/** Onglets soulignés, les mêmes sur toutes les pages. `items` : [adresse, libellé, nombre facultatif]. */
export const tabs = (items, current, label = 'Sections') => html`<nav class="utabs" aria-label="${label}">${items.map(([href, l, count]) => html`<a href="${href}"${href === current ? raw(' class="on" aria-current="page"') : ''}>${l}${count === undefined || count === null ? '' : html` <small>${count}</small>`}</a>`)}</nav>`;

/** Page « Comment ça marche » : la seule documentation utilisateur (reflet de docs/COMMENT-CA-MARCHE.md). */
export function aidePage() {
  return layout({
    title: 'Comment ça marche',
    body: html`${settingsBack}<h1>Comment ça marche</h1>
<p class="meta">Un assistant de recherche d'emploi <b>local</b> : tout reste sur votre ordinateur. <b>Rien n'est envoyé sans votre validation.</b></p>
<h2>Au quotidien</h2>
<div class="card"><ol>
<li><b>Accueil</b> (le logo « Cap Poste », en haut) : les offres à regarder en premier, votre <a href="/reglages/objectif">objectif</a>, ce qu’il y a à faire et ce qui arrive. « Chercher de nouvelles offres » lance la recherche.</li>
<li><b>Offres</b> : la liste à gauche, l’annonce à droite. Cherchez un mot (poste, entreprise, logiciel), triez, filtrez par date, note, lieu ou télétravail, puis choisissez : préparer, garder pour plus tard ou pas intéressé. Chaque note est expliquée. « Enregistrer cette recherche » garde vos filtres et compte les offres arrivées depuis votre dernière visite. « Trier une par une » montre une offre à la fois.</li>
<li><b>Candidatures</b> : préparez une offre, relisez la lettre, validez, puis envoyez par e-mail ou postulez sur le site. Chaque offre a une seule page et trois onglets : l'annonce, ma candidature (CV, lettre, e-mail) et le suivi (réponses, entretien, contacts, notes).</li>
<li><b>Profil</b> : qui vous êtes et ce qui manque, vos expériences, formations, compétences et coordonnées, puis vos CV, modèles de lettre et réalisations. Vous corrigez ce que l'outil a compris. Supprimer un CV l'efface définitivement.</li>
<li><b>Organisation</b> : votre pense-bête sur une seule page. Écrivez, puis choisissez « À faire » ou « Note » ; les listes sont en dessous. « La semaine », « Mon bilan » et « Modèles de listes » sont en haut de la page.</li>
<li><b>Analyse</b> : vos quatre chiffres, où en sont vos candidatures, ce qu’il faut retenir, ce qui fonctionne le mieux et les compétences que les annonces demandent.</li></ol></div>
<h2>Réglages</h2>
<div class="card"><ul>
<li><a href="/settings">Métiers et zone</a> : métiers, départements ou distance, contrats, âge des offres.</li>
<li><a href="/reglages/suivi">Suivi sans nouvelles</a> : au bout de combien de temps une candidature sans réponse sort du suivi toute seule.</li>
<li><a href="/ia">Intelligence artificielle</a> : choisissez quelle IA fait quoi parmi celles connectées ; sans IA, des règles locales prennent le relais.</li>
<li><a href="/comptes">Comptes e-mail</a> : lecture des réponses (lecture seule) et envoi des candidatures validées.</li>
<li><a href="/agregateurs">Sites d'emploi</a> : France Travail, sites d'emploi français (Meteojob, Talent.com, ProfilCulture, HelloWork…) et pages carrière d'entreprises. APEC et Welcome to the Jungle : en collant le lien d'une annonce.</li>
<li><a href="/reglages/telephone">Téléphone</a> : ouvrir l'application sur un iPhone ou un Android, par une liaison chiffrée (Tailscale). Éteint par défaut ; l'ordinateur doit rester allumé.</li>
<li><a href="/diagnostic">Diagnostic</a> : état de l'application ; contrôle automatique réglable (jamais par défaut).</li>
<li><a href="/maj">Mise à jour</a> : une fenêtre propose la nouvelle version ; un clic installe, vérifie et redémarre. Pas de retour en arrière ; « Réinstaller proprement » répare une installation abîmée.</li>
<li><a href="/reglages/effacer">Effacer des données</a> : vider la liste d'offres ou tout effacer, avec confirmation.</li></ul></div>
<h2>Garanties</h2>
<div class="card"><p>Aucune candidature sans validation humaine · aucun contournement de CAPTCHA ou de protection · mots de passe et clés chiffrés · <code>.env</code> et <code>data/</code> jamais commités · lecture des sites à petite vitesse, arrêtée au premier refus.</p></div>
<h2>Raccourcis clavier</h2>
<div class="card"><p>Sur les listes d'offres : <kbd>j</kbd>/<kbd>k</kbd> suivante/précédente · <kbd>Entrée</kbd> ouvrir · <kbd>?</kbd> aide. Dans « Trier une par une » : <kbd>→</kbd> préparer, <kbd>←</kbd> pas intéressé. Aucune touche n'approuve ni n'envoie.</p></div>`,
  });
}
