// Embed icon + version info into the packaged exe without Wine (pure JS).
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const R = ResEdit.default || ResEdit;
  const pkg = ctx.packager.appInfo;
  const exe = path.join(ctx.appOutDir, `${pkg.productFilename}.exe`);
  const data = fs.readFileSync(exe);
  const executable = R.NtExecutable.from(data, { ignoreCert: true });
  const res = R.NtExecutableResource.from(executable);

  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));

  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0] || R.Resource.VersionInfo.createEmpty();
  const [a, b, c] = pkg.version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: pkg.productName, ProductName: pkg.productName, CompanyName: 'Arthur Chereshnyuk',
    LegalCopyright: `© ${new Date().getFullYear()} Arthur Chereshnyuk`, OriginalFilename: `${pkg.productFilename}.exe`,
    InternalName: pkg.productName, FileVersion: pkg.version, ProductVersion: pkg.version
  });
  vi.outputToResourceEntries(res.entries);

  res.outputResource(executable);
  fs.writeFileSync(exe, Buffer.from(executable.generate()));
  console.log('  • afterPack: icon + version embedded (no wine)');
};
