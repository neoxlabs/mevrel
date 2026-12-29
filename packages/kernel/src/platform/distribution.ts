/**
 * Distribution identity. Everything that would collide when two Mevrel
 * distributions run on the same machine comes from here: the user data
 * directory, the folder task outputs are written to (~/Mevrel Open/Work, …), the
 * Electron app name (and with it userData, machine-id and the single-instance
 * lock), the deep-link protocol, the Windows AppUserModelId and the local server
 * port.
 *
 * Mevrel Open uses its own values so it can run side by side with other Mevrel
 * builds without sharing sign-in state, settings or session databases.
 * It has no update feed: builds update through your own release process.
 * It never contacts Mevrel servers on its own: no crash reports, no network
 * probes, no version checks.
 *
 * releasesRepo: GitHub repo whose latest Release the About page compares
 * against — only when the user clicks "Check for updates", never in the
 * background. The user downloads the new build from the Release page.
 */
export interface Distribution {
  id: string;
  appName: string;
  homeDirname: string;
  userRootDirname: string;
  protocol: string;
  appUserModelId: string;
  serverPort: number;
  autoUpdate: boolean;
  officialServices: boolean;
  releasesRepo: string | null;
}

export const DISTRIBUTION: Distribution = {
  id: 'mevrel-open',
  appName: 'Mevrel Open',
  homeDirname: '.mevrel-open',
  userRootDirname: 'Mevrel Open',
  protocol: 'mevrel-open',
  appUserModelId: 'dev.mevrel.open',
  serverPort: 4419,
  autoUpdate: false,
  officialServices: false,
  releasesRepo: 'neoxlabs/mevrel',
};

/** Mevrel Open has a single identity; overrides are not supported. */
export function resolveDistribution(_raw: string | undefined, standard: Distribution = DISTRIBUTION): Distribution {
  return standard;
}
