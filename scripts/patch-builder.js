// Lets `npm run build` make the Windows installer on Linux/macOS without Wine:
// electron-builder already has a pure-JS uninstaller extractor (used on macOS Catalina+); use it everywhere.
const fs = require('fs');
const f = require.resolve('app-builder-lib/out/targets/nsis/NsisTarget.js');
let s = fs.readFileSync(f, 'utf8');
const a = 'if ((0, macosVersion_1.isMacOsCatalina)()) {';
if (s.includes(a)) { s = s.replace(a, 'if (process.platform !== "win32") {'); fs.writeFileSync(f, s); console.log('patched electron-builder: no wine needed'); }
