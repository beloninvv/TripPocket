export const journalStyles = `
.tp-journal .journal-head-actions { display:flex; align-items:center; gap:8px; margin-left:auto }
.tp-journal .journal-summary { display:grid; grid-template-columns:auto auto; gap:12px; padding:17px 15px; border-radius:24px; background:var(--surface); box-shadow:var(--depth),inset 0 0 0 1px var(--hair); margin:7px 0 0 }
.tp-journal .journal-summary > div { display:flex; flex-direction:column; gap:5px; min-width:0 }
.tp-journal .journal-summary > div + div { border-left:1px solid var(--line); padding-left:12px }
.tp-journal .journal-summary > div > span { color:var(--sub); font-size:14px }
.tp-journal .journal-summary strong { font-size:clamp(20px,6.1vw,26px); font-weight:630; letter-spacing:-.043em; overflow-wrap:anywhere; line-height:1.2 }
.tp-journal .journal-positive { color:var(--positive) }
.tp-journal .journal-active-filters { display:flex; align-items:center; gap:10px; margin-top:10px }
.tp-journal .journal-remove-filter { display:flex; align-items:center; gap:6px; min-width:0; min-height:38px; padding:7px 10px 7px 13px; border-radius:24px; background:var(--soft); color:var(--accent); font-size:14px; font-weight:550 }
.tp-journal .journal-remove-filter > span { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.tp-journal .journal-remove-filter > div { flex:none }
.tp-journal .journal-reset { margin-left:auto; flex:none; color:var(--accent); font-size:14px; min-height:38px }
.tp-journal .journal-warning { display:flex; align-items:flex-start; gap:7px; margin:10px 0; font-size:14px; color:var(--sub); line-height:1.45 }
.tp-journal .journal-warning > div { flex:none }
.tp-journal .journal-tools { display:flex; justify-content:space-between; align-items:center; gap:10px; margin:13px 0 3px; min-height:42px }
.tp-journal .journal-tools > span { color:var(--sub); font-size:14px }
.tp-journal .journal-tools > div { display:flex; gap:8px }
.tp-journal .journal-tool { display:grid; place-items:center; width:40px; height:40px; border-radius:50%; background:var(--glass); box-shadow:var(--depth),inset 0 0 0 1px var(--hair); color:var(--accent) }
.tp-journal .journal-tool[aria-expanded=true],.tp-journal .journal-tool[aria-pressed=true] { background:var(--soft) }
.tp-journal .journal-search { display:flex; align-items:center; gap:9px; background:var(--wash); border:1px solid transparent; border-radius:15px; padding:0 12px; margin-top:10px; min-height:44px }
.tp-journal .journal-search:focus-within { border-color:var(--accent) }
.tp-journal .journal-search input { font:inherit; font-size:16px; background:none; color:var(--ink); width:100%; min-width:0; border:0; outline:none; padding:10px 0; appearance:none; -webkit-appearance:none }
.tp-journal .journal-search input::-webkit-search-cancel-button { display:none }
.tp-journal .journal-search input::placeholder { color:var(--sub) }
.tp-journal .journal-search button { display:flex; align-items:center; justify-content:center; min-width:26px; min-height:32px }
.tp-journal .journal-filters { display:flex; flex-wrap:wrap; gap:7px; padding:12px 0 3px }
.tp-journal .journal-filters button { padding:8px 13px; min-height:38px; border-radius:24px; background:var(--glass); box-shadow:inset 0 0 0 1px var(--line); color:var(--sub); font-size:14px; font-weight:500; max-width:100%; overflow-wrap:anywhere }
.tp-journal .journal-filters button[aria-pressed=true] { color:var(--on-accent); background:var(--accent); box-shadow:none }
.tp-journal .journal-day { margin:13px 0 20px }
.tp-journal .journal-day > header { display:flex; justify-content:space-between; align-items:baseline; gap:12px; padding:5px 2px 10px; font-size:16px; color:var(--sub) }
.tp-journal .journal-day h2 { font-size:17px; font-weight:610; color:var(--ink); margin:0 }
.tp-journal .journal-day > header > span { text-align:right; font-weight:540; font-variant-numeric:tabular-nums }
.tp-journal .journal-day-card { border-radius:24px; overflow:hidden; background:var(--surface); box-shadow:var(--depth),inset 0 0 0 1px var(--hair) }
.tp-journal .journal-row { position:relative; overflow:hidden; touch-action:pan-y }
.tp-journal .journal-row .journal-record:focus { background:var(--soft) }
.tp-journal .journal-row + .journal-row .journal-record::after { content:''; height:1px; position:absolute; top:0; left:67px; right:14px; background:var(--line) }
.tp-journal .journal-record { position:relative; display:flex; flex-wrap:wrap; align-items:center; gap:11px; text-align:left; width:100%; min-width:0; min-height:77px; padding:14px; background:var(--surface); touch-action:pan-y; user-select:none; -webkit-user-select:none }
.tp-journal .journal-category-icon { display:flex; align-items:center; justify-content:center; width:42px; height:42px; flex:none; border-radius:15px; color:var(--journal-tint); background:color-mix(in srgb,var(--journal-tint) 13%,var(--surface)) }
.tp-journal .journal-record-text { flex:1 1 124px; min-width:0; display:flex; flex-direction:column; gap:4px }
.tp-journal .journal-fund { color:var(--accent); font-size:14px; font-weight:500; overflow-wrap:anywhere }
.tp-journal .journal-record-text strong { font-size:16px; line-height:1.3; font-weight:570; overflow-wrap:anywhere }
.tp-journal .journal-record-text small { font-size:14px; line-height:1.35; color:var(--sub); overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.tp-journal .journal-record-text .journal-meta { display:flex; flex-wrap:wrap; align-items:center; gap:0 3px; white-space:normal; overflow-wrap:anywhere; font-size:14px }
.tp-journal .journal-record-text .journal-payment { display:inline-flex; align-items:center; gap:4px; font-size:14px }
.tp-journal .journal-amount { display:flex; flex-direction:column; align-items:flex-end; margin-left:auto; max-width:100%; gap:4px; text-align:right }
.tp-journal .journal-amount strong { font-size:17px; line-height:1.3; font-weight:610; letter-spacing:-.035em; overflow-wrap:anywhere }
.tp-journal .journal-amount small { color:var(--sub); font-size:14px; line-height:1.35; overflow-wrap:anywhere }
.tp-journal .journal-delete { position:absolute; display:grid; place-items:center; inset:0 0 0 auto; color:#fff; background:#cf312e; width:90px; font-size:14px; font-weight:580; visibility:hidden }
.tp-journal .journal-row.reveal .journal-delete,.tp-journal .journal-row.dragging .journal-delete { visibility:visible }
.tp-journal .journal-row.reveal .journal-record { transform:translateX(-84px) }
.tp-journal .journal-row.dragging .journal-record { transition:none }
.tp-journal .journal-loading { text-align:center; color:var(--sub); padding:65px 15px; font-size:15px }
.tp-journal .journal-empty { text-align:center; padding:43px 15px 65px; display:flex; flex-direction:column; align-items:center }
.tp-journal .journal-empty-icon { width:62px; height:62px; border-radius:23px; display:flex; align-items:center; justify-content:center; background:var(--soft); margin-bottom:18px }
.tp-journal .journal-empty h2 { font-size:21px; letter-spacing:-.035em; font-weight:600; margin:0 0 8px }
.tp-journal .journal-empty p { font-size:14px; line-height:1.55; color:var(--sub); max-width:265px; margin:0 0 20px }
.tp-journal .journal-empty button,.tp-journal .journal-more button { color:var(--accent); font-size:14px; font-weight:550; border:1px solid var(--line); border-radius:24px; min-height:44px; padding:0 17px }
.tp-journal .journal-more { display:flex; justify-content:center; padding:0 0 24px }
@media(prefers-reduced-motion:no-preference) { .tp-journal .journal-record { transition:transform .19s } }
@media (max-width:350px) {
  .tp-journal .journal-head-actions { gap:3px }
  .tp-journal .journal-record { gap:8px; padding:13px 11px }
  .tp-journal .journal-category-icon { width:36px; height:38px; border-radius:13px }
  .tp-journal .journal-amount strong { font-size:16px }
  .tp-journal .journal-row + .journal-row .journal-record::after { left:55px; right:11px }
}
`;
