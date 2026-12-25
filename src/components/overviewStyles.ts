export const overviewStyles = `
.report { overflow-wrap:anywhere; font-size:15px }
.report .up { color:var(--negative) }
.report .down { color:var(--positive) }
.report h2 { font-size:20px; font-weight:580; letter-spacing:-.038em }
.report h3 { margin:20px 0 6px; font-size:16px; font-weight:600 }
.report b { font-weight:560; text-align:right }
.report p, .report small { display:block; font-size:13px; color:var(--sub); margin-top:4px; line-height:1.45 }
.report .report-mode, .report-filter { position:relative; display:flex; align-items:center; gap:6px; color:var(--accent); min-height:40px; font-size:14px; max-width:56% }
.report-mode span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.report-mode select { position:absolute; inset:0; width:100%; opacity:0 }
.report-mode:focus-within { outline:2px solid var(--accent) }
.report-tabs { display:flex; padding:4px; gap:2px; background:var(--wash); border-radius:15px }
.report-tabs button { flex:1; min-height:36px; border-radius:12px; font-size:clamp(12px,3.55vw,14px); font-weight:500; color:var(--sub) }
.report-tabs [aria-pressed=true] { color:var(--accent); background:var(--paper); box-shadow:0 1px 5px #17122919 }
.report-line { display:flex; justify-content:space-between; align-items:center; gap:9px; width:100%; min-height:41px; padding:5px 0; text-align:left }
.report-line b { flex-shrink:0; max-width:55% }
.report-range { color:var(--sub); font-size:14px; margin:9px 0 1px }
.report-range .tp-month { margin-left:-10px }
.report-tools { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin:0 0 15px; font-size:14px }
.report-tools label { display:flex; align-items:center; gap:7px }
.report-tools input { width:18px; height:18px; accent-color:var(--accent) }
.report-tools select,.report-section select { flex:1; background:var(--wash); border-radius:10px; padding:9px 12px; max-width:100%; font-size:16px }
.report-section select { margin:12px 0; width:100% }
.report-summary { margin:0 0 15px }
.report-amount { font-size:clamp(32px,10.5vw,47px); letter-spacing:-.06em; font-weight:540; line-height:1.2; margin:3px 0 5px }
.report-bars { display:flex; height:106px; overflow-x:auto; user-select:none; -webkit-user-select:none; background:repeating-linear-gradient(to top,var(--line) 0 1px,transparent 1px 33%); scrollbar-width:thin }
.report-bars button { min-width:8px; flex:1; display:flex; flex-direction:column; justify-content:flex-end; align-items:center; height:100%; padding:0 1.5px; touch-action:inherit }
.report-bars i { width:100%; max-width:30px; min-height:3px; border-radius:5px 5px 2px 2px; background:color-mix(in srgb,var(--accent) 45%,var(--soft)) }
.report-bars i.peak,.report-bars button:hover i,.report-bars button[aria-pressed=true] i { background:var(--accent) }
.report-bars button[aria-pressed=true] { background:var(--soft); border-radius:6px }
.report-axis { color:var(--sub); font-size:12px; white-space:nowrap; gap:4px }
.report-axis button { color:var(--accent); display:flex; align-items:center; justify-content:center; font-size:13px; gap:4px; min-height:36px; font-weight:540; white-space:normal }
.report-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:15px; padding:16px 0; border-top:1px solid var(--line); margin:4px 0 9px; color:var(--sub); font-size:13px }
.report-pair strong { display:block; color:var(--ink); font-size:clamp(18px,5vw,23px); font-weight:550; letter-spacing:-.035em; margin-top:5px }
.report-pair div:nth-child(even) { border-left:1px solid var(--line); padding-left:19px }
.report-toggle { display:flex; gap:20px; margin-bottom:16px; border-bottom:1px solid var(--line) }
.report-toggle button { padding:9px 0 10px; font-size:clamp(15px,4.2vw,18px); font-weight:550; letter-spacing:-.035em; color:var(--sub); border-bottom:2px solid transparent }
.report-toggle button[aria-pressed=true] { color:var(--ink); border-color:var(--accent) }
.report-strip { height:10px; border-radius:8px; overflow:hidden; display:flex; gap:2px; margin:14px 0 10px }
.report-strip i { border-radius:2px }
.report-item { padding:9px 0; gap:11px; font-weight:500 }
.report-item>span:nth-child(2) { flex:1 }
.report small { font-size:12px; font-weight:400; margin-top:2px }
.report-icon { width:36px; height:36px; background:color-mix(in srgb,currentColor 12%,transparent); display:grid; place-items:center; border-radius:13px; flex:none }
.report-section { border-top:1px solid var(--line); padding-top:20px; margin-top:20px }
.report-section p { margin-bottom:10px }
.report-week { height:98px; background:none }
.report-week button { font-size:12px; color:var(--sub); gap:6px }
.report-week button[aria-pressed=true] { background:none; color:var(--accent) }
.report-entries { margin:5px 0 12px; background:var(--wash); border-radius:15px; padding:10px 14px; font-size:14px }
.report-entries button { min-height:39px }
.report-change { margin-bottom:8px }
.report-change > div:last-child { height:4px; background:var(--wash); border-radius:4px }
.report-change i { display:block; height:100%; border-radius:4px }
.report-history { position:relative; padding:7px; margin-bottom:4px; font-size:14px }
.report-history[aria-pressed=true] { color:var(--accent) }
.report-history i { position:absolute; inset:1px auto 1px 0; border-radius:7px; opacity:.12 }
.report .chart-choice { display:flex; gap:16px; margin:-7px 0 9px }
.chart-choice button { font-size:13px; font-weight:550; color:var(--sub); min-height:34px }
.chart-choice [aria-pressed=true] { color:var(--accent); border-bottom:2px solid }
.report-grid { display:grid; grid-template-columns:repeat(7,1fr); gap:5px; text-align:center }
.report-grid button { min-height:37px; border-radius:12px; font-weight:550; font-size:14px }
.report-grid button[aria-pressed=true] { outline:2px solid var(--ink); outline-offset:1px }
.report .insights { background:var(--surface); border-radius:21px; padding:8px 16px 16px; margin:4px 0 20px; border:1px solid var(--line) }
.insights h2 { font-size:17px }
.insights .report-line button { display:flex; align-items:center; gap:5px; color:var(--accent); font-size:13px; min-height:34px }
.insights fieldset { display:flex; flex-wrap:wrap; gap:6px; border:none; margin:10px 0; padding:0; min-width:0 }
.insights legend { font-weight:550; padding:0; margin-bottom:5px; font-size:14px }
.insights label { flex:1; min-width:112px; display:grid; gap:4px; font-size:12px; color:var(--sub) }
.insights input { width:100%; min-width:0; font-size:16px; background:var(--paper); color:var(--ink); padding:6px 3px; border-radius:10px; height:42px }
.insight-totals { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin:4px 0 14px }
.insight-totals b { display:block; font-size:17px; letter-spacing:-.03em; text-align:left; margin-top:3px }
.insight-lead { display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; padding-top:12px; border-top:1px solid var(--line) }
.insight-lead p, .insight-lead small { width:100%; margin-top:0 }
.pace { margin-top:12px; border-top:1px solid var(--line); padding-top:12px }
.pace summary { color:var(--accent); font-size:14px }
.pace summary b { float:right; margin-left:6px }
.pace summary::after { display:block; content:''; clear:both }
`;
