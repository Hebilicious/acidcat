import { skillOf } from "@acid-cat/shared-ts/skill";
import type { Skill, SkillFiles } from "@acid-cat/shared-ts/skills";
import { Effect, FileSystem, Path } from "effect";
import type { PlatformError } from "effect";

export type { Skill, SkillFiles, Skills } from "@acid-cat/shared-ts/skills";

export const make = (files: SkillFiles): Skill => skillOf(files);

/**
 * The skill in a directory, for the `skills` of an application: each file below the directory, by its path from the
 * directory, with `/` between the segments. Symbolic links are not files of the skill.
 */
export const read = Effect.fnUntraced(function* (directory: string | URL) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = typeof directory === "string" ? directory : yield* path.fromFileUrl(directory);
  const files: Record<string, Uint8Array> = {};
  const walk = (segments: readonly string[]): Effect.Effect<void, PlatformError.PlatformError> =>
    Effect.flatMap(fs.readDirectoryEntries(path.join(root, ...segments)), (entries) =>
      Effect.forEach(
        entries,
        ({ name, type }) => {
          const below = [...segments, name];
          if (type === "Directory") return walk(below);
          if (type !== "File") return Effect.void;
          return Effect.map(fs.readFile(path.join(root, ...below)), (bytes) => void (files[below.join("/")] = bytes));
        },
        { discard: true },
      ),
    );
  yield* walk([]);
  return make(files);
});
