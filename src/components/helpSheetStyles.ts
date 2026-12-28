export const sheetStyles = `
.tp-sheet {
  position:fixed; top:0; left:0; width:100%; height:100dvh;
  padding:max(10px,env(safe-area-inset-top)) env(safe-area-inset-right) 0 env(safe-area-inset-left);
  display:flex; align-items:flex-end; justify-content:center;
  background:#080f1c66; color:var(--ink); font:16px/1.42 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.018em; font-variant-numeric:tabular-nums; overflow-wrap:anywhere;
}
.tp-sheet, .tp-sheet * { box-sizing:border-box }
.tp-sheet :where(h2,h3,p) { margin:0 }
.tp-sheet :where(button,textarea) { font:inherit; letter-spacing:inherit; color:inherit; min-width:0; padding:0; background:none; border:0 }
.tp-sheet button { cursor:pointer; touch-action:manipulation; -webkit-tap-highlight-color:transparent }
.tp-sheet button:disabled { opacity:.48; cursor:default }
.tp-sheet button:active:not(:disabled) { opacity:.72 }
.tp-sheet :focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.tp-sheet-body {
  width:100%; max-width:480px; max-height:100%; overflow:auto; overscroll-behavior:contain; scroll-padding-top:72px;
  --pad:clamp(16px,5vw,24px); padding:0 var(--pad) max(20px,env(safe-area-inset-bottom));
  background:var(--surface); border-radius:28px 28px 0 0; box-shadow:0 12px 48px #070d1926;
}
.tp-sheet-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:15px 0 12px; position:sticky; top:0; z-index:1; background:var(--surface) }
.tp-sheet-head h2 { font-size:clamp(20px,5vw,23px); line-height:1.16; letter-spacing:-.038em; font-weight:650 }
.tp-sheet-close { width:42px; height:42px; border-radius:50%; display:grid; place-items:center; flex:none; background:var(--wash); color:var(--sub) }
.tp-sheet .sheet-main,.tp-sheet .sheet-link { display:flex; align-items:center; justify-content:center; gap:8px; min-height:46px; padding:10px 12px; font-size:16px; font-weight:600; color:var(--accent); border-radius:24px; width:100% }
.tp-sheet .sheet-main { color:var(--on-accent); background:var(--accent) }
.tp-sheet .sheet-tip { color:var(--sub); font-size:14px; line-height:1.45 }
.tp-sheet .sheet-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:18px }
.tp-sheet .sheet-actions button { flex:1 1 auto; width:auto }
.tp-sheet .sheet-actions .sheet-link { flex-grow:0 }
.tp-sheet .sheet-actions .sheet-main + .sheet-link { flex-grow:1 }
@media(min-width:560px) and (min-height:480px) {
  .tp-sheet { align-items:center; padding:24px }
  .tp-sheet-body { border-radius:28px; padding-bottom:24px }
}
@media(max-height:650px) {
  .tp-sheet-head { padding:8px 0 }
  .tp-sheet .sheet-actions { margin-top:12px }
}
@media(max-height:350px) {
  .tp-sheet-head { position:static }
  .tp-sheet-body { scroll-padding-top:0 }
}
@media(prefers-reduced-motion:no-preference) {
  .tp-sheet-body { animation:tp-help-in .18s ease-out }
  @keyframes tp-help-in { from { opacity:.5; transform:translateY(16px) } }
}
`;
