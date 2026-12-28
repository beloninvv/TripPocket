export const exampleStyles = `
.tp-sheet :is(.example-fund,.example-trip) { margin:16px 0 18px; border-radius:21px; overflow:hidden; position:relative }
.example-fund {
  padding:18px; color:var(--ink);
  background:linear-gradient(125deg, color-mix(in srgb,var(--positive) 10%,var(--surface)),color-mix(in srgb,var(--positive) 7%,var(--paper)));
  border:1px solid color-mix(in srgb,var(--positive) 16%,var(--surface));
}
.example-fund::after {
  content:""; position:absolute; width:124px; height:124px; border-radius:50%; top:-64px; right:-8px;
  color:color-mix(in srgb,var(--positive) 7%,transparent); pointer-events:none; border:1px solid currentColor;
  box-shadow:0 0 0 16px currentColor, 0 0 0 32px currentColor;
}
.example-label { display:flex; align-items:center; gap:6px; color:var(--positive); font-size:15px; font-weight:550 }
.example-fund strong,.example-trip strong { display:block; font-size:clamp(32px,9vw,40px); font-weight:620; letter-spacing:-.05em; line-height:1.22; margin-top:5px }
.example-pair { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:14px; padding-top:14px; border-top:1px solid color-mix(in srgb,var(--positive) 20%,transparent); font-size:14px; color:var(--sub) }
.example-pair b { display:block; margin-top:3px; font-size:18px; font-weight:600; color:var(--ink) }
.example-pair > div:last-child { text-align:right }
.example-explain h3 { font-size:19px; line-height:1.26; font-weight:620; letter-spacing:-.03em; margin:0 0 6px }
.example-explain p { font-size:16px; color:var(--sub) }
.example-share { display:flex; padding:4px; background:var(--wash); border-radius:17px; margin-top:14px }
.example-share button { border-radius:14px; padding:8px; line-height:1.2; min-height:40px; font-size:15px; font-weight:550; flex:1 1 auto }
.example-share button[aria-pressed=true] { background:var(--surface); color:var(--accent); box-shadow:var(--depth) }
.example-trip { background:#30485a; color:white; isolation:isolate }
.example-trip > svg { position:absolute; inset:0; width:100%; height:100%; z-index:-1 }
.example-trip-copy { padding:18px; background:linear-gradient(105deg,#0d1b30bd,#0e273333); font-size:15px; font-weight:550 }
.example-trip-copy strong { margin-top:14px }
.example-meal { font-size:16px; background:var(--paper); padding:0 15px; border-radius:18px; margin-bottom:18px }
.example-meal > div,.example-meal button { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:50px }
.example-meal b { flex:none; font-weight:600 }
.example-meal button { width:100%; min-height:57px; text-align:left; border-top:1px solid var(--line); padding:7px 0 }
.example-meal button > span { flex:1 }
.example-meal i { flex:none; width:46px; height:28px; border-radius:16px; padding:3px; background:color-mix(in srgb,var(--sub) 50%,var(--wash)) }
.example-meal i::before { content:""; display:block; width:22px; height:22px; border-radius:50%; background:white; box-shadow:0 1px 3px #0002 }
.example-meal button[aria-checked=true] i { background:var(--accent) }
.example-meal button[aria-checked=true] i::before { transform:translateX(18px) }
@media(max-height:650px) {
  .tp-sheet :is(.example-fund,.example-trip) { margin:10px 0 12px }
  .example-fund,.example-trip-copy { padding:12px 15px }
  .example-pair { padding-top:9px; margin-top:9px }
  .example-trip-copy strong { margin-top:8px }
  .example-meal { margin-bottom:12px }
  .example-meal > div,.example-meal button { min-height:46px }
}
@media(prefers-reduced-motion:no-preference) { .example-meal i::before { transition:transform .16s ease-out } }
`;
