export const HTML_KIT_CSS = `
html{box-sizing:border-box;scrollbar-width:none}
html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}
*{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--color-text-tertiary) 45%,transparent) transparent}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}
::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--color-text-tertiary) 45%,transparent) padding-box;border:2px solid transparent;border-radius:8px}
*,*::before,*::after{box-sizing:inherit}
body{padding:16px;font:16px/1.6 var(--font-sans)}
button{font:500 14px/1.4 var(--font-sans);color:var(--color-text-primary);background:none;border:0.5px solid var(--color-border-secondary);border-radius:var(--border-radius-md);padding:6px 14px;cursor:pointer}
button:hover{background:var(--color-background-secondary)}
input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea{font:14px/1.4 var(--font-sans);color:var(--color-text-primary);background:var(--color-background-primary);border:0.5px solid var(--color-border-secondary);border-radius:var(--border-radius-md);padding:6px 10px;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--color-border-info)}
input::placeholder,textarea::placeholder{color:var(--color-text-tertiary)}
textarea{resize:vertical}
input[type=checkbox],input[type=radio],input[type=range],progress{accent-color:var(--color-border-info)}
svg{font-family:var(--font-sans);fill:var(--color-text-primary)}
.t{font-size:14px}
.ts{font-size:12px;fill:var(--color-text-secondary)}
.th{font-size:14px;font-weight:500}
.box{fill:var(--color-background-secondary);stroke:var(--color-border-tertiary);rx:8px}
.arr{stroke:var(--color-text-secondary);stroke-width:1.2;fill:none}
.leader{stroke:var(--color-border-secondary);stroke-width:1;stroke-dasharray:3 4;fill:none}
.node{cursor:pointer}
.node:hover{opacity:0.75}
.c-blue,.c-blue .box{fill:var(--color-background-info);stroke:var(--color-border-info)}
.c-blue text,text.c-blue{fill:var(--color-text-info);stroke:none}
.c-teal,.c-teal .box{fill:var(--c-teal-bg);stroke:var(--c-teal-line)}
.c-teal text,text.c-teal{fill:var(--c-teal-text);stroke:none}
.c-amber,.c-amber .box{fill:var(--color-background-warning);stroke:var(--color-border-warning)}
.c-amber text,text.c-amber{fill:var(--color-text-warning);stroke:none}
.c-coral,.c-coral .box{fill:var(--c-coral-bg);stroke:var(--c-coral-line)}
.c-coral text,text.c-coral{fill:var(--c-coral-text);stroke:none}
.c-green,.c-green .box{fill:var(--color-background-success);stroke:var(--color-border-success)}
.c-green text,text.c-green{fill:var(--color-text-success);stroke:none}
.c-red,.c-red .box{fill:var(--color-background-danger);stroke:var(--color-border-danger)}
.c-red text,text.c-red{fill:var(--color-text-danger);stroke:none}
.c-gray,.c-gray .box{fill:var(--color-background-secondary);stroke:var(--color-border-secondary)}
.c-gray text,text.c-gray{fill:var(--color-text-secondary);stroke:none}
`;

export const ARROW_DEFS =
  '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
  '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">' +
  '<path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs></svg>';
