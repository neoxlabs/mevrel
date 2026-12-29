// Validate the actual desktop artifact, not just the source checkout.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const archive = path.resolve(process.argv[2]);
const resources = path.dirname(archive);
const feed = yaml.load(fs.readFileSync(path.join(resources, 'app-update.yml'), 'utf8'));
assert.equal(feed.url, 'https://dl.mevrel.com/desktop');
const bytes = fs.readFileSync(archive);
for (const host of ['https://mevrel.com', 'https://gateway.mevrel.com', 'https://dl.mevrel.com']) {
  assert(bytes.includes(host), 'Missing endpoint ' + host);
}
// The read-time migration maps stored legacy gateway addresses to the new default.
// Do not whitelist any other use, even in unrelated renderer chunks.
const legacy = ['mentonte', 'neox-dev']
  .flatMap((domain) =>
    ['', 'gateway.'].flatMap((prefix) =>
      ['', '/n1'].map((suffix) => JSON.stringify('https://' + prefix + domain + '.com' + suffix))
    )
  )
  .join(',');
const text = bytes.toString('latin1');
const residual = text.replaceAll(legacy, '');
assert(!/mentonte\\?\.com\b/i.test(residual), 'Old domain outside the stored gateway migration');
assert(!/https?:\/\/(?:[\w-]+\.)?neox-dev\.com\b/i.test(residual), 'Obsolete network endpoint');
const logo = 'brand/mark-ring-96.webp';
assert(
  asar
    .extractFile(archive, path.join('apps/cli/dist/ui-electron/renderer', logo))
    .equals(fs.readFileSync(path.join(__dirname, '../apps/desktop/src/ui/renderer/assets', logo))),
  'Packaged mark differs from source'
);
console.log(
  'Desktop domain, update feed and brand verified:',
  JSON.parse(asar.extractFile(archive, 'package.json')).version,
  path.basename(path.dirname(resources))
);
