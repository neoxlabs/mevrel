/**
 * Mevrel ASCII Art Logo
 * Pixel-style header for CLI (导出名阶段 2 再改)
 */

export const neoxAsciiLogo = `
███     ███  ████████  ███   ███  ████████   ████████  ███
████   ████░ ████████░ ███░  ███░ █████████  ████████░ ███░
█████ █████░ ███░░░░░░ ███░  ███░ ███░░░███░ ███░░░░░░ ███░
███░███░███░ ███████   ███░  ███░ █████████░ ███████   ███░
███░ █░░███░ ███████░  ███░  ███░ ████████░░ ███████░  ███░
███░  ░ ███░ ███░░░░░   ███ ███░░ ███░░███░  ███░░░░░  ███░
███░    ███░ ████████    █████░░  ███░  ███  ████████  ████████
███░    ███░ ████████░    ███░░   ███░  ███░ ████████░ ████████░
 ░░░     ░░░  ░░░░░░░░     ░░░     ░░░   ░░░  ░░░░░░░░  ░░░░░░░░
`;

export const neoxAsciiLogoCompact = `
███   ███ ██████ ██   ██ ██████  ██████ ██
████ ████░██░░░░░██░  ██░██░░░██ ██░░░░░██░
█████████░█████  ██░  ██░██████░░█████  ██░
██░███░██░██░░░░  ██ ██░░██░░██░ ██░░░░ ██░
██░ ░ ░██░██████   ███░░ ██░ ███░██████ ██████
 ░░    ░░  ░░░░░░   ░░░   ░░  ░░░ ░░░░░░ ░░░░░░
`;

export const neoxAsciiLogoSmall = `
██  ██ ████ █   █ ████  ████ █
██░███░██░░░█░  █░█░░█  ██░░░█░
██████░███  █░ █░░████░ ███  █░
█░░░░█░████  ██░░ █░░█░ ████ ████
 ░    ░ ░░░░  ░░   ░  ░  ░░░░ ░░░░
`;

export const neoxAsciiLogoGradient = neoxAsciiLogo;

/**
 * Get the best logo variant based on terminal width
 */
export function getNeoxLogo(terminalWidth?: number): string {
  const width = terminalWidth || process.stdout.columns || 80;

  if (width < 60) {
    return neoxAsciiLogoSmall;
  } else if (width < 80) {
    return neoxAsciiLogoCompact;
  } else {
    return neoxAsciiLogo;
  }
}
