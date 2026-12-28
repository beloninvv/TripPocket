export const overviewStyles = `
.report { overflow-wrap:anywhere; font-size:16px }
.report .up { color:var(--negative) }
.report .down { color:var(--positive) }
.report h2 { font-size:21px; font-weight:650; letter-spacing:-.038em; line-height:1.2 }
.report h3 { margin:20px 0 6px; font-size:17px; font-weight:600 }
.report b { font-weight:580; text-align:right }
.report p, .report small { display:block; font-size:14px; color:var(--sub); margin-top:4px; line-height:1.4; letter-spacing:-.012em }
.report .report-head { flex-wrap:nowrap; gap:8px }
.report-heading { display:flex; align-items:center; gap:8px; min-width:0 }
.report-heading h1 { min-width:0 }
.report-heading:has(.report-circle) h1 { font-size:clamp(23px,6.4vw,29px) }
.report-head-actions { display:flex; align-items:center; gap:8px; flex:none }
.report-circle { width:39px; height:39px; border-radius:50%; display:grid; place-items:center; flex:none; background:var(--glass)!important; box-shadow:inset 0 1px 1px var(--hair),inset 0 0 0 .8px var(--line),var(--depth); backdrop-filter:blur(20px) saturate(155%); -webkit-backdrop-filter:blur(20px) saturate(155%) }
.report-filter { position:relative }
.report-filter[data-active=true] { color:var(--accent) }
.report-filter i { position:absolute; width:6px; height:6px; border-radius:50%; right:6px; top:5px; background:var(--accent) }
.report-mode { position:relative; display:inline-flex; align-items:center; gap:6px; color:var(--accent); min-height:38px; max-width:100%; font-size:15px; margin-bottom:12px; padding:0 12px; border-radius:24px; background:var(--glass); box-shadow:inset 0 0 0 1px var(--line) }
.report-mode span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.report-mode select { position:absolute; inset:0; width:100%; opacity:0 }
.report-mode:focus-within { outline:2px solid var(--accent) }
.report-tabs { display:flex; padding:4px; gap:2px; background:var(--wash); border-radius:24px; margin-bottom:15px }
.report-tabs button { flex:1; min-height:36px; border-radius:20px; font-size:clamp(13px,3.8vw,15px); font-weight:540; color:var(--sub); white-space:nowrap }
.report-tabs [aria-pressed=true] { color:var(--ink); background:var(--surface); box-shadow:0 1px 4px #0001; font-weight:630 }
.report-line { display:flex; justify-content:space-between; align-items:center; gap:9px; width:100%; min-height:45px; padding:5px 0; text-align:left }
.report-line b { flex-shrink:0; max-width:55% }
.report-range { color:var(--sub); font-size:14px; padding:0; min-height:32px; gap:6px }
.report-range .tp-month { margin:0 -8px 0 0; font-size:14px }
.report-range .tp-month button { min-width:26px; min-height:32px }
.report-range .tp-month button:nth-child(2) { white-space:nowrap }
.report-tools { padding:3px 15px; border-radius:24px; margin:0 0 15px; background:var(--glass); box-shadow:inset 0 0 0 1px var(--line); backdrop-filter:blur(20px) }
.report-tools label { display:flex; align-items:center; gap:12px; min-height:51px; font-size:16px; cursor:pointer }
.report-tools label+label { border-top:1px solid var(--line) }
.report-tools select { color:var(--accent); margin-left:auto; max-width:72%; text-overflow:ellipsis }
.report-tools input { appearance:auto; width:20px; height:20px; accent-color:var(--accent) }
.report-chart-card, .report-totals, .report-breakdown-card, .report-section, .report .insights { background:var(--surface); border-radius:24px; box-shadow:var(--depth),inset 0 0 0 1px var(--hair) }
.report-chart-card { padding:16px; margin-bottom:12px }
.report-chart-card .report-amount { margin:1px 0 0 }
.report-amount { font-size:clamp(33px,10.5vw,42px); letter-spacing:-.052em; font-weight:650; line-height:1.15; margin:4px 0 8px }
.report-active-filters { font-size:14px!important }
.report-bars { display:flex; height:89px; margin:14px 0 5px; overflow-x:auto; user-select:none; -webkit-user-select:none; background:repeating-linear-gradient(to top,var(--line) 0 1px,transparent 1px 33.33%); scrollbar-width:thin }
.report-bars button { min-width:6px; flex:1; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; height:100%; padding:0 1.5px; touch-action:inherit }
.report-bars i { width:100%; max-width:30px; min-height:3px; border-radius:6px; background:var(--accent); opacity:.43 }
.report-bars i.peak,.report-bars button:hover i,.report-bars button[aria-pressed=true] i { opacity:1 }
.report-bars button[aria-pressed=true] { background:var(--soft); border-radius:6px }
.report-axis { color:var(--sub); font-size:12px; white-space:nowrap; gap:4px; min-height:34px; padding:0 }
.report-axis button { color:var(--accent); display:flex; align-items:center; justify-content:center; font-size:13px; gap:3px; min-height:34px; font-weight:550; white-space:normal }
.report-totals { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); padding:17px 15px; gap:12px; margin-bottom:15px; font-size:14px; color:var(--sub) }
.report-totals strong { color:var(--ink); display:block; font-size:clamp(19px,6.1vw,26px); letter-spacing:-.043em; font-weight:630; margin-top:3px }
.report-totals>div+div { padding-left:12px; border-left:1px solid var(--line) }
.report-totals>p { grid-column:1/-1; margin:0; font-size:14px }
.report-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:15px; padding:16px 0 0; border-top:1px solid var(--line); margin:16px 0 0; color:var(--sub); font-size:14px }
.report-pair strong { display:block; color:var(--ink); font-size:clamp(19px,5vw,24px); font-weight:610; letter-spacing:-.035em; margin-top:5px }
.report-pair div:nth-child(even) { border-left:1px solid var(--line); padding-left:15px }
.report-breakdown-head { display:flex; justify-content:space-between; align-items:center; gap:10px; min-height:38px; margin:15px 0 10px }
.report-breakdown-head h2 { flex:1; font-size:21px }
.report-group-select { display:flex; align-items:center; gap:5px; position:relative; max-width:48%; font-size:15px; color:var(--sub) }
.report-group-select select { appearance:none; padding:8px 20px 8px 0; text-align:right; width:100%; cursor:pointer }
.report-group-select>div { position:absolute; right:0; pointer-events:none }
.report-group-select>svg { position:absolute; right:0; pointer-events:none }
.report-breakdown-head>span { font-size:14px; color:var(--sub) }
.report-breakdown-card { padding:5px 15px 10px; overflow:hidden }
.report-ring { position:relative; width:min(100%,256px); margin:10px auto 6px; user-select:none; -webkit-user-select:none }
.report-ring svg { width:100%; display:block; aspect-ratio:1 }
.report-ring g { cursor:pointer; touch-action:manipulation; -webkit-tap-highlight-color:transparent }
.report-ring g:focus-visible { outline:none }
.report-ring g:focus-visible path { stroke:var(--ink); stroke-width:2px }
.report-ring svg:has(g:focus-visible circle) { border-radius:50%; outline:2px solid var(--ink); outline-offset:-2px }
.report-ring text { fill:white; font-weight:650; letter-spacing:-.03em; pointer-events:none }
.report-ring-center { position:absolute; inset:0 27%; display:flex; flex-direction:column; justify-content:center; text-align:center; gap:3px; pointer-events:none; line-height:1.15 }
.report-ring-center strong { font-size:32px; font-weight:650; letter-spacing:-.045em }
.report-ring-center span { color:var(--sub); font-size:15px; font-weight:500; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
.report-ring-center span:first-child { color:var(--ink); max-width:110px; align-self:center }
.report-item-body .report-caption { display:flex; gap:4px 8px; align-items:baseline; justify-content:space-between }
.report-caption>span { text-wrap:balance }
.report-mean { display:inline-block; max-width:100% }
.report-share { color:var(--ink); font-weight:600; flex:none; margin-left:auto }
.report-item[data-highlight=true] { border-radius:14px; background:var(--wash); box-shadow:0 0 0 6px var(--wash) }
.report-empty { padding:15px 0 }
.report-item { width:100%; display:flex; align-items:center; text-align:left; padding:11px 0!important; gap:12px; font-weight:500; min-height:72px }
.report-item-body { flex:1; min-width:0 }
.report-item .report-line { min-height:0; padding:0; align-items:baseline; gap:3px 8px; flex-wrap:wrap; font-size:16px }
.report-item .report-line>span { min-width:0 }
.report-item b { font-size:16px; max-width:100%; margin-left:auto }
.report small { font-size:14px; font-weight:430; margin-top:3px }
.report-icon { width:42px; height:42px; background:color-mix(in srgb,currentColor 13%,var(--surface)); display:grid; place-items:center; border-radius:15px; flex:none }
.report-track { display:block; background:var(--wash); height:6px; border-radius:20px; overflow:hidden; margin-top:8px }
.report-track i { display:block; height:100%; border-radius:inherit }
.report-details { display:flex; align-items:center; justify-content:center; gap:7px; color:var(--accent)!important; min-height:52px; width:100%; font-size:16px!important; font-weight:560!important; margin:4px 0 }
.report-section { padding:17px; margin:14px 0 }
.report-section p { margin-bottom:10px }
.report-section select { background:var(--wash); border-radius:12px; padding:10px 12px; max-width:100%; font-size:16px; margin:12px 0; width:100% }
.report-warning h2 { font-size:18px }
.report-warning .report-line { font-size:14px; align-items:flex-start }
.report-warning .report-line b { color:var(--accent) }
.report-detail-content>.report-range { margin-bottom:10px }
.report-detail-summary { margin-top:0 }
.report-detail-summary .report-pair { grid-template-columns:auto auto }
.report-detail-summary h2 { font-size:17px; color:var(--sub); font-weight:500 }
.report-week { height:98px; background:none }
.report-week button { font-size:14px; color:var(--sub); gap:6px }
.report-week button[aria-pressed=true] { background:none; color:var(--accent) }
.report-entries { margin:5px 0 12px; background:var(--wash); border-radius:15px; padding:10px 14px; font-size:14px }
.report-entries button { min-height:44px }
.report-entries>.report-line+.report-line { border-top:1px solid var(--line) }
.report-entries>button:last-child:not(.report-line) { color:var(--accent) }
.report-change { margin-bottom:8px }
.report-change > div:last-child { height:4px; background:var(--wash); border-radius:4px }
.report-change i { display:block; height:100%; border-radius:4px }
.report-history { position:relative; padding:9px; margin-bottom:4px; font-size:14px }
.report-history[aria-pressed=true] { color:var(--accent) }
.report-history i { position:absolute; inset:1px auto 1px 0; border-radius:9px; opacity:.12 }
.report .chart-choice { display:flex; gap:16px; margin:10px 0 5px }
.chart-choice button { font-size:14px; font-weight:550; color:var(--sub); min-height:32px }
.chart-choice [aria-pressed=true] { color:var(--accent); border-bottom:2px solid }
.report-grid { display:grid; grid-template-columns:repeat(7,1fr); gap:5px; text-align:center; margin-top:12px }
.report-grid button { min-height:37px; border-radius:12px; font-weight:550; font-size:14px }
.report-grid button[aria-pressed=true] { outline:2px solid var(--ink); outline-offset:1px }
.report .insights { padding:10px 17px 17px; margin:14px 0 }
.insights h2 { font-size:19px }
.insights .report-line button { display:flex; align-items:center; gap:5px; color:var(--accent); font-size:14px; min-height:34px }
.insights fieldset { display:flex; flex-wrap:wrap; gap:6px; border:none; margin:10px 0; padding:0; min-width:0 }
.insights legend { font-weight:550; padding:0; margin-bottom:5px; font-size:14px }
.insights label { flex:1; min-width:112px; display:grid; gap:4px; font-size:14px; color:var(--sub) }
.insights input { width:100%; min-width:0; font-size:16px; background:var(--wash); color:var(--ink); padding:6px; border-radius:10px; height:42px }
.insight-totals { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin:4px 0 14px }
.insight-totals b { display:block; font-size:19px; letter-spacing:-.03em; text-align:left; margin-top:3px }
.insight-lead { display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; padding-top:12px; border-top:1px solid var(--line) }
.insight-lead p, .insight-lead small { width:100%; margin-top:0 }
.report-summary { background:var(--surface); border-radius:24px; padding:17px; box-shadow:var(--depth); margin-bottom:15px }
.report-toggle { display:flex; gap:18px; margin:14px 0; border-bottom:1px solid var(--line) }
.report-toggle button { padding:9px 0 10px; font-size:16px; font-weight:550; color:var(--sub); border-bottom:2px solid transparent }
.report-toggle button[aria-pressed=true] { color:var(--ink); border-color:var(--accent) }
@media(max-width:365px) {
  .report-breakdown-head { gap:6px }
  .report-breakdown-head h2 { font-size:19px }
  .report-group-select { font-size:14px }
  .report-item { gap:9px }
  .report-item .report-line,.report-item b { font-size:15px }
  .report-icon { width:36px; height:36px; border-radius:13px }
  .report-axis { font-size:11px }
  .report-axis button { font-size:12px }
}
`;
