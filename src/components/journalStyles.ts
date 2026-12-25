export const journalStyles = `
.tp-journal .journal-summary { display:grid; grid-template-columns:1fr 1fr; gap:18px; padding:15px 0 11px }
.tp-journal .journal-summary > div { display:flex; flex-direction:column; gap:7px; min-width:0 }
.tp-journal .journal-summary > div > span { color:var(--sub); font-size:12px; letter-spacing:.025em }
.tp-journal .journal-summary strong { font-size:clamp(23px,6.5vw,29px); font-weight:550; letter-spacing:-.055em; overflow-wrap:anywhere; line-height:1.12 }
.tp-journal .journal-positive { color:var(--positive) }
.tp-journal .journal-summary-caption { display:flex; justify-content:space-between; align-items:center; min-height:27px; color:var(--sub); font-size:12px; gap:10px }
.tp-journal .journal-reset { color:var(--accent); font-size:12px; min-height:30px }
.tp-journal .journal-warning { display:flex; align-items:flex-start; gap:7px; margin:4px 0 10px; font-size:12px; color:var(--sub); line-height:1.45 }
.tp-journal .journal-warning > div { flex:none }
.tp-journal .journal-search { display:flex; align-items:center; gap:9px; background:var(--wash); border:1px solid transparent; border-radius:14px; padding:0 12px; margin-top:12px; min-height:44px }
.tp-journal .journal-search:focus-within { border-color:var(--accent) }
.tp-journal .journal-search input { font:inherit; font-size:16px; background:none; color:var(--ink); width:100%; min-width:0; border:0; outline:none; padding:10px 0; appearance:none; -webkit-appearance:none }
.tp-journal .journal-search input::-webkit-search-cancel-button { display:none }
.tp-journal .journal-search input::placeholder { color:var(--sub) }
.tp-journal .journal-search button { display:flex; align-items:center; justify-content:center; min-width:26px; min-height:32px }
.tp-journal .journal-filters { display:flex; gap:6px; overflow-x:auto; padding:12px 12px 15px 0; mask-image:linear-gradient(to right,#000 94%,transparent); scrollbar-width:none }
.tp-journal .journal-filters::-webkit-scrollbar { display:none }
.tp-journal .journal-filters button { flex:none; padding:8px 12px; min-height:34px; border:1px solid var(--line); border-radius:24px; color:var(--sub); font-size:12px; font-weight:500; white-space:nowrap }
.tp-journal .journal-filters button[aria-pressed=true] { border-color:var(--accent); color:var(--accent); background:var(--soft) }
.tp-journal .journal-day { margin:2px 0 20px }
.tp-journal .journal-day > header { display:flex; justify-content:space-between; align-items:baseline; gap:12px; padding:10px 0 7px; border-bottom:1px solid var(--line); font-size:12px; color:var(--sub) }
.tp-journal .journal-day h2 { font-size:13px; font-weight:600; color:var(--ink); margin:0 }
.tp-journal .journal-day > header > span { text-align:right; font-variant-numeric:tabular-nums }
.tp-journal .journal-row { display:flex; align-items:center; gap:3px; border-bottom:1px solid var(--line) }
.tp-journal .journal-record { display:grid; grid-template-columns:38px minmax(0,1fr) auto; align-items:center; gap:10px; text-align:left; flex:1; min-width:0; padding:15px 0 }
.tp-journal .journal-category-icon { display:flex; align-items:center; justify-content:center; width:38px; height:38px; flex:none; border-radius:13px; color:var(--journal-tint); background:color-mix(in srgb,var(--journal-tint) 12%,var(--paper)) }
.tp-journal .journal-record-text { min-width:0; display:flex; flex-direction:column; gap:5px }
.tp-journal .journal-fund { color:var(--accent); font-size:11px; font-weight:550; overflow-wrap:anywhere }
.tp-journal .journal-record-text strong { font-size:14px; line-height:1.3; font-weight:550; overflow-wrap:anywhere }
.tp-journal .journal-record-text small { font-size:11px; line-height:1.4; color:var(--sub); overflow-wrap:anywhere }
.tp-journal .journal-amount { display:flex; flex-direction:column; align-items:flex-end; max-width:142px; gap:4px; padding-left:3px; text-align:right }
.tp-journal .journal-amount strong { font-size:14px; line-height:1.3; font-weight:550; letter-spacing:-.025em; overflow-wrap:anywhere }
.tp-journal .journal-amount small { color:var(--sub); font-size:10px; line-height:1.3; overflow-wrap:anywhere }
.tp-journal .journal-delete { display:flex; align-items:center; justify-content:center; color:var(--sub); width:36px; min-height:44px; flex:none; opacity:.5 }
.tp-journal .journal-delete:hover,.tp-journal .journal-delete:focus-visible { opacity:1; color:var(--negative) }
.tp-journal .journal-delete:disabled { opacity:.25 }
.tp-journal .journal-loading { text-align:center; color:var(--sub); padding:65px 15px; font-size:14px }
.tp-journal .journal-empty { text-align:center; padding:43px 15px 65px; display:flex; flex-direction:column; align-items:center }
.tp-journal .journal-empty-icon { width:62px; height:62px; border-radius:23px; display:flex; align-items:center; justify-content:center; background:var(--soft); margin-bottom:18px }
.tp-journal .journal-empty h2 { font-size:20px; letter-spacing:-.035em; font-weight:550; margin:0 0 8px }
.tp-journal .journal-empty p { font-size:13px; line-height:1.55; color:var(--sub); max-width:265px; margin:0 0 20px }
.tp-journal .journal-empty button,.tp-journal .journal-more button { color:var(--accent); font-size:13px; font-weight:500; border:1px solid var(--line); border-radius:24px; min-height:40px; padding:0 17px }
.tp-journal .journal-more { display:flex; justify-content:center; padding:0 0 24px }
@media (max-width:350px) {
  .tp-journal .journal-record { grid-template-columns:32px minmax(0,1fr) auto; gap:7px }
  .tp-journal .journal-category-icon { width:32px; height:34px; border-radius:11px }
  .tp-journal .journal-amount { max-width:103px }
  .tp-journal .journal-amount strong { font-size:13px }
  .tp-journal .journal-fund { color:var(--accent); font-size:11px; font-weight:550; overflow-wrap:anywhere }
.tp-journal .journal-record-text strong { font-size:13px }
  .tp-journal .journal-delete { width:32px }
}
`;
