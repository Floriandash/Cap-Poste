/**
 * THÈME : papier clair et chaud, encre bleu nuit, bleu vif réservé aux actions ; mode nuit bleu profond.
 * Une seule police, Inter (libre, SIL OFL), servie par l'application.
 * Chargé en dernier : c'est ici que se règlent couleurs, arrondis, barre du haut et tableau de bord.
 */
const DARK = '--bg:#0a1030;--card:#121a45;--ink:#f5f2ec;--mute:#a9b0d6;--line:#28326b;--field:#5a66a8;--brand:#a3b4ff;--brand2:#a3b4ff;--accent:#a3b4ff;--cta:#3f5bff;--deep:#1a2769;--deep-ink:#ffffff;--deep-mute:#c3caf0;--deep-line:#33439a;--ok:#5fdca6;--warn:#f3bd6c;--bad:#ff9a9f;--chip:#1e2860;--grad:var(--cta);--shadow:0 4px 24px rgba(0,0,0,.28)';
export const THEME_CSS = `
@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:swap;src:url(/static/fonts/inter-latin-wght-normal.woff2) format('woff2')}
:root{--bg:#f9f8f6;--card:#ffffff;--ink:#171417;--mute:#625d66;--line:#ece4da;--field:#a8a1a6;--brand:#2545ff;--brand2:#2545ff;--accent:#2545ff;--cta:#2545ff;--deep:#0c1754;--deep-ink:#ffffff;--deep-mute:#c9cff0;--deep-line:#2a3680;--ok:#0a7350;--warn:#8f5400;--bad:#bd2b3a;--chip:#eaebf8;--grad:var(--cta);--shadow:0 4px 24px rgba(12,23,84,.06)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK}}}
:root[data-theme="dark"]{${DARK}}

/* — Base */
body{font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.6;background:var(--bg)}
main.wrap,body>.wrap{max-width:1120px}.wrap{padding-left:max(20px,env(safe-area-inset-left));padding-right:max(20px,env(safe-area-inset-right))}
h1{font-size:24px;font-weight:650;line-height:1.25;letter-spacing:-.015em;margin:26px 0 14px;text-wrap:balance}h1 .meta,h1 .pill{letter-spacing:0;vertical-align:middle}
h2{font-size:19px;font-weight:600;letter-spacing:-.02em;margin:32px 0 12px}h3{font-size:15.5px;font-weight:600;letter-spacing:-.01em}.sect-h h2,.best-head h2,.stats-head h2,.best h2,.home-stats h2{font-size:19px}
b,strong{font-weight:600}.lead{font-size:16.5px;max-width:720px;margin:0 0 20px}.crumb{margin:22px 0 -18px;font-size:14px}.crumb a{text-decoration:none}
a{text-underline-offset:3px;text-decoration-thickness:1px}.sect-h a,.best-head a,.stats-head a{text-decoration:none;font-weight:500}.sect-h a:hover,.best-head a:hover{text-decoration:underline}
.card,.stat,.today{border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:20px 22px;margin:12px 0}.stat{margin:0;padding:16px 18px}.stat b{background:none;-webkit-text-fill-color:currentColor;color:var(--ink);font-weight:650;letter-spacing:-.02em;font-size:27px;line-height:1.15}.stats.slim .stat b{font-size:25px}
.lines>li{padding:13px 0}.lines .t a{color:var(--ink)}.lines .t a:hover{color:var(--brand)}
.msg,.card.notice,.sugg{border:1px solid var(--line);border-left:0;border-radius:16px;box-shadow:inset 4px 0 0 var(--brand);background:var(--chip);padding:14px 20px}.msg.err{border-color:var(--line);box-shadow:inset 4px 0 0 var(--bad);background:color-mix(in srgb,var(--bad) 8%,var(--card))}.msg.warn,.sugg{box-shadow:inset 4px 0 0 var(--warn);background:color-mix(in srgb,var(--warn) 8%,var(--card))}
footer{border:0;margin-top:44px;padding:26px 0 40px}

:is(.card,.msg,.card>form)>:is(h2,h3,p,label,ul,form,fieldset):first-child{margin-top:0}:is(.card,.msg)>:is(p,ul,.actions,details):last-child{margin-bottom:0}.card>details.fold{margin:0}
.actions{align-items:center;gap:10px}.row .btn,.row button{white-space:nowrap}

/* — Actions : un bleu plein pour l'action principale, le reste en contour */
.btn,button{border-radius:100px;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:8px 18px;font-size:14px;font-weight:500;line-height:1.45;box-shadow:none}.btn:hover,button:hover{background:var(--chip);border-color:var(--chip);transform:none}
.btn.primary,button.primary{background:var(--cta);border-color:var(--cta);color:#fff;box-shadow:none}.btn.primary:hover,button.primary:hover{background:var(--cta);border-color:var(--cta);filter:brightness(1.12)}
:is(.job,.best-card) .btn.primary,:is(.job,.best-card) button.primary{background:transparent;border-color:var(--brand);color:var(--brand)}:is(.job,.best-card) .btn.primary:hover,:is(.job,.best-card) button.primary:hover{background:var(--cta);border-color:var(--cta);color:#fff;filter:none}
button:disabled{opacity:.5;cursor:default}button.danger,.btn.danger{color:var(--bad)}button.link{border:0;background:none}
/* choix affiché (onglets) : encre pleine, jamais confondu avec une action */
:is(.tabs,.vues-bar,.vues,.org-modes) .btn.primary,.tab.on,.review-tabs a.on{background:var(--deep);border-color:var(--deep);color:var(--deep-ink)}:is(.tabs,.vues-bar) .btn.primary:hover{background:var(--deep);border-color:var(--deep)}
input:is([type=text],[type=url],[type=tel],[type=password],[type=email],[type=number],[type=date],[type=time],[type=datetime-local]),select,textarea{border:1px solid var(--field);border-radius:12px;padding:10px 14px;background:var(--card);color:var(--ink)}select{padding-right:10px}.filters select,.filters input{padding:8px 14px;border-radius:100px;font-size:14px}textarea{border-radius:16px;line-height:1.6}
.metiers summary{border-radius:100px;padding:8px 18px;font-weight:500}.more-pop .btn,.more-pop button{border-radius:10px}.x-btn{background:transparent;border:0}
.chip,.pill,.tag,.band{border-radius:16px;font-size:12px;font-weight:500;padding:3px 10px}.pic-badge,.logo{border-radius:10px}.bar{height:8px;border-radius:8px}.bar i{background:var(--cta);border-radius:8px}
.step span{background:var(--deep);color:var(--deep-ink)}

/* — Barre du haut */
header{background:color-mix(in srgb,var(--bg) 88%,transparent);border-bottom:1px solid transparent;padding-top:env(safe-area-inset-top)}
header .wrap{max-width:1320px}.updbar{padding:12px 0 4px}.brand{font-size:16px;font-weight:650;letter-spacing:-.02em}.brand img{width:30px;height:30px;border-radius:8px}
.tiles{padding:4px 0 10px}.tiles a,.tiles a.on{border-radius:100px;font-weight:500;box-shadow:none;transform:none;border:0}.tiles a{color:var(--mute)}.tiles a:hover{transform:none;background:var(--chip)}.tiles a.on{background:var(--chip);color:var(--brand);font-weight:600}
.gsearch input[type=search]{background:var(--card);border:1px solid var(--line);padding:8px 16px}.updbar .bell,.updbar .theme-btn{height:38px;line-height:36px;display:inline-flex;align-items:center}:root .updbar .theme-to-light{display:none}:root[data-theme="dark"] .updbar .theme-to-light{display:inline-flex}:root[data-theme="dark"] .updbar .theme-to-dark{display:none}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .updbar .theme-to-light{display:inline-flex}:root:not([data-theme="light"]) .updbar .theme-to-dark{display:none}}
.updbar .upd-red{background:var(--cta);color:#fff;padding:8px 16px;font-size:13px}.upd-news{border-left:1px solid var(--line);box-shadow:var(--shadow),inset 4px 0 0 var(--cta)}
@media (min-width:1200px){header .wrap{display:flex;align-items:center;flex-wrap:wrap;gap:0 14px;padding-top:12px;padding-bottom:12px}header .updbar{display:contents}.brand{order:1;margin-right:6px}.navbar{order:2;flex:1 1 0;min-width:0}.tiles{display:flex;justify-content:center;gap:2px;padding:0}.tiles a{padding:9px 12px;white-space:nowrap}.tiles .pic{display:none}.updbar>form.gsearch{order:3}.updbar>.bell{order:4}.updbar>.theme-btn{order:5;margin:0}.gsearch input[type=search]{width:170px}.updbar>.upd-red{order:6;flex:1 1 100%;text-align:center;border-radius:12px;margin-top:10px;padding:10px 16px}}

/* — Tableau de bord */
.display{font-family:var(--serif);font-size:46px;line-height:1.05;letter-spacing:-.02em;margin:0;text-wrap:balance}
.home-stats .stats.slim{grid-template-columns:repeat(6,minmax(0,1fr))}.home-stats .stat{grid-column:span 2}.home-stats .stat:nth-child(-n+2){grid-column:span 3}.bell .badge{color:#fff}:root[data-theme="dark"] .bell .badge{color:#2a0509}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .bell .badge{color:#2a0509}}

.now .card{border:1.5px solid var(--cta)}.now .lines>li:first-child .t{font-size:16.5px}.num{border-radius:16px;font-weight:600}
.card.goal{background:var(--deep);border-color:var(--deep-line);color:var(--deep-ink);display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 18px;align-items:center;padding:22px 24px;margin:0}.card.goal .meta{color:var(--deep-mute)}.card.goal b{align-self:end;font-size:16px}.card.goal p{margin:0;align-self:start}.gauge{grid-row:1/span 2;width:92px;height:92px;border-radius:50%;display:grid;place-items:center;font-weight:650;letter-spacing:-.03em;font-size:30px;line-height:1;background:radial-gradient(closest-side,var(--deep) calc(100% - 9px),transparent calc(100% - 8px)),conic-gradient(#8ea2ff calc(var(--p)*1%),var(--deep-line) 0)}.gauge small{font-size:12px;font-weight:500;letter-spacing:0;color:var(--deep-mute)}

.status-dot{font-size:12.5px}

/* — Offres : la fiche à gauche, l'action à droite */
.job{padding:18px 22px}.job h3 a{font-size:16.5px}.job>div:not(.score)>.meta{margin-top:4px}
@media (min-width:860px){.job>div:not(.score){display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:20px;align-items:center}.job>div:not(.score)>*{grid-column:1}.job>div:not(.score)>.actions{grid-column:2;grid-row:1/span 4;margin:0;justify-content:flex-end;flex-wrap:nowrap}.job .actions>.more-menu .more-pop{left:auto;right:0}}

/* — Réglages, calendrier, listes */
.hub{grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}.hubcard{margin:0;gap:8px}.hubcard:hover{border-color:var(--brand)}.hubcard .pill{align-self:flex-start}.hubcard .pic{color:var(--brand);display:inline-grid;place-items:center;width:42px;height:42px;border-radius:12px;background:var(--chip);font-size:19px}.hubcard b{font-size:16px;letter-spacing:-.01em}.setgroup{margin:34px 0}
.cal-head{color:var(--mute)}.cal-item .meta{color:inherit;opacity:1}.cal-day{border-radius:12px;border-color:var(--line)}.cal-day.today{border-color:var(--cta)}.kb-card,.srow,ol.steps li,.pick label,.level,.uppop .box,.more-pop,.metiers[open]>div,.swipe-card{border-radius:16px}.kb-card{border-color:var(--line)}
td,th{padding:10px 8px}th{font-weight:600;color:var(--mute);font-size:13px}details summary{color:var(--ink)}details.fold>summary b{font-weight:600}pre.text,.review-text{border-radius:12px}iframe{border-radius:16px}
.review-text{background:var(--bg)}

/* — Téléphone : appairage */
.pairing{display:flex;gap:28px;align-items:center;flex-wrap:wrap}.qr{width:220px;height:220px;border-radius:16px;border:1px solid var(--line);flex:none}.pairing>div{flex:1 1 260px}.paircode,input[type=text].paircode{font:600 30px/1.2 ui-monospace,Consolas,Menlo,monospace;letter-spacing:.08em;margin:8px 0}input[type=text].paircode{text-align:center;text-transform:uppercase;padding:14px;margin:0 0 16px}.install ol{margin:8px 0 0;padding-left:20px}.install li{margin:6px 0}
.bare main{max-width:460px;padding-top:max(48px,env(safe-area-inset-top))}.bare .card button{width:100%;padding:13px}

@media (max-width:720px){header{background:var(--bg)}.updbar{padding:10px 0}.updbar .upd-red{order:9;flex:1 1 100%;text-align:center}.updbar{flex-wrap:wrap}.wrap{padding-left:16px;padding-right:16px}h1{font-size:21px;margin:16px 0 12px}.display{font-size:36px}.navbar{background:var(--card)}.navbar .tiles a.on{font-weight:600}.display{margin-bottom:16px}.metiers{width:100%}.metiers summary{text-align:center}
.card,.today{padding:16px}.job{padding:16px}.btn,button{padding:10px 18px}.gauge{width:80px;height:80px;font-size:28px}input,select,textarea{font-size:16px!important}}
@media (max-width:640px){.lines .go .btn,.lines .go button{padding:9px 14px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation-duration:.01ms!important}}

.row.site .meta a{white-space:normal;overflow-wrap:anywhere}
@media (max-width:640px){.row.site{flex-wrap:wrap;align-items:flex-start}.row.site>.t{flex:1 1 100%}.row.site .actions{margin:0}}
.crumb{margin:18px 0 -10px;font-size:14px}.crumb a{color:var(--mute)}
.setup{margin:0 0 8px}.setup h2{margin-top:0}.setup ul{list-style:none;margin:0;padding:0}.setup li{display:flex;align-items:center;gap:14px;padding:10px 0;border-top:1px solid var(--line)}.setup li:first-child{border-top:0}.setup li .t{flex:1;min-width:0}
.savebar{position:sticky;bottom:0;z-index:5;display:flex;align-items:center;gap:14px;margin-top:20px;padding:14px 0;background:var(--bg);border-top:1px solid var(--line)}
.metier-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.metier-head p{margin:0;flex:1 1 260px}.metier-head .actions{margin:0}.metier-foot{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;margin-top:12px}
.agegrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:0 28px}.agegrid label{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0;padding:6px 0}.agegrid input[type=text]{width:72px;text-align:center}
.assoc-pick{display:flex;gap:8px;flex-wrap:wrap}.assoc-pick select{width:auto;max-width:230px}
@media (max-width:640px){.row.assoc{flex-wrap:wrap}.row.assoc>.t{flex:1 1 100%}.assoc-pick,.assoc-pick select{width:100%;max-width:none}}
@media (max-width:720px){.savebar{bottom:calc(74px + env(safe-area-inset-bottom));padding:10px 0}.savebar .primary{flex:1}.savebar .meta{display:none}}
.hublist{padding:4px 20px}.hubline{display:flex;align-items:center;gap:14px;padding:13px 0;border-top:1px solid var(--line);color:var(--ink);text-decoration:none}.hubline:first-child{border-top:0}.hubline .pic{color:var(--mute);font-size:18px;display:inline-grid}.hubline .t{flex:1;min-width:0}.hubline .t b{margin-right:10px;font-weight:600}.hubline:hover b{color:var(--brand)}.hublist.danger .hubline b,.hublist.danger .pic{color:var(--bad)}
@media (max-width:640px){.hubline{flex-wrap:wrap;row-gap:4px}.hubline .t b{display:block}.row.assoc{flex-wrap:wrap}.row.assoc>.t{flex:1 1 100%}.assoc-pick,.assoc-pick select{width:100%;max-width:none}.setup li{align-items:flex-start}}
.hubcard .pill,.metier-head .pill:first-child,.card>p>.pill:first-child{margin-left:0}

/* — Page d'une offre et de sa candidature */
.dossier-head{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:18px;align-items:start;margin:22px 0 14px}.dossier-head h1{margin:0 0 4px}.dossier-head .actions{margin:0;flex-wrap:nowrap}.dossier-head .fiche-chips{margin-top:8px}.dossier-head p{margin:8px 0 0}
.next{border-color:var(--brand)}.next h2{margin:0 0 4px}.next p{margin:0 0 4px}.next.warn-card{border-color:var(--warn)}.next .actions form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.next select{width:auto;max-width:100%}
h2.sec{margin:26px 0 10px}.part>summary{cursor:pointer;display:flex;align-items:baseline;gap:10px;list-style:none}.part>summary::-webkit-details-marker{display:none}.part>summary::before{content:"";flex:none;width:7px;height:7px;border:solid var(--mute);border-width:0 2px 2px 0;transform:rotate(-45deg);transition:transform .15s;align-self:center}.part[open]>summary::before{transform:rotate(45deg)}
.part>summary h2,.part>summary h3{margin:0;font-size:17px}.part[open]>summary{margin-bottom:12px}.doc-head h3{margin:0}.cvline p{margin:6px 0 0}
@media (max-width:720px){.dossier-head{grid-template-columns:auto minmax(0,1fr);gap:12px}.dossier-head .actions{grid-column:1/-1}.next select{width:100%}.next .actions form{flex:1 1 100%}.next .actions form .primary{flex:1}}
.part{padding-top:14px;padding-bottom:14px}.part>summary{margin:0;padding:2px 0}.part .card{box-shadow:none}
@media (min-width:721px){.dossier-head .actions>.more-menu .more-pop{left:auto;right:0}}

/* — Icônes dans les textes courts */
:is(.chip,.pill,.btn,button,.cal-item,.hero .chips a) .ico{width:16px;height:16px;vertical-align:-3px}:is(.pill,.chip) .ico{width:13px;height:13px;vertical-align:-2px}.cal-item .ico{width:12px;height:12px;vertical-align:-2px}.cal-item .chk .ico{width:14px;height:14px}.chk .ico,.ck-btn .ico{display:block;width:18px;height:18px}.theme-btn .ico{width:15px;height:15px;margin-right:4px}button.chk{border:0;background:none;box-shadow:none;padding:4px 8px 4px 2px;color:var(--mute)}button.chk:hover{color:var(--brand)}
/* — Accueil et Documents */
.late{color:var(--bad);font-weight:600}
.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:0 20px}.row>.actions>.more-menu .more-pop{left:auto;right:0}.pop-form{display:grid;gap:4px;padding:6px 10px}
@media (max-width:640px){.row>.actions:has(>.more-menu){justify-content:flex-end}}
/* — Sélecteurs, cases et interrupteurs : le même dessin partout, sur tous les navigateurs */
select:not([multiple]):not([size]){-webkit-appearance:none;appearance:none;padding-right:34px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8'%3E%3Cpath d='M1 1.5 6 6.5 11 1.5' fill='none' stroke='%238a8f9c' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;background-size:12px;cursor:pointer;text-overflow:ellipsis}
select:hover,input[type=checkbox]:hover,input[type=radio]:hover{border-color:var(--brand)}
input[type=checkbox],input[type=radio]{-webkit-appearance:none;appearance:none;display:inline-grid;place-content:center;width:19px;height:19px;margin:0 6px 0 0;padding:0;flex:none;vertical-align:-4px;border:1.5px solid var(--field);border-radius:6px;background:var(--card);cursor:pointer}
input[type=radio]{border-radius:50%}
input[type=checkbox]:checked{background:var(--cta);border-color:var(--cta)}
input[type=checkbox]:checked::after{content:"";width:5px;height:9px;margin-top:-2px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
input[type=radio]:checked{border:6px solid var(--cta)}
input:is([type=checkbox],[type=radio]):focus-visible{outline:2px solid var(--brand);outline-offset:2px}
input[type=checkbox].toggle{position:relative;width:42px;height:24px;border-radius:999px;border:0;background:var(--field);transition:background .15s}
input[type=checkbox].toggle::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;margin:0;border:0;border-radius:50%;background:#fff;transform:none;transition:transform .15s}
input[type=checkbox].toggle:checked{background:var(--cta)}
input[type=checkbox].toggle:checked::after{transform:translateX(18px)}
.switch-line{display:flex;align-items:center;gap:10px}
.seg{display:flex;flex-wrap:wrap}.seg legend{margin:0 0 6px;padding:0;font-weight:600}.seg label{position:relative;margin:0;padding:9px 20px;border:1px solid var(--field);background:var(--card);cursor:pointer;font-weight:600}
.seg label:first-of-type{border-radius:999px 0 0 999px}.seg label:last-of-type{border-radius:0 999px 999px 0;border-left:0}
.seg input{position:absolute;opacity:0;width:100%;height:100%;top:0;left:0;margin:0}
.seg label:has(input:checked){background:var(--cta);border-color:var(--cta);color:#fff}.seg label:has(input:focus-visible){outline:2px solid var(--brand);outline-offset:2px}
input[type=file]::file-selector-button{font:inherit;font-weight:600;margin-right:10px;padding:8px 14px;border:1px solid var(--field);border-radius:999px;background:var(--card);color:var(--ink);cursor:pointer}
input[type=search]{-webkit-appearance:none;appearance:none}
`;
