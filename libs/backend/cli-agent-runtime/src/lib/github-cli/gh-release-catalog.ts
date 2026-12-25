export const GH_VERSION = '2.108.0';

export interface GhAsset {
  readonly url: string;
  readonly member: string;
  readonly bytes: number;
  readonly sha256: string;
}

function asset(target: string, bytes: number, sha256: string): GhAsset {
  const base = `gh_${GH_VERSION}_${target}`;
  const windows = target.startsWith('windows');
  const extension = target.startsWith('linux') ? 'tar.gz' : 'zip';
  return Object.freeze({
    url: `https://github.com/cli/cli/releases/download/v${GH_VERSION}/${base}.${extension}`,
    member: windows ? 'bin/gh.exe' : `${base}/bin/gh`,
    bytes,
    sha256,
  });
}

const releases = new Map<string, GhAsset>([
  [
    'win32-x64',
    asset(
      'windows_amd64',
      15420133,
      'fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7',
    ),
  ],
  [
    'win32-arm64',
    asset(
      'windows_arm64',
      13839077,
      'b5c83ab9c836e89ebbe779902495565903b9eddf98688c7bf4af8898693c087e',
    ),
  ],
  [
    'darwin-x64',
    asset(
      'macOS_amd64',
      15944025,
      '6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4',
    ),
  ],
  [
    'darwin-arm64',
    asset(
      'macOS_arm64',
      14320655,
      '1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509',
    ),
  ],
  [
    'linux-x64',
    asset(
      'linux_amd64',
      15257291,
      '09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e',
    ),
  ],
  [
    'linux-arm64',
    asset(
      'linux_arm64',
      13866349,
      '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02',
    ),
  ],
]);

export function ghRelease(platform = process.platform, arch = process.arch) {
  return releases.get(`${platform}-${arch}`);
}
