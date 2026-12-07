import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep, win32 } from "node:path";

export class FileError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function systemCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function spelling(path: string) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function fileIdentity(info: { dev: bigint; ino: bigint }) {
  return info.ino === 0n ? undefined : `${info.dev}:${info.ino}`;
}

export class LocalFiles {
  private readonly protectedPaths = new Set<string>();
  private readonly protectedFiles = new Set<string>();

  private constructor(private readonly root: string) {}

  static async create(root: string) {
    const canonical = await realpath(root);
    if (!(await stat(canonical)).isDirectory()) throw new FileError("root_not_directory");
    return new LocalFiles(canonical);
  }

  private resolve(path: string) {
    if (isAbsolute(path) || win32.isAbsolute(path) || /[\x00-\x1f\x7f:]/u.test(path)
      || path.split(/[\\/]/u).some(part => part !== "." && /[. ]$/u.test(part))) {
      throw new FileError("path_outside_root_or_invalid");
    }
    const absolute = resolve(this.root, path.replaceAll("\\", "/"));
    if (!inside(this.root, absolute)) throw new FileError("path_outside_root_or_invalid");
    return absolute;
  }

  protect(path: string) {
    this.protectedPaths.add(spelling(this.resolve(path)));
  }

  async inputIdentity(path: string) {
    const absolute = this.resolve(path);
    this.protectedPaths.add(spelling(absolute));
    try {
      const canonical = await realpath(absolute);
      if (!inside(this.root, canonical)) throw new FileError("path_outside_root_or_invalid");
      this.protectedPaths.add(spelling(canonical));
      const metadata = await stat(canonical, { bigint: true });
      if (metadata.isFile()) {
        const identity = fileIdentity(metadata);
        if (identity) this.protectedFiles.add(identity);
      }
      return canonical;
    } catch (error) {
      if (error instanceof FileError) throw error;
      throw new FileError(systemCode(error) === "ENOENT" ? "file_missing" : "file_unreadable");
    }
  }

  async read(path: string, limit: number, identity?: string) {
    const canonical = identity ?? await this.inputIdentity(path);
    try {
      if (!(await stat(canonical)).isFile()) throw new FileError("not_a_regular_file");
      const handle = await open(canonical, "r");
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile()) throw new FileError("not_a_regular_file");
        if (metadata.size > limit) throw new FileError("file_too_large");
        const chunks: Buffer[] = [];
        let size = 0;
        while (size <= limit) {
          const chunk = Buffer.allocUnsafe(Math.min(65536, limit + 1 - size));
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
          if (bytesRead === 0) break;
          chunks.push(chunk.subarray(0, bytesRead));
          size += bytesRead;
        }
        if (size > limit) throw new FileError("file_too_large");
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
        } catch {
          throw new FileError("invalid_utf8");
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof FileError) throw error;
      throw new FileError(systemCode(error) === "ENOENT" ? "file_missing" : "file_unreadable");
    }
  }

  /** Creates missing directories of an output path, inside the root only. */
  private async outputDirectory(directory: string) {
    const missing: string[] = [];
    let existing = directory;
    for (;;) {
      try {
        existing = await realpath(existing);
        break;
      } catch (error) {
        if (systemCode(error) !== "ENOENT") throw error;
        const up = dirname(existing);
        if (up === existing) throw new FileError("unsafe_output_path");
        missing.unshift(basename(existing));
        existing = up;
      }
    }
    if (missing.length === 0) return existing;
    const created = resolve(existing, ...missing);
    if ((existing !== this.root && !inside(this.root, existing)) || !inside(this.root, created)) {
      throw new FileError("unsafe_output_path");
    }
    await mkdir(created, { recursive: true });
    return realpath(created);
  }

  async outputPath(path: string) {
    const absolute = this.resolve(path);
    const parent = await this.outputDirectory(dirname(absolute));
    const destination = resolve(parent, basename(absolute));
    if (!inside(this.root, destination) || this.protectedPaths.has(spelling(absolute))
      || this.protectedPaths.has(spelling(destination))) throw new FileError("unsafe_output_path");
    try {
      const metadata = await lstat(destination, { bigint: true });
      const identity = fileIdentity(metadata);
      if (!metadata.isFile() || (identity && this.protectedFiles.has(identity))) {
        throw new FileError("unsafe_output_path");
      }
      const canonical = await realpath(destination);
      if (!inside(this.root, canonical) || this.protectedPaths.has(spelling(canonical))) {
        throw new FileError("unsafe_output_path");
      }
      return canonical;
    } catch (error) {
      if (systemCode(error) !== "ENOENT") throw error;
    }
    return destination;
  }
}

export async function writeAtomic(path: string, content: string) {
  const temporary = resolve(dirname(path), `.claimtrace-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
