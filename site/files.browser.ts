// In-memory stand-in for src/files.ts, used only by the browser bundle.
// The page holds every document, source and the manifest as text; paths are
// the same relative paths the manifest uses.
export class FileError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const encoder = new TextEncoder();
const clean = (path: string) => {
  if (/^[\\/]|^[a-z]:/iu.test(path) || path.split(/[\\/]/u).includes("..")) throw new FileError("path_outside_root_or_invalid");
  return path.replaceAll("\\", "/").replace(/^\.\//u, "");
};

export class LocalFiles {
  constructor(private readonly files: Map<string, string>) {}

  static async create(): Promise<never> {
    throw new FileError("not_available_in_the_browser");
  }

  protect(path: string) {
    clean(path);
  }

  async inputIdentity(path: string) {
    const key = clean(path);
    if (!this.files.has(key)) throw new FileError("file_missing");
    return key;
  }

  async read(path: string, limit: number, identity?: string) {
    const text = this.files.get(identity ?? clean(path));
    if (text === undefined) throw new FileError("file_missing");
    if (encoder.encode(text).length > limit) throw new FileError("file_too_large");
    return text;
  }
}
