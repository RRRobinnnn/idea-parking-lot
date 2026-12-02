const fs = require('node:fs');
const r = require('resedit');
const [filename, icon] = process.argv.slice(2);
const executable = r.NtExecutable.from(fs.readFileSync(filename), {ignoreCert:true});
const resources = r.NtExecutableResource.from(executable);
const icons = r.Data.IconFile.from(fs.readFileSync(icon)).icons.map(entry => entry.data);
for (const group of r.Resource.IconGroupEntry.fromEntries(resources.entries)) {
  r.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
}
for (const version of r.Resource.VersionInfo.fromEntries(resources.entries)) {
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setStringValues(language, {FileDescription:'灵感停车场', ProductName:'Idea Parking Lot',
      OriginalFilename:'IdeaParkingLot.exe', InternalName:'IdeaParkingLot', CompanyName:'Idea Parking Lot'});
    version.setFileVersion(1, 0, 0, 0, language.lang);
    version.setProductVersion(1, 0, 0, 0, language.lang);
  }
  version.outputToResourceEntries(resources.entries);
}
resources.outputResource(executable);
fs.writeFileSync(filename, Buffer.from(executable.generate()));
