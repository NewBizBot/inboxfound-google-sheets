declare module "node:fs" {
  interface Dirent {
    name: string;
    isDirectory(): boolean;
  }
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): Dirent[];
  const fs: {
    readFileSync: typeof readFileSync;
    readdirSync: typeof readdirSync;
  };
  export default fs;
}

declare module "node:path" {
  export function dirname(p: string): string;
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
  const path: {
    dirname: typeof dirname;
    resolve: typeof resolve;
    join: typeof join;
    relative: typeof relative;
  };
  export default path;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}
