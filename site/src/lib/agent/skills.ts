import type { SkillFiles, Skills } from "@acid-cat/core-ts";
import type { ReadPath } from "./content.ts";

export const skillArchivePath = (name: string): string => `/.well-known/agent-skills/${name}.tar.gz`;

export interface SkillFile {
  readonly name: string;
  readonly data: Uint8Array;
}

const BLOCK = 512;
const NAME = { offset: 0, length: 100 };
const SIZE = { offset: 124, length: 12 };

const tarHeader = (name: string, size: number): Uint8Array => {
  const header = new Uint8Array(BLOCK);
  const field = (value: string, offset: number, length: number): void => header.set(new TextEncoder().encode(value).subarray(0, length), offset);
  const octal = (value: number, offset: number, length: number): void => field(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length);
  field(name, NAME.offset, NAME.length);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, SIZE.offset, SIZE.length);
  octal(0, 136, 12);
  field("        ", 148, 8);
  field("0", 156, 1);
  field("ustar\0", 257, 6);
  field("00", 263, 2);
  const checksum = header.reduce((total, byte) => total + byte, 0);
  field(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return header;
};

const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;

/** A tar of the files, each at the root of the archive, as the archive type of the Agent Skills Discovery index wants. */
export const tar = (files: readonly SkillFile[]): Uint8Array => {
  const parts = files.flatMap(({ name, data }) => [tarHeader(name, data.length), data, new Uint8Array(padding(data.length))]);
  const archive = new Uint8Array(parts.reduce((total, part) => total + part.length, 0) + 2 * BLOCK);
  let offset = 0;
  for (const part of parts) {
    archive.set(part, offset);
    offset += part.length;
  }
  return archive;
};

/** The files of a tar that `tar` writes. */
export const untar = (archive: Uint8Array): SkillFiles => {
  const files: Record<string, Uint8Array> = {};
  const text = (offset: number, length: number): string => new TextDecoder().decode(archive.subarray(offset, offset + length)).replace(/\0.*$/s, "");
  for (let offset = 0; offset + BLOCK <= archive.length && archive[offset] !== 0; ) {
    const size = Number.parseInt(text(offset + SIZE.offset, SIZE.length), 8);
    const start = offset + BLOCK;
    files[text(offset + NAME.offset, NAME.length)] = archive.slice(start, start + size);
    offset = start + size + padding(size);
  }
  return files;
};

/** The files of each skill, from the archives that the build of the site writes. */
export const readSkills = async (names: readonly string[], read: ReadPath): Promise<Skills> =>
  Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const path = skillArchivePath(name);
        const response = await read(path);
        if (!response.ok || response.body === null) throw new Error(`${path} answered ${response.status}.`);
        const archive = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        return [name, untar(new Uint8Array(archive))] as const;
      }),
    ),
  );
