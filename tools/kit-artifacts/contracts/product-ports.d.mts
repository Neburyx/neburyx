export interface PortFile {
  readonly packageDir: string;
  readonly file: string;
}
export interface PortRun {
  readonly status: number | null;
  readonly report: string;
  readonly stderr: string;
}
export const PRODUCT_PORT_FILES: readonly PortFile[];
export function runProductPorts(options: { root: string; files?: readonly PortFile[]; execute?: (cwd: string, file: string) => PortRun }): string[];
