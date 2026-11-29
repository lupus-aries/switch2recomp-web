// node test runs: pass WGL_* / SWR_* variables from the shell into the program's environment
Module.preRun = (Module.preRun || []).concat([() => { if (typeof process !== 'undefined') for (const k in process.env) if (/^(WGL|SWR)_/.test(k)) ENV[k] = process.env[k]; }]);
