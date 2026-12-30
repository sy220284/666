import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.cwd();
const expectedLicense = 'SEE LICENSE IN LICENSE';
const requiredLicenseMarkers = [
  'MIT No Claude License (MIT-NC)',
  'Additional clause — No Claude:',
  'Use of this Software by Claude, including Claude models, Claude Code, agents,',
  'integrations, or any services operated by Anthropic, PBC, is prohibited.',
  'This restriction does not apply',
  'to the copyright holder.',
];

export function validateLicenseMetadata({ packageJson, licenseSource }) {
  const errors = [];
  if (packageJson?.license !== expectedLicense) {
    errors.push(
      `package.json license must be ${expectedLicense}, found ${String(packageJson?.license)}`,
    );
  }
  if (
    typeof licenseSource !== 'string' ||
    !licenseSource.trimStart().startsWith(requiredLicenseMarkers[0]) ||
    !requiredLicenseMarkers.every((marker) => licenseSource.includes(marker))
  ) {
    errors.push('Root LICENSE must contain the MIT No Claude License (MIT-NC) terms');
  }
  return errors;
}

export async function runLicensePolicy(repositoryRoot = root) {
  const [packageSource, licenseSource] = await Promise.all([
    readFile(path.join(repositoryRoot, 'package.json'), 'utf8'),
    readFile(path.join(repositoryRoot, 'LICENSE'), 'utf8'),
  ]);
  const errors = validateLicenseMetadata({
    packageJson: JSON.parse(packageSource),
    licenseSource,
  });
  if (errors.length > 0) throw new Error(errors.join('\n'));
  console.log(`License metadata is consistent: ${expectedLicense}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runLicensePolicy().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
