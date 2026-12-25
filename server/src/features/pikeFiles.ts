/** The files the server reads as Pike, on disk as in the editor. */

/** Programs and modules, then what they include. `*.pmod` also matches a module that is a folder. */
export const PIKE_FILE_GLOBS = ["**/*.pike", "**/*.pmod", "**/*.h", "**/*.inc"];
