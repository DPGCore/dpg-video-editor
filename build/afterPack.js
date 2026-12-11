// Sets the app icon and version details on the Windows .exe (works on Linux without Wine).
// © 2026 DPGCore. All rights reserved.
const fs = require('fs');
const path = require('path');
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0] || { id: 1, lang: 1033 };
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, ico.icons.map((i) => i.data));
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = context.packager.appInfo.version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0); vi.setProductVersion(a, b, c, 0);
  const lang = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  vi.setStringValues(lang, {
    ProductName: 'DPG Video Editor', FileDescription: 'DPG Video Editor', CompanyName: 'DPGCore',
    LegalCopyright: '© 2026 DPGCore. All rights reserved.', OriginalFilename: 'DPG Video Editor.exe', InternalName: 'DPG Video Editor',
    FileVersion: `${a}.${b}.${c}`, ProductVersion: `${a}.${b}.${c}`,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • afterPack: icon + version info set on', path.basename(exePath));
};
