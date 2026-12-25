export const tripStyles = `
.tp-trips .tp-trip-intro { color:var(--sub); font-size:14px; line-height:1.55; margin:4px 0 25px; letter-spacing:-.01em }
.tp-trips button { display:inline-flex; align-items:center; justify-content:center; gap:7px; cursor:pointer; font:inherit; border:0; color:inherit; background:none; padding:0 }
.tp-trips button:focus-visible { outline:2px solid var(--accent); outline-offset:4px }
.tp-trips button:disabled { opacity:.5; cursor:wait }
.tp-trips .tp-trip-new { min-height:40px; padding:0 12px 0 9px; color:var(--accent); border:1px solid var(--line); border-radius:24px; font-size:14px; font-weight:550; flex-shrink:0 }
.tp-trips .tp-trip-list { display:grid; gap:25px; padding-bottom:30px }
.tp-trips .tp-trip-card { border:1px solid var(--line); border-radius:22px; background:var(--surface); overflow:hidden; min-width:0 }
.tp-trips .tp-trip-selected { border-color:var(--accent) }
.tp-trips .tp-trip-cover { position:relative; isolation:isolate; min-height:215px; background:#6b748a; color:#fff9f2 }
.tp-trips .tp-trip-cover > svg { position:absolute; width:100%; height:100%; inset:0; z-index:-1 }
.tp-trips .tp-trip-cover-top { display:flex; align-items:center; gap:9px; padding:15px 16px }
.tp-trips .tp-trip-stamp { display:flex; align-items:center; justify-content:center; width:34px; height:34px; border:1px solid #fff9f260; border-radius:50%; color:#fff9f2d9 }
.tp-trips .tp-trip-badge { display:flex; align-items:center; gap:6px; background:#16192455; padding:7px 10px; border:1px solid #fff9f22b; border-radius:20px; font-size:14px; font-weight:550; letter-spacing:.015em }
.tp-trips .tp-trip-badge i { width:5px; height:5px; border-radius:50%; background:#c5e1c5 }
.tp-trips .tp-trip-edit { margin-left:auto; width:36px; height:36px; border-radius:50%; background:#16192445; border:1px solid #fff9f237; color:#fff9f2 }
.tp-trips .tp-trip-cover-title { padding:55px 20px 20px }
.tp-trips .tp-trip-cover-title h2 { font-size:clamp(25px,8vw,30px); font-weight:550; line-height:1.1; letter-spacing:-.045em; margin:0 0 9px; overflow-wrap:anywhere; text-shadow:0 1px 15px #10182455 }
.tp-trips .tp-trip-cover-title p { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin:0; font-size:14px; line-height:1.4; color:#fff9f2d9; letter-spacing:-.01em }
.tp-trips .tp-trip-detail { padding:19px 19px 0 }
.tp-trips .tp-trip-numbers { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin:0 0 17px }
.tp-trips .tp-trip-numbers > div { min-width:0 }
.tp-trips .tp-trip-numbers > div:last-child { text-align:right }
.tp-trips .tp-trip-numbers span { display:block; font-size:14px; color:var(--sub); margin-bottom:5px }
.tp-trips .tp-trip-numbers strong { display:block; color:var(--ink); font-size:23px; letter-spacing:-.045em; font-weight:550; line-height:1.25; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
.tp-trips .tp-trip-numbers strong.tp-trip-budget { font-size:17px; line-height:1.7; color:var(--sub); font-weight:450; letter-spacing:-.025em }
.tp-trips .tp-trip-track { height:4px; background:var(--wash); overflow:hidden; border-radius:4px }
.tp-trips .tp-trip-track i { display:block; height:100%; min-width:0; border-radius:4px; background:var(--accent) }
.tp-trips .tp-trip-remaining { display:flex; justify-content:space-between; gap:12px; margin:8px 0 16px; font-size:14px; line-height:1.4; color:var(--sub) }
.tp-trips .tp-trip-remaining b { color:var(--ink); font-weight:500; text-align:right }
.tp-trips .tp-trip-over .tp-trip-track i { background:var(--negative) }
.tp-trips .tp-trip-over .tp-trip-remaining b { color:var(--negative) }
.tp-trips .tp-trip-rate-warning { display:flex; align-items:flex-start; gap:6px; margin:0 0 14px; color:var(--sub); font-size:14px; line-height:1.5 }
.tp-trips .tp-trip-rate-warning > div { flex-shrink:0; margin-top:1px }
.tp-trips .tp-trip-actions { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; border-top:1px solid var(--line); padding:12px 0 }
.tp-trips .tp-trip-actions button { min-height:38px; font-size:14px; line-height:1.4; letter-spacing:-.015em }
.tp-trips .tp-trip-select { color:var(--sub) }
.tp-trips .tp-trip-select.is-selected { color:var(--accent) }
.tp-trips .tp-trip-overview { color:var(--accent) }
.tp-trips .tp-trip-empty { margin:5px 0 30px; border:1px solid var(--line); border-radius:24px; overflow:hidden; background:var(--surface) }
.tp-trips .tp-trip-empty-art { height:190px; overflow:hidden; background:#b9adb8 }
.tp-trips .tp-trip-empty-art svg { width:100%; height:100%; display:block }
.tp-trips .tp-trip-empty-copy { position:relative; padding:30px 24px; text-align:center }
.tp-trips .tp-trip-empty-mark { display:flex; align-items:center; justify-content:center; width:48px; height:48px; border:5px solid var(--surface); border-radius:50%; background:var(--soft); color:var(--accent); position:absolute; top:-25px; left:calc(50% - 24px) }
.tp-trips .tp-trip-empty h2 { font-size:22px; font-weight:550; line-height:1.2; letter-spacing:-.035em; margin:6px 0 10px; color:var(--ink) }
.tp-trips .tp-trip-empty-copy p { font-size:14px; color:var(--sub); line-height:1.6; margin:0 auto 22px; max-width:270px }
.tp-trips .tp-trip-primary { min-height:46px; border-radius:24px; padding:0 19px; background:var(--accent); color:var(--on-accent); font-size:14px; font-weight:550 }
.tp-trips .tp-trip-loading { padding:40px 0; color:var(--sub); text-align:center }
@media (min-width:500px) { .tp-trips .tp-trip-cover { min-height:245px } .tp-trips .tp-trip-cover-title { padding-top:80px } }
@media (prefers-reduced-motion:no-preference) { .tp-trips .tp-trip-card { transition:border-color .2s ease } .tp-trips button { transition:opacity .15s ease } .tp-trips button:active { opacity:.66 } }
`;
