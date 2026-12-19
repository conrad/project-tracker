export const STYLES = `
:root {
  color-scheme: light dark;
  --page: light-dark(#f4f5f3, #141614);
  --card: light-dark(#ffffff, #1d201e);
  --line: light-dark(#dcdfda, #343936);
  --text: light-dark(#1b1f1c, #e9ece9);
  --muted: light-dark(#5a625c, #a3aca5);
  --link: light-dark(#0b5f9e, #7cbcf0);
  --done: light-dark(#1b7f4d, #3fb277);
  --track: light-dark(#e3e7e2, #343936);
  --bad: light-dark(#a8261c, #ff9d92);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--text); font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
a { color: var(--link); text-underline-offset: 0.15em; }
a:not(:hover) { text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); }
:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.wrap { max-width: 54rem; margin: 0 auto; padding: 1.25rem 1rem 3rem; }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; margin-bottom: 1.25rem; }
.top h1 { font-size: 1.25rem; margin: 0 auto 0 0; }
h2 { font-size: 1.15rem; margin: 0; }
h3 { font-size: 1rem; margin: 1.1rem 0 0.35rem; }
.section { margin: 2rem 0 0.6rem; }
form { margin: 0; }
button, .button, input { font: inherit; border-radius: 0.4rem; border: 1px solid var(--line); background: var(--card); color: var(--text); padding: 0.3rem 0.7rem; min-height: 2.25rem; }
button, .button { cursor: pointer; text-decoration: none; display: inline-block; }
button:hover, .button:hover { border-color: var(--muted); }
.primary { background: var(--text); color: var(--page); border-color: var(--text); padding: 0.5rem 1.1rem; }
.small { font-size: 0.85rem; padding: 0.1rem 0.55rem; min-height: 1.75rem; }
.danger { color: var(--bad); }
.actions { display: flex; gap: 0.4rem; margin-left: auto; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 0.6rem; padding: 1rem 1.1rem; margin-bottom: 0.8rem; }
.card header { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem 0.6rem; }
.tag { font-size: 0.8rem; color: var(--muted); border: 1px solid var(--line); border-radius: 1rem; padding: 0 0.5rem; white-space: nowrap; }
.tag.bad { color: var(--bad); border-color: currentColor; }
.muted { color: var(--muted); }
.progress { display: flex; flex-wrap: wrap; align-items: center; gap: 0.2rem 0.8rem; margin: 0.6rem 0; }
.bar { display: flex; gap: 2px; flex: 1 1 10rem; height: 0.6rem; border-radius: 4px; background: var(--track); overflow: hidden; }
.bar span { min-width: 3px; }
.bar .done { background: var(--done); }
.bar .review { background: repeating-linear-gradient(135deg, var(--done) 0 2px, color-mix(in srgb, var(--done) 35%, var(--card)) 2px 5px); }
.count { font-variant-numeric: tabular-nums; }
dl { display: grid; grid-template-columns: 3.2rem 1fr; gap: 0.25rem 0.6rem; margin: 0.6rem 0 0; }
dt { color: var(--muted); }
dd { margin: 0; min-width: 0; }
ul { list-style: none; margin: 0; padding: 0; }
.notice { margin: 0.6rem 0 0; color: var(--muted); }
.banner { border: 1px solid var(--line); border-left: 4px solid var(--bad); background: var(--card); border-radius: 0.4rem; padding: 0.6rem 0.9rem; margin: 0 0 1rem; }
details { margin-top: 0.8rem; }
summary { cursor: pointer; color: var(--muted); width: fit-content; }
.tasks li { display: flex; flex-wrap: wrap; gap: 0 0.6rem; padding: 0.2rem 0; border-top: 1px solid var(--line); }
.tasks .state { margin-left: auto; color: var(--muted); font-size: 0.9rem; }
.rows li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.2rem 0.8rem; padding: 0.45rem 0; border-top: 1px solid var(--line); }
.search { display: flex; gap: 0.5rem; margin-bottom: 0.6rem; }
.search input { flex: 1; min-width: 0; }
.prose { max-width: 40rem; }
pre { background: var(--card); border: 1px solid var(--line); border-radius: 0.4rem; padding: 0.8rem 1rem; white-space: pre-wrap; }
.prose ul { list-style: disc; padding-left: 1.2rem; }
footer { margin-top: 3rem; border-top: 1px solid var(--line); padding-top: 1rem; display: flex; flex-wrap: wrap; gap: 0.5rem 1.2rem; align-items: start; }
footer details { margin: 0; }
@media (forced-colors: active) { .bar { border: 1px solid; } .bar span { forced-color-adjust: none; } }
`;
